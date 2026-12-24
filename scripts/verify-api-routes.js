// The Cloud API's routes, the code and the docs in step (docs/cloud/api-routes.md): every path the
// code matches under /v1/ and /api/cloud/ is in the inventory and the other way round; each row's
// document names it as `METHOD /path`; and every `METHOD /path` a document names exists.
// Static: reads the source, runs nothing.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { sorted } from '../core/collections.js';
import { beforeCloudPaths } from '../worker/cloud/error-shape.js';

const root = new URL('..', import.meta.url).pathname;
/** Outside this list: the public site (its own OpenAPI) and the hosted QA Worker. */
const outside = new Set([
  'server/public-discovery.js',
  'worker/cloud-qa.js',
  // Not a router: it matches paths only to decide which errors to reshape.
  'worker/cloud/error-shape.js',
]);

/** @param {string} directory @param {(path: string) => boolean} keep @returns {string[]} */
function files(directory, keep) {
  return readdirSync(join(root, directory)).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(join(root, path)).isDirectory()) return files(path, keep);
    return keep(path) ? [path] : [];
  });
}

/** One spelling for a path: parameters (`:id`, `<id>`, `{id}`, a regex group or class) become
 * `:`, so the code's patterns and the docs' names compare. @param {string} path */
export function normalize(path) {
  return path
    .replace(/\((?:[^()]|\([^()]*\))*\)/g, ':')
    .replace(/\[[^\]]*\][+*]?/g, ':')
    .replace(/<[^>]+>|\{[^}]+\}|:[A-Za-z_]+/g, ':')
    .replace(/part-N\b/, 'part-:')
    .replace(/\\\./g, '.');
}

// ---------------------------------------------------------------- the code

/** @type {Map<string, Set<string>>} normalized path → files */
const code = new Map();
/** @param {string} path @param {string} file */
const found = (path, file) => {
  const key = normalize(path);
  code.set(key, (code.get(key) ?? new Set()).add(file));
};
const prefix = String.raw`\/(?:v1|api\/cloud)\/`;
for (const file of [
  ...files('worker', (path) => path.endsWith('.js')),
  'server/application.js',
].filter((path) => !outside.has(path))) {
  const source = readFileSync(join(root, file), 'utf8');
  const patterns = [
    // pathname === '/api/cloud/x', path !== '/v1/x'
    new RegExp(String.raw`(?:===|!==)\s*'(${prefix}[^'\s]*)'`, 'g'),
    // const path = '/api/cloud/x';
    new RegExp(String.raw`const \w+ = '(${prefix}[^'\s]*)'`, 'g'),
    // a route table: 'POST /v1/ingest': handler
    new RegExp(String.raw`'(?:GET|POST|PUT|DELETE|PATCH) (${prefix}[^']*)'`, 'g'),
    // startsWith('/api/cloud/exports/') && req.method === 'DELETE': a path with one parameter
    new RegExp(String.raw`startsWith\('(${prefix}[^']*\/)'\)\s*&&\s*req\.method`, 'g'),
  ];
  for (const pattern of patterns)
    for (const match of source.matchAll(pattern)) {
      const path = String(match[1]);
      found(path.endsWith('/') ? `${path}:id` : path, file);
    }
  // A route regex: /^\/api\/cloud\/shares\/([A-Za-z0-9_-]{1,40})$/, an optional tail as two paths.
  for (const match of source.matchAll(/\/\^(\\\/(?:api\\\/cloud|v1)\\\/[^\n]*?)\$\//g)) {
    const body = String(match[1]);
    const optional = /\((\\\/[a-z-]+)\)\?/;
    for (const variant of optional.test(body)
      ? [body.replace(optional, ''), body.replace(optional, '$1')]
      : [body])
      found(variant.replaceAll('\\/', '/'), file);
  }
}

// ---------------------------------------------------------------- the inventory

const inventoryFile = 'docs/cloud/api-routes.md';
const rows = readFileSync(join(root, inventoryFile), 'utf8')
  .split('\n')
  .map((line) =>
    /^\|\s*(GET|POST|PUT|DELETE|PATCH)\s*\|\s*(\S+)\s*\|[^|]*\|\s*(\S+)\s*\|$/.exec(line),
  )
  .filter((match) => match !== null)
  .map((match) => ({
    method: String(match[1]),
    path: String(match[2]),
    key: normalize(String(match[2])),
    caller: String(match[0].split('|')[3]).trim(),
    doc: `docs/${match[3]}`,
  }));
assert.ok(rows.length > 40, `the inventory has its rows (${rows.length})`);
const listed = new Set(rows.map((row) => row.key));

/** @type {string[]} */
const problems = [];
for (const [key, where] of code)
  if (!listed.has(key))
    problems.push(`${key} is served (${[...where].join(', ')}) but not in ${inventoryFile}`);
for (const row of rows)
  if (!code.has(row.key))
    problems.push(`${row.method} ${row.path} is listed but no code serves it`);
const pairs = new Set(rows.map((row) => `${row.method} ${row.key}`));
// The error shape leaves the hosted service's routes alone (error-shape.js beforeCloudPaths): that
// list is the inventory's "before Cloud" rows (a path with an /:id tail counts as its base).
const beforeCloud = new Set(
  rows.filter((row) => row.caller === 'before Cloud').map((row) => row.path.replace(/\/:\w+$/, '')),
);
assert.deepEqual(
  sorted([...beforeCloud]),
  sorted(beforeCloudPaths),
  'error-shape.js beforeCloudPaths matches the "before Cloud" rows',
);
assert.equal(pairs.size, rows.length, 'no row is listed twice');

// ---------------------------------------------------------------- the documents

// `GET /path`, `GET/PUT /path`; a query, an optional `[?…]` and closing punctuation aren't the path.
const method = 'GET|POST|PUT|DELETE|PATCH';
const mention = new RegExp(
  String.raw`\b((?:${method})(?:\/(?:${method}))*) (${prefix}[^\s|]*)`,
  'g',
);
/** @param {string} written */
const docPath = (written) =>
  normalize(written.replace(/[[?].*$/, '').replace(/[.,;:)`'"\]]+$/, ''));
/** Public-site paths, documented by their own OpenAPI. */
const publicPaths = new Set(
  [
    ...readFileSync(join(root, 'server/public-discovery.js'), 'utf8').matchAll(
      /^\s*'(\/v1\/[^'\s]*)':/gm,
    ),
  ].map((match) => normalize(String(match[1]))),
);
/** @type {Map<string, Set<string>>} doc → `METHOD path` it names */
const named = new Map();
for (const doc of files('docs', (path) => path.endsWith('.md'))) {
  const names = new Set();
  for (const match of readFileSync(join(root, doc), 'utf8').matchAll(mention))
    for (const verb of String(match[1]).split('/')) {
      const path = docPath(String(match[2]));
      const pair = `${verb} ${path}`;
      names.add(pair);
      if (!pairs.has(pair) && !publicPaths.has(path))
        problems.push(
          `${doc} names ${verb} ${String(match[2]).replace(/[.,;:)`'"\]]+$/, '')}, which is not a route`,
        );
    }
  named.set(doc, names);
}
for (const row of rows)
  if (!named.get(row.doc)?.has(`${row.method} ${row.key}`))
    problems.push(`${row.doc} doesn't name ${row.method} ${row.path} (${inventoryFile})`);

if (problems.length) {
  console.error(`${problems.length} API route problems:\n- ${[...new Set(problems)].join('\n- ')}`);
  process.exit(1);
}
console.log(
  `API routes: ${rows.length} routes; the code, ${relative(root, join(root, inventoryFile))} and the docs agree`,
);

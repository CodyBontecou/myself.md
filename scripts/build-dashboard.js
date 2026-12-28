import { brandHead, brandSocial } from '../core/brand-theme.js';
import { publicSiteHeaderStyles } from '../core/site-header.js';
import { projectSchema } from '../core/project-identity.js';
import { publicFAQs } from '../core/public-site.js';
import { buildProfileShare } from './build-profile-share.js';
import { buildBlog } from './build-blog.js';
import {
  mkdirSync,
  copyFileSync,
  cpSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { build, transform } from 'esbuild';
import { buildScreenTimeReview } from './build-screen-time-review.js';
import { buildHealthReview } from './build-health-review.js';
import { buildLocationReview } from './build-location-review.js';
import { buildChatgptCatalog } from './build-chatgpt-catalog.js';
import { buildHeartRateContext } from './build-heart-rate-context.js';
await buildScreenTimeReview();
await buildHealthReview();
await buildHeartRateContext();
await buildChatgptCatalog();
await buildLocationReview();
mkdirSync('dashboard/dist', { recursive: true });
await buildBlog();
await buildProfileShare();
/** @type {import('esbuild').BuildOptions} */
const appBuild = {
  entryPoints: ['dashboard/app.js'],
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  loader: { '.js': 'jsx' },
};
await build({
  ...appBuild,
  outfile: 'dashboard/dist/app.js',
  define: { 'process.env.NODE_ENV': '"production"', 'globalThis.HEALTHMD_WEB': 'false' },
});
// The Health.md host's copy (docs/cloud/hosts.md): the same app with HEALTHMD_WEB on (its page
// carries the sign-in config, skeleton loaders), under content-hashed names the Worker serves as
// immutable on that host only, so a reload and the sign-in redirect's second page don't download
// it again. myself.md keeps dashboard/dist/app.js, byte for byte.
// Last build's hashed files go, so the deployed assets hold only the current ones.
rmSync('dashboard/dist/healthmd', { recursive: true, force: true });
const healthmdBundle = await build({
  ...appBuild,
  outdir: 'dashboard/dist/healthmd',
  entryNames: 'app-[hash]',
  metafile: true,
  define: { 'process.env.NODE_ENV': '"production"', 'globalThis.HEALTHMD_WEB': 'true' },
});
await build({
  entryPoints: ['dashboard/usage-analytics.js'],
  outfile: 'dashboard/dist/usage-analytics.js',
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
});
await build({
  entryPoints: ['dashboard/browser-tools.js'],
  outfile: 'dashboard/dist/public-tools.js',
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
});
const cliBundle = await build({
  metafile: true,
  entryPoints: ['scripts/myself.js'],
  outfile: 'dashboard/dist/myself.mjs',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  banner: {
    js: "import { createRequire as cliCreateRequire } from 'node:module'; const require = cliCreateRequire(import.meta.url);",
  },
});
await build({
  entryPoints: ['dashboard/public-client.js'],
  outfile: 'dashboard/dist/myself-sdk.mjs',
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: ['es2022'],
});
const bundledPackages = new Set(
  Object.keys(cliBundle.metafile.inputs).flatMap((input) => {
    const directory = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
    return directory ? [directory] : [];
  }),
);
const cliNotices = [...bundledPackages]
  .map((directory) => {
    const manifest = JSON.parse(readFileSync(`${directory}/package.json`, 'utf8'));
    const licensePath = [
      'LICENSE',
      'LICENSE.md',
      'LICENSE.txt',
      'LICENSE-MIT',
      'license',
      'license.md',
    ]
      .map((name) => `${directory}/${name}`)
      .find((path) => existsSync(path));
    if (!licensePath) throw new Error(`Missing bundled dependency license: ${manifest.name}`);
    return `${manifest.name} (${manifest.version})\n\n${readFileSync(licensePath, 'utf8')}`;
  })
  .join('\n\n---\n\n');
writeFileSync('dashboard/dist/cli-notices.txt', cliNotices);

const require = createRequire(import.meta.url);
const css = spawnSync(
  process.execPath,
  [
    new URL('./dist/index.mjs', `file://${require.resolve('@tailwindcss/cli/package.json')}`)
      .pathname,
    '-i',
    'dashboard/style.css',
    '-o',
    'dashboard/dist/style.css',
    '--minify',
  ],
  { stdio: 'inherit' },
);
if (css.status !== 0) throw new Error('Dashboard stylesheet build failed.');
writeFileSync(
  'dashboard/dist/style.css',
  readFileSync('dashboard/dist/style.css', 'utf8') + '\n' + publicSiteHeaderStyles,
);
// The Health.md page's one stylesheet: the shared one, the analytics notice's, the skeleton
// loaders' and the health explorer's (dashboard/cloud-skeleton.css, cloud-explorer.css), hashed like its script. The manifest tells the Worker
// both names (worker/index.js `brandDocument`).
const healthmdStyle = [
  readFileSync('dashboard/dist/style.css', 'utf8'),
  readFileSync('dashboard/analytics.css', 'utf8'),
  (
    await transform(
      ['dashboard/cloud-skeleton.css', 'dashboard/cloud-explorer.css']
        .map((path) => readFileSync(path, 'utf8'))
        .join('\n'),
      { loader: 'css', minify: true },
    )
  ).code,
].join('\n');
const styleName = `style-${createHash('sha256').update(healthmdStyle).digest('hex').slice(0, 12)}.css`;
writeFileSync(`dashboard/dist/healthmd/${styleName}`, healthmdStyle);
const [scriptOutput] = Object.keys(healthmdBundle.metafile?.outputs ?? {});
if (!scriptOutput) throw new Error('The Health.md bundle is missing.');
writeFileSync(
  'dashboard/dist/healthmd/manifest.json',
  JSON.stringify({
    script: `/dashboard/healthmd/${basename(scriptOutput)}`,
    style: `/dashboard/healthmd/${styleName}`,
  }),
);
writeFileSync(
  'dashboard/dist/index.html',
  readFileSync('dashboard/index.html', 'utf8')
    .replace('__BRAND_SOCIAL__', brandSocial)
    .replace('__BRAND_HEAD__', brandHead)
    .replace('"__PROJECT_SCHEMA__"', JSON.stringify(projectSchema))
    .replace(
      '"__PUBLIC_FAQ_SCHEMA__"',
      JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: publicFAQs.map((item) => ({
          '@type': 'Question',
          name: item.question,
          acceptedAnswer: { '@type': 'Answer', text: item.answer },
        })),
      }),
    ),
);
copyFileSync('dashboard/favicon.png', 'dashboard/dist/favicon.png');
cpSync('dashboard/icons', 'dashboard/dist/icons', { recursive: true });
cpSync('dashboard/healthmd-icons', 'dashboard/dist/healthmd-icons', { recursive: true });
cpSync('dashboard/store-badges', 'dashboard/dist/store-badges', { recursive: true });
cpSync('dashboard/brand-icons', 'dashboard/dist/brand-icons', { recursive: true });
cpSync('dashboard/app-icons', 'dashboard/dist/app-icons', { recursive: true });
cpSync('dashboard/agent-logos', 'dashboard/dist/agent-logos', { recursive: true });
cpSync('dashboard/showcase', 'dashboard/dist/showcase', { recursive: true });
console.log('Built dashboard/dist. Start the cloud service to preview /dashboard.');

for (const asset of [
  'analytics.css',
  'blog.css',
  'docs.css',
  'geist-regular.ttf',
  'geist-medium.ttf',
  'geist-semibold.ttf',
  'geist-mono-regular.woff2',
  'geist-mono-medium.woff2',
  'geist-license.txt',
  'atkinson-next.woff2',
  'atkinson-next-ext.woff2',
  'atkinson-license.txt',
  'geist-pixel-square.woff2',
  'geist-pixel-license.txt',
  'select-chevron.svg',
])
  copyFileSync(`dashboard/${asset}`, `dashboard/dist/${asset}`);

cpSync('dashboard/guide-images', 'dashboard/dist/guide-images', { recursive: true });

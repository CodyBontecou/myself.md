// Black-box isolation tests for myself.md Cloud (docs/cloud/isolation-report.md): synthetic
// people, families and assistants try to read, change or enumerate each other's data over HTTPS
// and MCP. Nothing here imports the implementation.
//
//   npm run verify:isolation                    a local Worker (needs `npm run dashboard:build`)
//   npm run verify:isolation -- --base <url>    the staging Worker, as its synthetic testers
//   npm run verify:isolation -- --only <text>   the cases whose name contains the text; may be repeated
//   npm run verify:isolation -- --ask-off       a local Worker without "Ask your data" and weekly insights, like staging
//   --claude   with --base, on a build that has the real model: costs about 25 questions and 11 runs
//
// Every case runs even after a failure. Exit 0: all passed; 1: a case failed or data leaked.
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { accessEndedCases } from './isolation/access-ended.js';
import { askCases } from './isolation/ask.js';
import {
  assistantShareCases,
  shareToolCases,
  wardShareCases,
} from './isolation/assistant-shares.js';
import { assistantCases, childAssistantCases, disconnectCases } from './isolation/assistants.js';
import { betaCases, childBetaCases } from './isolation/beta.js';
import { addChildren, createCast } from './isolation/cast.js';
import { credentialCases } from './isolation/credentials.js';
import { dailyNameCases } from './isolation/daily-names.js';
import { euModelCases } from './isolation/eu-model.js';
import { exportCases } from './isolation/exports.js';
import { familyCases } from './isolation/family.js';
import { familyToolCases } from './isolation/family-tools.js';
import { deleteJobCases } from './isolation/delete-jobs.js';
import { insightCases, insightPeople } from './isolation/insights.js';
import { lateUseCases } from './isolation/late-use.js';
import { localTarget } from './isolation/local.js';
import { childMcpToolCases, mcpToolCases } from './isolation/mcp-tools.js';
import { noModelCases } from './isolation/no-model.js';
import { oauthCases } from './isolation/oauth.js';
import { permissionCases } from './isolation/permission.js';
import { refusalCases } from './isolation/refusals.js';
import { routeCases } from './isolation/routes.js';
import { shareCases } from './isolation/shares.js';
import { signInEuCases } from './isolation/sign-in-eu.js';
import { stagingTarget } from './isolation/staging.js';
import { twoHostCases } from './isolation/two-hosts.js';
import { createWorld } from './isolation/world.js';

/** Everything after it in its area needs the people and data it sets up. */
const familySetup = 'agents: a family with eight weeks of data';
/** Each area has its own people; together they need the twelve accounts staging has. */
const staged = /** @type {const} */ (['adults', 'family']);
/** Only the local Worker can hold a delete half way (mostly waiting, so in two halves) or run
 * the daily access-ended step at a chosen time. */
const localOnly = /** @type {const} */ (['deletes 1', 'deletes 2', 'access ended']);
const { values: options } = parseArgs({
  options: {
    base: { type: 'string', default: '' },
    only: { type: 'string', multiple: true, default: [] },
    claude: { type: 'boolean', default: false },
    'ask-off': { type: 'boolean', default: false },
  },
});
const { only } = options;
const started = performance.now();
const target = options.base
  ? await stagingTarget(options.base)
  : await localTarget(!options['ask-off']);
const areas = target.local ? [...staged, ...localOnly] : staged;
/** @type {Array<{area:string, name:string, ok:boolean, ms:number, error:string|null}>} */
const results = [];

let skipped = 0;

/** One area with its own people, so areas run at the same time without affecting each other.
 * @param {typeof areas[number]} area */
async function runArea(area) {
  const world = createWorld(target);
  /** @type {Array<{name:string, run:() => Promise<void>}>} */
  const cases = [];
  /** @param {string} name @param {number} begin @param {string|null} error */
  const record = (name, begin, error) => {
    const ms = Math.round(performance.now() - begin);
    results.push({ area, name, ok: error === null, ms, error });
    console.log(`${error === null ? 'PASS' : 'FAIL'} ${name} (${ms} ms)`);
    if (error !== null)
      console.log(`     ${error.trim().slice(0, 900).replaceAll('\n', '\n     ')}`);
  };
  const setup = performance.now();
  try {
    const cast = await createCast(world, (name, run) => {
      if (!only.length || only.some((text) => name.includes(text))) cases.push({ name, run });
    });
    if (area === 'adults') {
      // First: nobody else's purchase may stand in for the list.
      betaCases(cast);
      credentialCases(cast);
      routeCases(cast);
      twoHostCases(cast);
      if (target.oauth) {
        oauthCases(cast, target.oauth);
        assistantCases(cast, target.oauth);
        disconnectCases(cast, target.oauth);
      }
      shareCases(cast);
      assistantShareCases(cast);
      shareToolCases(cast);
      if (!target.local) signInEuCases(cast);
      mcpToolCases(cast);
      exportCases(cast);
    } else if (area === 'access ended') {
      accessEndedCases(cast);
    } else if (area === 'deletes 1' || area === 'deletes 2') {
      deleteJobCases(cast, area === 'deletes 1' ? 0 : 1);
    } else {
      const children = await addChildren(cast);
      refusalCases(cast, children);
      childBetaCases(cast, children);
      familyToolCases(cast, children);
      childMcpToolCases(cast, children);
      wardShareCases(cast, children);
      familyCases(cast, children);
      insightPeople(cast, children);
      if (cast.asks) {
        permissionCases(cast, children);
        askCases(cast, children, options.claude);
      } else noModelCases(cast, children);
      childAssistantCases(cast, children);
      lateUseCases(cast, children);
      dailyNameCases(cast, children);
      euModelCases(cast);
      if (cast.asks) insightCases(cast, children);
    }
    console.log(`${area}: set up in ${Math.round(performance.now() - setup)} ms`);
    let ready = true;
    for (const { name, run } of cases) {
      const begin = performance.now();
      if (!ready) {
        // These checked nothing, so the run still fails. Some would wait minutes to find that out.
        results.push({ area, name, ok: false, ms: 0, error: `not run: "${familySetup}" failed` });
        skipped += 1;
        continue;
      }
      const before = world.leaks.size;
      /** @type {string|null} */
      let error = null;
      try {
        // oxlint-disable-next-line no-await-in-loop -- cases share the same people, in order
        await run();
      } catch (thrown) {
        error = thrown instanceof Error ? thrown.message : String(thrown);
      }
      const leaked = [...world.leaks].slice(before).map((leak) => `LEAK: ${leak}`);
      if (leaked.length) error = [...leaked, error ?? ''].join('\n');
      record(name, begin, error);
      if (name === familySetup && error !== null) ready = false;
    }
  } catch (thrown) {
    record(`${area}: setup`, setup, thrown instanceof Error ? thrown.message : String(thrown));
  } finally {
    // The members of a family delete their accounts at the same moment.
    const begin = performance.now();
    const left = await world.cleanUp();
    record(`${area}: every account can be deleted`, begin, left.length ? left.join('\n') : null);
  }
}

/**
 * Now and then `wrangler dev` answers a write with its own 500, "Network connection lost", instead
 * of passing it to the Worker. A resend could hide a real crash, so the case fails; this shows
 * what the emulator logged about it, with the requests just before. Local runs only.
 * @param {string} log */
function emulatorErrors(log) {
  // oxlint-disable-next-line no-control-regex -- the log is colored
  const lines = log.replace(/\u001b\[[0-9;]*m/g, '').split('\n');
  const shown = new Set();
  for (const [index, line] of lines.entries())
    if (/ProxyWorker|Network connection lost|failed after|kj\/|Fatal|Reloading/.test(line))
      for (let near = Math.max(0, index - 8); near <= index + 4; near += 1) shown.add(near);
  return [...shown]
    .slice(0, 120)
    .map((index) => `  ${index}: ${(lines[index] ?? '').slice(0, 300)}`);
}

try {
  await Promise.all(areas.map((area) => runArea(area)));
} finally {
  if (target.readLog && results.some((result) => !result.ok)) {
    const errors = emulatorErrors(target.readLog());
    console.log(
      ['From the local Worker’s log:', ...(errors.length ? errors : ['  no emulator errors'])].join(
        '\n',
      ),
    );
  }
  await target.close();
}
const failed = results.filter((result) => !result.ok).length;
const notRun = skipped ? `, ${skipped} not run because "${familySetup}" failed` : '';
const ms = Math.round(performance.now() - started);
mkdirSync('.perf', { recursive: true });
writeFileSync(
  '.perf/isolation.json',
  JSON.stringify({ origin: target.origin, ms, results }, null, 2),
);
console.log(
  `${results.length - failed} passed, ${failed - skipped} failed${notRun} in ${(ms / 1000).toFixed(1)} s`,
);
process.exitCode = failed || !results.length ? 1 : 0;

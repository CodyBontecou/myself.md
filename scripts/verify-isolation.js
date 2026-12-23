// Black-box isolation tests for myself.md Cloud (docs/cloud/isolation-report.md): synthetic
// people, families and assistants try to read, change or enumerate each other's data over HTTPS
// and MCP. Nothing here imports the implementation.
//
//   npm run verify:isolation                    a local Worker (needs `npm run dashboard:build`)
//   npm run verify:isolation -- --only <text>   the cases whose name contains the text
//
// Every case runs even after a failure. Exit 0: all passed; 1: a case failed or data leaked.
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createCast } from './isolation/cast.js';
import { credentialCases } from './isolation/credentials.js';
import { familyCases } from './isolation/family.js';
import { localTarget } from './isolation/local.js';
import { refusalCases } from './isolation/refusals.js';
import { shareCases } from './isolation/shares.js';
import { createWorld } from './isolation/world.js';

const areas = { credentials: credentialCases, shares: shareCases, family: familyCases };
const { values: options } = parseArgs({ options: { only: { type: 'string', default: '' } } });
const started = performance.now();
const target = await localTarget();
/** @type {Array<{area:string, name:string, ok:boolean, ms:number, error:string|null}>} */
const results = [];

/** One area with its own people, so areas run at the same time without affecting each other.
 * @param {keyof typeof areas} area */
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
      if (name.includes(options.only)) cases.push({ name, run });
    });
    if (area === 'family') refusalCases(cast);
    areas[area](cast);
    for (const { name, run } of cases) {
      const begin = performance.now();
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
    }
  } catch (thrown) {
    record(`${area}: setup`, setup, thrown instanceof Error ? thrown.message : String(thrown));
  } finally {
    for (const account of await world.cleanUp()) console.error(`not cleaned up: ${account}`);
  }
}

try {
  await Promise.all(
    /** @type {Array<keyof typeof areas>} */ (Object.keys(areas)).map((area) => runArea(area)),
  );
} finally {
  await target.close();
}
const failed = results.filter((result) => !result.ok).length;
const ms = Math.round(performance.now() - started);
mkdirSync('.perf', { recursive: true });
writeFileSync(
  '.perf/isolation.json',
  JSON.stringify({ origin: target.origin, ms, results }, null, 2),
);
console.log(`${results.length - failed} passed, ${failed} failed in ${(ms / 1000).toFixed(1)} s`);
process.exitCode = failed || !results.length ? 1 : 0;

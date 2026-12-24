// What myself.md's own agents (the weekly job and "Ask your data") may look at, and how they read
// it: always through the Read API as the viewer they are given (docs/cloud/agents.md).
import { sorted } from '../../core/collections.js';
import { permitted, regionsTaken } from './model.js';
import { sharedOwners } from './sharing-routes.js';
import { readDirectory, refusalThrown, SharingError } from './sharing-store.js';

/** @typedef {import('../../core/insight-patterns.js').RecordItem} RecordItem */

const maxPeople = 6;
/** Pages of up to 1000 records or 1 MiB for one range; a range that needs more is left out. */
const maxPages = 20;

/**
 * People who share with this account, except those it hid. `used` says whose data its agents may
 * read, those first: only people who turned on their own agent for this provider and haven't turned
 * it off, not children under the age of digital consent (the notice their guardian agreed to names
 * no model provider), nor anyone whose data is in a region the model may not get.
 * The others are listed so their names can be kept from the model too.
 * @param {Env} env @param {import('./sharing-routes.js').Account} me
 * @param {string|null} provider the company the data would go to
 */
export async function peopleSharing(env, { accountId: account, region }, provider) {
  const owners = (await sharedOwners(env, account)).filter((owner) => !owner.hidden);
  if (!owners.length) return [];
  const directory = await readDirectory(
    env.DIRECTORY,
    account,
    owners.map(({ owner }) => owner),
  );
  const taken = regionsTaken(region);
  const agreed = new Set(
    (
      await Promise.all(
        owners.map(async ({ owner, region: where }) =>
          directory.get(owner)?.consentAgeReached === true &&
          taken.includes(where) &&
          (await permitted(env, { accountId: owner, region: where }, provider))
            ? owner
            : null,
        ),
      )
    ).filter((owner) => owner !== null),
  );
  /** @param {(typeof owners)[number]} one */
  const allowed = ({ owner }) => agreed.has(owner);
  const inOrder = sorted(owners, (a, b) => (a.owner < b.owner ? -1 : 1));
  const may = inOrder.filter(allowed);
  return [...may, ...inOrder.filter((one) => !allowed(one))].map(
    ({ owner, region: where }, index) => ({
      owner,
      region: where,
      used: index < Math.min(may.length, maxPeople),
    }),
  );
}

/**
 * All records of these metrics in a date range, as the viewer may read them. Empty when the range
 * can't be read whole: part of a day would give wrong totals.
 * @param {ReturnType<typeof import('./accounts.js').storeIn>} store @param {import('./read.js').Viewer} viewer @param {string} owner
 * @param {readonly string[]} metrics @param {string} start @param {string} end @returns {Promise<RecordItem[]>}
 */
export async function readRange(store, viewer, owner, metrics, start, end) {
  const all = { type: 'all_available' };
  // An upload or a share change between pages refuses the cursor: start over once.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    /** @type {RecordItem[]} */
    const items = [];
    /** @type {string|null} */
    let cursor = null;
    try {
      for (let page = 0; page < maxPages; page += 1) {
        const { response } =
          /** @type {{response:{items:RecordItem[], next_cursor:string|null}}} */ (
            refusalThrown(
              // oxlint-disable-next-line eslint/no-await-in-loop -- each page needs the previous cursor
              await store.readAs(viewer, {
                owner,
                query: {
                  schema: 'healthmd.agent_data_query',
                  schema_version: 1,
                  operation: {
                    type: 'records',
                    metrics: { type: 'explicit', metric_ids: metrics },
                    sources: all,
                    dates: { type: 'exact', start_date: start, end_date: end },
                    times: all,
                    detail_level: 'common',
                  },
                  page: { max_items: 1000, max_bytes: 1_048_576, cursor },
                },
              }),
            )
          );
        items.push(...response.items);
        cursor = response.next_cursor;
        if (cursor === null) return items;
      }
      return [];
    } catch (error) {
      if (!(error instanceof SharingError && error.status === 400)) throw error;
    }
  }
  return [];
}

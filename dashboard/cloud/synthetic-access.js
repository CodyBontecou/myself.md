/* Synthetic stand-in for GET /api/cloud/access-log (docs/cloud/sharing-api.md, "Who looked at my
   data"): reads of Jordan's data by the canvas people and their assistants. Same JSON as the
   route: categories, dates and counts, never values. No real person's data. */

/** @typedef {import('./synthetic-sharing.js').Person} Person */
/** @typedef {'web'|'mcp'|'in_app_agent'|'scheduled'} ClientKind */
/** @typedef {'catalog'|'records'|'record_read'|'artifacts'|'artifact_read'} ReadOperation */
/** One read by someone other than the owner. @typedef {{id:number,at:string,viewer:Person,principal:'person'|'agent',client:{kind:ClientKind,name:string},operation:ReadOperation|string,categories:string[],first_date:string|null,last_date:string|null,records:number,artifacts:number}} AccessEntry */
/** @typedef {{entries:AccessEntry[],next_before:number|null}} AccessLog */
/** @typedef {{viewer?:string|undefined,assistantsOnly?:boolean,before?:number|undefined,limit?:number}} AccessQuery */

/** @param {string} id @param {string} name @returns {Person} */
const person = (id, name) => ({ id, name, initial: name.slice(0, 1) });
const riley = person('h_riley', 'Riley');
const morgan = person('h_morgan', 'Morgan');
const sam = person('h_sam', 'Sam');
const casey = person('h_casey', 'Casey');

/** Reads as [hours ago, viewer, principal, client kind, client name, operation, categories, days covered, records, artifacts]. */
const reads = /** @type {const} */ ([
  [2, riley, 'agent', 'mcp', 'Claude', 'records', ['sleep'], 14, 14, 0],
  [3, riley, 'person', 'web', 'myself.md', 'records', ['sleep', 'activity'], 14, 28, 0],
  [20, morgan, 'agent', 'mcp', 'ChatGPT', 'catalog', ['activity'], 0, 0, 0],
  [21, morgan, 'agent', 'mcp', 'ChatGPT', 'records', ['activity'], 30, 30, 0],
  [30, sam, 'person', 'web', 'myself.md', 'records', ['sleep'], 7, 7, 0],
  [52, riley, 'agent', 'scheduled', 'Claude', 'records', ['sleep', 'screen_time'], 7, 14, 0],
  [75, casey, 'agent', 'in_app_agent', 'Health.md', 'records', ['activity'], 30, 30, 0],
  [98, riley, 'person', 'web', 'myself.md', 'record_read', ['places'], 1, 1, 0],
  [140, morgan, 'person', 'web', 'myself.md', 'records', ['activity'], 30, 30, 0],
  [190, riley, 'agent', 'mcp', 'Claude', 'artifacts', ['sleep'], 0, 0, 3],
  [191, riley, 'agent', 'mcp', 'Claude', 'artifact_read', ['sleep'], 0, 0, 1],
  [260, sam, 'person', 'web', 'myself.md', 'records', ['sleep'], 30, 30, 0],
]);

/** @param {{now:number,today:string}} clock */
export function createSyntheticAccess({ now, today }) {
  const day = 86400000;
  /** @type {AccessEntry[]} */
  const log = reads.map(
    (
      [hours, viewer, principal, kind, name, operation, categories, days, records, artifacts],
      index,
    ) => {
      const last = new Date(Date.parse(today) - day).toISOString().slice(0, 10);
      const first = new Date(Date.parse(last) - (days - 1) * day).toISOString().slice(0, 10);
      return {
        id: 500 - index,
        at: new Date(now - hours * 3600000).toISOString(),
        viewer,
        principal,
        client: { kind, name },
        operation,
        categories: [...categories],
        first_date: days ? first : null,
        last_date: days ? last : null,
        records,
        artifacts,
      };
    },
  );
  return {
    /** Newest first; `before` pages by id. @param {AccessQuery} query @returns {Promise<AccessLog>} */
    accessLog: async ({ viewer, assistantsOnly, before, limit = 50 }) => {
      const matching = log.filter(
        (entry) =>
          (!viewer || entry.viewer.id === viewer) &&
          (!assistantsOnly || entry.client.kind !== 'web') &&
          (before === undefined || entry.id < before),
      );
      const entries = structuredClone(matching.slice(0, limit));
      return {
        entries,
        next_before: matching.length > limit ? (entries.at(-1)?.id ?? null) : null,
      };
    },
  };
}

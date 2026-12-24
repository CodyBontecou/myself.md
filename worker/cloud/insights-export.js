// The person's insights in "export everything" (docs/cloud/storage-api.md): one file per week.
// Only findings that cite nothing but this account's own current records. One that cites someone
// else's stays out: downloading in bulk is a separate permission in sharing, and a file can't be
// hidden again when the share ends.
import { storedInsights } from './insights-schema.js';
import { existingIds } from './owner-index.js';

/** The Monday (UTC) of a week. @param {number} time */
function weekOf(time) {
  const daysSinceMonday = (new Date(time).getUTCDay() + 6) % 7;
  return new Date(time - daysSinceMonday * 86_400_000).toISOString().slice(0, 10);
}

/** At most 12 weeks are kept, so this stays small.
 * @param {SqlStorage} sql @param {string} account
 * @returns {{file:string, insights:{insight_id:string, created_at:string, text:string, apps:string[], basis:object, record_ids:string[]}[]}[]} newest week first */
export function insightFiles(sql, account) {
  /** @type {Map<string, ReturnType<typeof insightFiles>[number]>} */
  const files = new Map();
  for (const { insight_id, created, finding, inputs } of storedInsights(sql)) {
    if (!inputs.every(({ owner }) => owner === account)) continue;
    const recordIds = [...new Set(inputs.flatMap(({ record_ids }) => record_ids))];
    if (existingIds(sql, recordIds).size !== recordIds.length) continue;
    const file = `insights/${weekOf(created)}.json`;
    const week = files.get(file) ?? { file, insights: [] };
    week.insights.push({
      insight_id,
      created_at: new Date(created).toISOString(),
      text: finding.text,
      apps: finding.apps,
      basis: finding.basis,
      record_ids: recordIds,
    });
    files.set(file, week);
  }
  return [...files.values()];
}

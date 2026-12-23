// Stored insights inside the viewer's own CloudStore, owned by the agents workstream
// (docs/cloud/agents.md). An insight belongs to the one person it was written for; what it says
// may come from other people's shared records, so every view is checked again with
// insightVisibleTo (insights.js). Rows are never read for anyone but this store's account.

/** @typedef {import('./sharing-schema.js').SqlLike} SqlLike */

/** Migrations, applied in order. Append only: never edit a shipped step.
 * @type {readonly string[]} */
const migrations = [
  `CREATE TABLE insights(
     insight_id TEXT PRIMARY KEY, created INTEGER NOT NULL, position INTEGER NOT NULL,
     finding TEXT NOT NULL, inputs TEXT NOT NULL);
   CREATE INDEX insights_created ON insights(created DESC, position);`,
];

/** @param {SqlLike} sql */
export function insightsSchema(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS insights_schema_version(version INTEGER NOT NULL)');
  const row = sql.exec('SELECT version FROM insights_schema_version').toArray()[0];
  if (!row) sql.exec('INSERT INTO insights_schema_version VALUES(0)');
  for (let version = row ? Number(row.version) : 0; version < migrations.length; version++) {
    sql.exec(/** @type {string} */ (migrations[version]));
    sql.exec('UPDATE insights_schema_version SET version=?', version + 1);
  }
}

/** Insights older than this are removed when new ones are stored. */
const keptMs = 12 * 7 * 86_400_000;

/**
 * @typedef {{text:string, apps:Array<'health_md'|'whereday'|'screentime_md'>, basis:{count:number, of:number|null, unit:'days'|'nights'}}} Finding
 * @typedef {{owner:string, record_ids:string[]}} Input
 * @typedef {{insight_id:string, created:number, finding:Finding, inputs:Input[]}} StoredInsight
 */

/** @param {SqlLike} sql @param {ReadonlyArray<{insight_id:string, finding:Finding, inputs:Input[]}>} insights @param {number} now */
export function saveInsights(sql, insights, now) {
  sql.exec('DELETE FROM insights WHERE created<?', now - keptMs);
  for (const [position, insight] of insights.entries())
    sql.exec(
      'INSERT INTO insights(insight_id,created,position,finding,inputs) VALUES(?,?,?,?,?)',
      insight.insight_id,
      now,
      position,
      JSON.stringify(insight.finding),
      JSON.stringify(insight.inputs),
    );
}

/** Newest first. Not yet checked for visibility. @param {SqlLike} sql @returns {StoredInsight[]} */
export function storedInsights(sql) {
  return sql
    .exec('SELECT * FROM insights ORDER BY created DESC, position, insight_id')
    .toArray()
    .map((row) => ({
      insight_id: String(row.insight_id),
      created: Number(row.created),
      finding: JSON.parse(String(row.finding)),
      inputs: JSON.parse(String(row.inputs)),
    }));
}

/**
 * Remove findings that say something about this owner's deleted records. Call inside the delete's
 * transaction, after the records are gone. Findings in other people's stores that cite them stop
 * showing at once (insightVisibleTo) and are removed there by the next run or after 12 weeks.
 * @param {SqlLike} sql @param {string} owner @param {boolean} everything the owner deleted all data
 */
export function deleteInsightsOfMissingRecords(sql, owner, everything) {
  if (everything) {
    sql.exec('DELETE FROM insights');
    return;
  }
  sql.exec(
    `DELETE FROM insights WHERE EXISTS (
       SELECT 1 FROM json_each(insights.inputs) i, json_each(i.value,'$.record_ids') c
       WHERE json_extract(i.value,'$.owner')=?
         AND NOT EXISTS (SELECT 1 FROM records r WHERE r.record_id=c.value))`,
    owner,
  );
}

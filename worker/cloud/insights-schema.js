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
  // One row per weekly run, so a message delivered twice doesn't write (or pay) twice.
  `CREATE TABLE insight_runs(week TEXT PRIMARY KEY, started INTEGER NOT NULL, finished INTEGER);`,
  // Questions asked per month: counts only, never the question.
  `CREATE TABLE agent_use(month TEXT PRIMARY KEY, asks INTEGER NOT NULL);`,
  // The one-time permission to send data to a model provider: the last one given, and its end.
  `CREATE TABLE agent_permission(
     only INTEGER PRIMARY KEY CHECK(only=1), provider TEXT NOT NULL, version TEXT NOT NULL,
     agreed INTEGER NOT NULL, ended INTEGER);`,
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

/** A run that hasn't finished after this long has died, and its week may be tried again. */
const runMs = 30 * 60_000;

/** Claim one week's run. Call inside a transaction.
 * @param {SqlLike} sql @param {string} week @param {number} now @returns {'claimed'|'running'|'finished'} */
export function claimInsightRun(sql, week, now) {
  sql.exec('DELETE FROM insight_runs WHERE started<?', now - keptMs);
  const row = sql
    .exec('SELECT started, finished FROM insight_runs WHERE week=?', week)
    .toArray()[0];
  if (row && row.finished !== null) return 'finished';
  if (row && Number(row.started) > now - runMs) return 'running';
  sql.exec(
    'INSERT OR REPLACE INTO insight_runs(week,started,finished) VALUES(?,?,NULL)',
    week,
    now,
  );
  return 'claimed';
}

/** Close a claimed run, or give the week back so it can be tried again.
 * @param {SqlLike} sql @param {string} week @param {boolean} finished @param {number} now */
export function endInsightRun(sql, week, finished, now) {
  if (finished) sql.exec('UPDATE insight_runs SET finished=? WHERE week=?', now, week);
  else sql.exec('DELETE FROM insight_runs WHERE week=?', week);
}

/** Count one question if the month has room for it.
 * @param {SqlLike} sql @param {string} month YYYY-MM @param {number} limit */
export function takeAsk(sql, month, limit) {
  const asks = asksUsed(sql, month);
  if (asks >= limit) return false;
  sql.exec('INSERT OR REPLACE INTO agent_use(month,asks) VALUES(?,?)', month, asks + 1);
  return true;
}
/** @param {SqlLike} sql @param {string} month */
export function asksUsed(sql, month) {
  const row = sql.exec('SELECT asks FROM agent_use WHERE month=?', month).toArray()[0];
  return row ? Number(row.asks) : 0;
}
/** Give one back when it couldn't be answered. @param {SqlLike} sql @param {string} month */
export function returnAsk(sql, month) {
  sql.exec('UPDATE agent_use SET asks=asks-1 WHERE month=? AND asks>0', month);
}

/** @typedef {{provider:string, version:string, agreed:number, ended:number|null}} AgentPermission */

/** @param {SqlLike} sql @returns {AgentPermission|null} */
export function agentPermission(sql) {
  const row = sql.exec('SELECT * FROM agent_permission').toArray()[0];
  return row
    ? {
        provider: String(row.provider),
        version: String(row.version),
        agreed: Number(row.agreed),
        ended: row.ended === null ? null : Number(row.ended),
      }
    : null;
}
/** @param {SqlLike} sql @param {string} provider @param {string} version @param {number} now */
export function giveAgentPermission(sql, provider, version, now) {
  sql.exec(
    'INSERT OR REPLACE INTO agent_permission(only,provider,version,agreed,ended) VALUES(1,?,?,?,NULL)',
    provider,
    version,
    now,
  );
}
/** @param {SqlLike} sql @param {number} now */
export function endAgentPermission(sql, now) {
  sql.exec('UPDATE agent_permission SET ended=? WHERE ended IS NULL', now);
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
         AND NOT EXISTS (SELECT 1 FROM record_lookup r WHERE r.record_id=c.value))`,
    owner,
  );
}

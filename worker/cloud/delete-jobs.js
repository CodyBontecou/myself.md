// Deletes as jobs (docs/cloud/storage-api.md, "POST /api/cloud/delete"). A delete is written as a
// job before any of it runs; from then on every reader leaves out what it selects, until the job's
// steps have removed it. Hidden is the job's selection bounded by the moment it was accepted: a
// file counts when it was first sent at or before the job's `accepted_seq` (`blobs.first_seq`,
// which a redaction copies and pruning never raises), so a re-send of the same bytes or a redacted
// copy stays hidden, and a file first sent after acceptance is new data and stays visible.

/** Store migration step (appended to store.js `migrations`). */
export const deleteJobsMigration = `CREATE TABLE delete_jobs(
     job_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, type TEXT NOT NULL, app TEXT,
     start_date TEXT, end_date TEXT, metric_ids TEXT, accepted_seq INTEGER NOT NULL,
     accepted INTEGER NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
     next_try INTEGER NOT NULL DEFAULT 0, reason TEXT, totals TEXT NOT NULL DEFAULT '{}',
     notes TEXT NOT NULL DEFAULT '[]', disconnected INTEGER);
   CREATE INDEX delete_jobs_status ON delete_jobs(status, accepted);`;

/** Second step (appended after it): a step's start mark (`in_step`, still set after a store
 * reset), halvings of the step size (`shrink`), and the `all` job that took a job over. */
export const deleteJobsStepMigration = `ALTER TABLE delete_jobs ADD COLUMN in_step INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE delete_jobs ADD COLUMN shrink INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE delete_jobs ADD COLUMN replaced_by TEXT;`;

/** Statuses whose selection is hidden. */
export const activeStatuses = ['queued', 'running', 'retrying'];
const active = `j.status IN ('queued','running','retrying')`;

/** The file `sha` was first sent at or before job `j` was accepted (`blobs.first_seq`: kept when
 * that revision is pruned, copied by a redaction). @param {string} sha the file's id, as SQL */
const acceptedFile = (sha) =>
  `(SELECT fb.first_seq FROM blobs fb WHERE fb.sha256 = ${sha}) <= j.accepted_seq`;

/** A run `s` matches job `j`'s selection (as store.js deletePlan selects runs). */
const runMatches = `(j.type = 'all'
  OR (j.type = 'dates' AND s.owner_date BETWEEN j.start_date AND j.end_date)
  OR (j.type = 'app' AND s.app = j.app
      AND (j.start_date IS NULL OR s.owner_date BETWEEN j.start_date AND j.end_date))
  OR (j.type = 'metrics' AND EXISTS (SELECT 1 FROM json_each(s.metric_ids) m
      WHERE m.value IN (SELECT value FROM json_each(j.metric_ids)))))`;

/** A revision `v` of connection `c` matches job `j` (deletePlan's files with no records). */
const revisionMatches = `(j.type = 'all'
  OR (j.type = 'dates' AND v.owner_date BETWEEN j.start_date AND j.end_date)
  OR (j.type = 'app' AND c.app = j.app
      AND (j.start_date IS NULL OR v.owner_date BETWEEN j.start_date AND j.end_date)))`;

/** SQL: run `s` is selected by an unfinished delete. */
export const runHidden = `EXISTS (SELECT 1 FROM delete_jobs j WHERE ${active}
  AND ${acceptedFile('s.artifact_id')} AND ${runMatches})`;

/**
 * SQL: the file `sha` holds something an unfinished delete selects (a run, or the file itself
 * for all, dates and app). Readers of whole files (raw bytes, exports, late phone use) leave it
 * out until the job has redacted or deleted it.
 * @param {string} sha the file's id, as SQL
 * @param {boolean} [wholeOnly] only selections that remove whole days or apps (not metrics):
 *   for counts of what is stored, where a file losing one metric still counts
 */
export function fileHidden(sha, wholeOnly = false) {
  return `EXISTS (SELECT 1 FROM delete_jobs j WHERE ${active}
    ${wholeOnly ? "AND j.type <> 'metrics'" : ''} AND ${acceptedFile(sha)} AND (
      EXISTS (SELECT 1 FROM series s WHERE s.artifact_id = ${sha} AND ${runMatches})
      OR EXISTS (SELECT 1 FROM revisions v JOIN connections c ON c.id = v.connection_id
        WHERE v.sha256 = ${sha} AND ${revisionMatches})))`;
}

/** SQL: no visible run of file `m.artifact_id` has metric `m.metric_id` (coverage rows). */
export const metricHidden = `(EXISTS (SELECT 1 FROM delete_jobs j WHERE ${active})
  AND NOT EXISTS (SELECT 1 FROM series s, json_each(s.metric_ids) x
    WHERE s.artifact_id = m.artifact_id AND x.value = m.metric_id AND NOT ${runHidden}))`;

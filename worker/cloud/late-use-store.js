// Late phone use (`screentime.late_phone_minutes`, core/late-phone-use.js), derived in the
// person's store from the screentime.md device-day files already stored there; nothing new is
// uploaded. Each phone connection gets one row per evening, recomputed after its evening or the
// next morning changes (upload, same-day replacement, delete, redaction). Commits and deletes
// only queue the evenings (synchronous, inside their transaction); the store's alarm reads the
// stored files and recomputes them.
//
// Reading goes through sharing's Read API (readAs): `lateUseDays` is store-internal and must not
// become a Worker-callable method, so no page or tool reads it past the viewer's grants.
import { addDays, lateDayOf, lateUse } from '../../core/late-phone-use.js';
import { fileHidden } from './delete-jobs.js';

/** @typedef {import('./sharing-schema.js').SqlLike} SqlLike */

const kind = 'screentime_device_day';
/** Evenings recomputed per alarm step. */
const stepEvenings = 50;

/** @param {SqlLike} sql */
export function lateUseSchema(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS late_use(
      connection_id TEXT NOT NULL, evening TEXT NOT NULL, minutes INTEGER NOT NULL,
      provisional INTEGER NOT NULL, PRIMARY KEY(connection_id, evening)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS late_use_evening ON late_use(evening);
    CREATE TABLE IF NOT EXISTS late_use_dirty(
      connection_id TEXT NOT NULL, evening TEXT NOT NULL, seq INTEGER NOT NULL,
      PRIMARY KEY(connection_id, evening)) WITHOUT ROWID;`);
}

/** Queue the evenings a change to one partition can move: its own date's evening and the
 * evening before it (whose window ends that morning). Other kinds are ignored.
 * @param {SqlLike} sql @param {string} connectionId @param {string} artifactKind @param {string} ownerDate
 * @returns {boolean} whether anything was queued */
export function queueLateUse(sql, connectionId, artifactKind, ownerDate) {
  if (artifactKind !== kind || !/^\d{4}-\d{2}-\d{2}$/.test(ownerDate)) return false;
  for (const evening of [addDays(ownerDate, -1), ownerDate])
    sql.exec(
      `INSERT INTO late_use_dirty(connection_id,evening,seq) VALUES(?,?,1)
       ON CONFLICT(connection_id,evening) DO UPDATE SET seq=late_use_dirty.seq+1`,
      connectionId,
      evening,
    );
  return true;
}

/** @param {SqlLike} sql */
export function lateUsePending(sql) {
  return sql.exec('SELECT 1 FROM late_use_dirty LIMIT 1').toArray().length > 0;
}

/** The stored file a connection's day reads from: its authoritative revision, or null. A file an
 * unfinished delete selects counts as gone (the delete queued its evenings when accepted).
 * @param {SqlLike} sql @param {string} connectionId @param {string} date */
function authoritative(sql, connectionId, date) {
  const row = sql
    .exec(
      `SELECT sha256 FROM revisions WHERE connection_id=? AND artifact_kind=? AND owner_date=?
       AND authoritative=1 AND NOT ${fileHidden('revisions.sha256')} LIMIT 1`,
      connectionId,
      kind,
      date,
    )
    .toArray()[0];
  return row ? String(row.sha256) : null;
}

/** One stored device-day file, parsed for the measure, or null when it's missing or unreadable.
 * @param {(artifactId:string)=>Promise<Uint8Array>} bytes @param {string|null} artifactId @param {string} date */
async function lateDay(bytes, artifactId, date) {
  if (!artifactId) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      await bytes(artifactId),
    );
    const day = lateDayOf(JSON.parse(text));
    return day && day.date === date ? day : null;
  } catch {
    return null;
  }
}

/** Recompute up to `stepEvenings` queued evenings from the stored files. An evening queued again
 * while it was being read stays queued.
 * @param {SqlLike} sql @param {(artifactId:string)=>Promise<Uint8Array>} bytes */
export async function refreshLateUse(sql, bytes) {
  const queued = sql
    .exec(
      'SELECT connection_id, evening, seq FROM late_use_dirty ORDER BY evening DESC LIMIT ?',
      stepEvenings,
    )
    .toArray();
  for (const row of queued) {
    const connectionId = String(row.connection_id);
    const evening = String(row.evening);
    const next = addDays(evening, 1);
    const eveningId = authoritative(sql, connectionId, evening);
    const nextId = authoritative(sql, connectionId, next);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one evening at a time bounds memory
    const [eveningDay, nextDay] = await Promise.all([
      lateDay(bytes, eveningId, evening),
      lateDay(bytes, nextId, next),
    ]);
    const value = lateUse(eveningDay, nextDay);
    const still = sql
      .exec(
        'SELECT seq FROM late_use_dirty WHERE connection_id=? AND evening=?',
        connectionId,
        evening,
      )
      .toArray()[0];
    if (!still || Number(still.seq) !== Number(row.seq)) continue;
    if (value && value.minutes !== null)
      sql.exec(
        `INSERT INTO late_use(connection_id,evening,minutes,provisional) VALUES(?,?,?,?)
         ON CONFLICT(connection_id,evening) DO UPDATE SET minutes=excluded.minutes, provisional=excluded.provisional`,
        connectionId,
        evening,
        value.minutes,
        value.provisional ? 1 : 0,
      );
    else
      sql.exec('DELETE FROM late_use WHERE connection_id=? AND evening=?', connectionId, evening);
    sql.exec(
      'DELETE FROM late_use_dirty WHERE connection_id=? AND evening=? AND seq=?',
      connectionId,
      evening,
      Number(row.seq),
    );
  }
}

/** Late phone use per evening in [start, end], summed over the person's phones. A day is
 * provisional when any phone's value is, or while one of its evenings waits to be recomputed.
 * Store-internal: sharing's Read API calls it after its own visibility checks.
 * @param {SqlLike} sql @param {string} start @param {string} end
 * @returns {Array<{date:string,value:number,provisional:boolean}>} */
export function lateUseDays(sql, start, end) {
  return sql
    .exec(
      `SELECT u.evening, SUM(u.minutes) minutes,
         MAX(u.provisional) OR EXISTS(SELECT 1 FROM late_use_dirty d WHERE d.evening=u.evening) provisional
       FROM late_use u WHERE u.evening BETWEEN ? AND ? GROUP BY u.evening ORDER BY u.evening`,
      start,
      end,
    )
    .toArray()
    .map((row) => ({
      date: String(row.evening),
      value: Number(row.minutes),
      provisional: Boolean(row.provisional),
    }));
}

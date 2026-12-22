// Monthly Cloudflare cost per active user for myself.md Cloud (docs/cloud/cost-per-user.md).
// Coefficients were measured on staging with scripts/staging-cost.js (wrangler tail CPU and wall
// time, COST_TRACE SQLite rows and database size); usage profiles come from the apps' measured
// synthetic days. Prices are Cloudflare's published Workers Paid prices (checked 2026-12-22).
// Prints marginal cost (beyond the account's included allowances), which is what scales with users.

const prices = {
  workerRequests: 0.3 / 1e6, // per request
  workerCpuMs: 0.02 / 1e6, // per CPU ms
  doRequests: 0.15 / 1e6, // per request (each RPC call)
  doGbSeconds: 12.5 / 1e6, // per GB-s, 128 MB per object
  doRowsWritten: 1 / 1e6,
  doRowsRead: 0.001 / 1e6,
  doStorageGbMonth: 0.2,
  r2StorageGbMonth: 0.0185, // the announced rate (0.015 today)
  r2ClassA: 4.5 / 1e6, // one PutObject per stored artifact
};

/** Measured on staging, 2026-12-22 (runs in .perf/cost-*.json). */
const measured = {
  workerCpuMsPerUpload: 14 + 2.1, // ingest fixed + the /known check
  workerCpuMsPerMb: 206,
  workerRequestsPerUpload: 2, // /known + /ingest
  doCallsPerUploadFixed: 4, // known, admit, commit, catalogChanged
  recordsPerStageCall: 2000,
  doCpuMsPerRecord: 0.044,
  doWallMsPerUploadFixed: 240,
  doWallMsPerRecord: 0.11,
  rowsWrittenPerRecord: 4, // record row + primary key + two indexes
  rowsWrittenPerUploadFixed: 20,
  rowsReadPerUpload: 7000, // promotion and catalog reads (commit dominates)
  sqliteBytesPerRecord: 640, // database growth per indexed record
  r2OverheadBytes: 28, // AES-GCM tag + nonce; no compression today
};

/** One app's daily uploads: records and bytes per upload, uploads per day. */
/** @typedef {{label:string, records:number, bytes:number, perDay:number}} Stream */

/** Sizes measured by the app sessions on 22 December 2026 with their real artifact builders and
 * synthetic days; Health.md by detail level (Summary is the default).
 * @type {Record<string, Stream[]>} */
const profiles = {
  light: [
    { label: 'Health.md Summary, phone only', records: 13, bytes: 1_312, perDay: 1 },
    { label: 'Whereday visits (quiet, partial+complete)', records: 12, bytes: 1_927, perDay: 2 },
    { label: 'screentime.md phone (light)', records: 140, bytes: 53_000, perDay: 1 },
  ],
  typical: [
    {
      label: 'Health.md Detailed time-series, phone + Watch',
      records: 666,
      bytes: 63_609,
      perDay: 1,
    },
    { label: 'Whereday visits (busy, partial+complete)', records: 34, bytes: 6_582, perDay: 2 },
    { label: 'Whereday points 500/day (partial+complete)', records: 500, bytes: 96_177, perDay: 2 },
    { label: 'screentime.md phone + Mac', records: 500, bytes: 190_000, perDay: 1 },
  ],
  heavy: [
    { label: 'Health.md Lossless, phone + Watch', records: 5_781, bytes: 11_276_076, perDay: 1 },
    { label: 'Whereday visits (busy, partial+complete)', records: 34, bytes: 6_582, perDay: 2 },
    {
      label: 'Whereday points 1,500/day (partial+complete)',
      records: 1500,
      bytes: 288_050,
      perDay: 2,
    },
    { label: 'screentime.md phone + Mac', records: 500, bytes: 190_000, perDay: 1 },
  ],
  extreme: [
    {
      label: 'Health.md Lossless with a daily workout and route',
      records: 10_824,
      bytes: 28_309_918,
      perDay: 1,
    },
    { label: 'Whereday visits (busy, partial+complete)', records: 34, bytes: 6_582, perDay: 2 },
    {
      label: 'Whereday points 1,500/day (partial+complete)',
      records: 1500,
      bytes: 288_050,
      perDay: 2,
    },
    {
      label: 'screentime.md phone+Mac, "refresh today" every 2 h',
      records: 500,
      bytes: 190_000,
      perDay: 13,
    },
  ],
};

/** @param {Stream[]} streams @param {number} days */
function month(streams, days = 30) {
  let uploads = 0;
  let records = 0;
  let bytes = 0;
  let doCalls = 0;
  for (const stream of streams) {
    const count = stream.perDay * days;
    uploads += count;
    records += count * stream.records;
    bytes += count * stream.bytes;
    doCalls +=
      count *
      (measured.doCallsPerUploadFixed + Math.ceil(stream.records / measured.recordsPerStageCall));
  }
  const workerCpuMs =
    uploads * measured.workerCpuMsPerUpload + (bytes / 1e6) * measured.workerCpuMsPerMb;
  const doWallMs = uploads * measured.doWallMsPerUploadFixed + records * measured.doWallMsPerRecord;
  const rowsWritten =
    records * measured.rowsWrittenPerRecord + uploads * measured.rowsWrittenPerUploadFixed;
  const sqliteGb = (records * measured.sqliteBytesPerRecord) / 1e9;
  const r2Gb = (bytes + uploads * measured.r2OverheadBytes) / 1e9;
  const compute = {
    workerRequests: uploads * measured.workerRequestsPerUpload * prices.workerRequests,
    workerCpu: workerCpuMs * prices.workerCpuMs,
    doRequests: doCalls * prices.doRequests,
    doDuration: (doWallMs / 1000) * 0.125 * prices.doGbSeconds,
    rowsWritten: rowsWritten * prices.doRowsWritten,
    rowsRead: uploads * measured.rowsReadPerUpload * prices.doRowsRead,
    r2Puts: uploads * prices.r2ClassA,
  };
  const computeTotal = Object.values(compute).reduce((sum, value) => sum + value, 0);
  // Storage added this month; each month of history keeps costing this much per month.
  const storagePerMonthOfHistory =
    sqliteGb * prices.doStorageGbMonth + r2Gb * prices.r2StorageGbMonth;
  return {
    uploads,
    records,
    bytes,
    sqliteGb,
    r2Gb,
    compute,
    computeTotal,
    storagePerMonthOfHistory,
  };
}

const dollars = (/** @type {number} */ value) => `$${value.toFixed(value < 0.1 ? 4 : 3)}`;
for (const [name, streams] of Object.entries(profiles)) {
  const m = month(streams);
  const afterYear = m.computeTotal + 12 * m.storagePerMonthOfHistory;
  console.log(
    JSON.stringify({
      profile: name,
      uploads_per_month: m.uploads,
      records_per_month: m.records,
      raw_mb_per_month: Math.round(m.bytes / 1e5) / 10,
      sqlite_mb_per_month: Math.round(m.sqliteGb * 1e4) / 10,
      compute_per_month: dollars(m.computeTotal),
      compute_breakdown: Object.fromEntries(
        Object.entries(m.compute).map(([k, v]) => [k, dollars(v)]),
      ),
      storage_per_month_per_month_of_history: dollars(m.storagePerMonthOfHistory),
      month_1_total: dollars(m.computeTotal + m.storagePerMonthOfHistory),
      month_12_total: dollars(afterYear),
      month_36_total: dollars(m.computeTotal + 36 * m.storagePerMonthOfHistory),
      backfill_one_year_once: dollars(month(streams, 365).computeTotal),
      quota_10gb_reached_after_months: Math.round((10 / (m.r2Gb || 1e-9)) * 10) / 10,
      index_10gb_reached_after_months: Math.round((10 / (m.sqliteGb || 1e-9)) * 10) / 10,
    }),
  );
}

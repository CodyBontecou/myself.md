# myself.md Cloud: Read API and owner-store read interface

Status: **proposal, owned by the sharing workstream** (branch `cloud-sharing`). The ingest
workstream (`cloud-ingest`) implements the owner index described in [Owner index](#owner-index-implemented-by-ingest);
sharing builds the Read API on top of it and develops against an in-memory stub until ingest
lands. Change this file in a PR to `cloud` and say so in the PR description; both sessions
review it.

Sources: design doc (Architecture, Storage and isolation, Sharing model, Agents), contract
health-md `cloud` branch `packages/contracts/proposals/cloud-sharing-v1` (vendored vectors in
[`vectors/`](vectors/README.md)), and Agent Data v1 (`packages/contracts/agent-data/v1`).

## One rule

Every reader goes through one Read API: web pages, the in-app chat, outside assistants over
OAuth MCP and scheduled insight jobs. The Read API asks the **owner's** store for what this
viewer may see. The decision is made inside the owner's Durable Object by `core/data-share.js`
(the contract port, checked by `npm run verify:data-share`), on every read, cursors included.
No page, tool or job reads the owner index directly, so a page can never show more than an
agent could read, or the other way round.

```
web page       ┐
in-app chat    ├─► worker/cloud/read-api.js ─RPC─► owner DO: readAs(viewer, operation)
MCP tool       │   (viewer resolved from the         1. principal may read? (contract)
scheduled job  ┘    session or OAuth token)          2. owner + viewer rows from D1
                                                     3. owner's shares (DO SQLite)
                                                     4. owner index ∩ shares ∩ request
                                                     5. access log entry (no values)
                                                     → agent_query_response v1
```

## Identities

- `account_id`: an opaque id matching the contract's `opaque_id` (`^[A-Za-z0-9_-]{1,64}$`),
  random, owned by ingest (accounts). It is what shares, families and the access log name.
  It is never an email or an OAuth subject.
- Ingest exports `ownerStore(env, accountId)` from `worker/cloud/accounts.js`, returning the
  owner's Durable Object stub in the owner's jurisdiction (EU accounts in the EU). The Read API
  never builds stub names itself.
- `Viewer` (resolved by the Worker, never from a request body):

  ```js
  /** @typedef {{account:string, principal:'person'|'agent', client:{kind:'web'|'mcp'|'in_app_agent'|'scheduled', id:string, name:string}}} Viewer */
  ```

  `principal` follows the contract: a signed-in session is `person`; an OAuth MCP token, the
  in-app chat and scheduled jobs are `agent`. Upload credentials never reach the Read API
  (contract: `upload_token` may only `ingest`).

## Owner index (implemented by ingest)

Lives in the owner's Durable Object SQLite. Synchronous where it touches only SQLite; async only
for R2 bytes. Ingest decides table layout; these functions are the agreement.

**Built** (`worker/cloud/owner-index.js`, methods on `CloudStore`). Records are indexed when a
blob is first stored (record model: [app-api.md §8](app-api.md#8-indexing-what-becomes-readable));
a record is visible while a revision of its artifact is authoritative. `coverage()` aggregates
per-artifact metric rows computed at index time. `readValue` and `readArtifactChunk` decrypt the
whole R2 object (AES-GCM has no ranged reads) and keep up to 16 MiB of recent artifacts in memory.
After an upload changes the view, ingest calls `sharingCatalogChanged`. With `ALLOW_HTTP_DEV=1` and
`CLOUD_TEST_ROUTES=1` only, `POST /v1/test/owner-index` (upload credential; `{op, args}`) calls these methods and the
owner's own `readAs` on the real store, for local end-to-end suites.

After an owner delete ([storage-api.md](storage-api.md#post-apicloud-delete--built)), records
outside the selection keep their `record_id`: a record id is minted when its bytes are first
indexed, and a redaction keeps it. Their `artifact_id` becomes the redacted artifact's id (no
longer the plain sha256 of its bytes), and `revision()` changes in the same transaction.
For sharing, that means: cursors opened before the delete are refused (400); shares are
re-materialized without deleted metrics (a new revision, same share); a finding citing any
deleted record is hidden while one citing only survivors stays visible; and the same bytes sent
again stay deleted. `scripts/verify-read-api-store.js` section 7 checks each of these.

```ts
/**
 * @typedef {{
 *   record_id: string,          // agent-data v1 record id
 *   artifact_id: string,        // sha256 of the stored artifact bytes (v1 revision id)
 *   app: 'health_md'|'whereday'|'screentime_md',
 *   metric_ids: string[],       // exact v1 attribution, never aliased
 *   source_id: string,
 *   detail_level: 'common'|'lossless',
 *   owner_date: string|null,    // YYYY-MM-DD
 *   start_time: string|null,    // RFC 3339 with offset
 *   end_time: string|null,
 *   capture_status: 'complete'|'partial',
 *   artifact: {artifact_id:string, schema:string, schema_version:number},
 *   locator: object,            // v1 locator
 *   byte_length: number,        // size of the record's JSON value
 * }} IndexedRecord
 *
 * @typedef {{
 *   artifact_id: string, app: IndexedRecord['app'], kind: string, schema: string,
 *   schema_version: number, owner_date: string, byte_count: number,
 *   completeness: 'complete'|'partial',
 *   connection_id: string, device_name: string,
 * }} IndexedArtifact
 */
// Shape only (written as TypeScript for brevity; the implementation is JS with JSDoc).
interface OwnerIndex {
  /** Changes whenever promotion or deletion changes what the index returns. */
  revision(): string;
  /** Promoted (authoritative) records only, in a stable order. `filter` may narrow; it must never widen. */
  scanRecords(
    filter: RecordRequest,
    after: string | null,
    limit: number,
  ): { records: IndexedRecord[]; next: string | null };
  /** Every promoted record in one artifact (the bulk rule checks all of them). */
  recordsOfArtifact(artifactId: string): IndexedRecord[];
  scanArtifacts(
    after: string | null,
    limit: number,
  ): { artifacts: IndexedArtifact[]; next: string | null };
  /** Ids of the given records that still exist (insights). */
  existing(recordIds: string[]): Set<string>;
  /** Coverage for the catalog: per metric_id × source_id × detail_level, first/last owner_date and count. */
  coverage(): Array<{
    metric_id: string;
    source_id: string;
    detail_level: string;
    app: string;
    first_date: string | null;
    last_date: string | null;
    records: number;
  }>;
  /** Bounded reads; the Read API has already authorized the id. */
  readValue(recordId: string): Promise<unknown>;
  readArtifactChunk(artifactId: string, offset: number, maxBytes: number): Promise<Uint8Array>;
}
```

Notes for ingest:

- Index **metric ids only**. Sensitivity is resolved at read time by the Read API from the
  metric registry (`core/metric-registry.js`, sharing-owned), so a registry change applies to
  stored data without a reindex. An unknown metric is _unclassified_, which the contract hides
  under "All" until the owner names it.
- Health values never go to D1 and never into logs, receipts or errors.
- Deletion (contract §Deletion) must update `revision()` in the same transaction, so cursors
  minted before a delete are rejected.
- **Promoted** means authoritative within its partition. Partitions are per connection:
  `(app, device, profile, artifact_kind, owner_date)`. One owner date can therefore have
  several authoritative artifacts (an iPhone and a Pixel both sending `health_data_daily`), and
  `scanRecords` returns all of them. The same source sample can appear under two artifacts with
  different `record_id`s. Neither the index nor the Read API merges or drops them: Agent Data v1
  invents no cross-device equivalence, and the facts-only tools return what was uploaded. Pages
  may group by device for display; that is presentation, not access.
- `IndexedArtifact` also carries `connection_id` and `device_name` (both health-free). The Read
  API returns `device_name` only to the owner. Other viewers get `connection_id`, which is
  opaque, because a device name can be personal.
- `scanArtifacts` and `scanRecords` return authoritative revisions only. Superseded revisions
  stay in the store for history and the owner's own export. They are never readable through the
  Read API, not even with bulk download.

## Sharing-owned state (built)

The owner store is `CloudStore` (`worker/cloud/store.js`, ingest-owned), one per account id,
EU accounts in the EU jurisdiction. Sharing's tables live in the same SQLite, created by
`sharingSchema` (`worker/cloud/sharing-schema.js`, with its own version table):

- `sharing_owner`: the account id this store belongs to. Recorded on first use; any later
  mismatch fails closed.
- `sharing_shares`: one row per audience (unique `audience_key`). It holds the owner's
  **intent** (the share screen's choices, `core/share-intent.js`) and the `healthmd.data_share`
  v1 **document** materialized from it, plus `revision`, `created`, `updated`. The document is
  null while the chosen categories have no data in the store yet; such a share shares nothing.
- `sharing_access_log`: `at`, viewer, principal, client kind and name, operation, category list,
  first and last owner date read, record count, artifact count, share ids. **Never values,
  dates of individual records, or cursors.** The owner's reads of their own data are not
  logged. Kept for 365 days.

In D1 `DIRECTORY` (`worker/migrations/cloud-sharing.sql`; no health values):

- `families(family_id, organizer, created)`.
- `family_members(account_id PRIMARY KEY, family_id, role, guardian, consent_age_reached, joined)`:
  one family per account.
- `family_invites(token_hash, family_id, created_by, expires, used_by, used)`: one-time, 7 days.
- `guardian_consents(child, guardian, method, notice_version, at)`.
- `share_edges(owner, audience_type, audience_id, share_id, revision, expires, apps)`: a
  **hint** for "Shared with me" and the apps' "what's shared" line. The owner store rewrites
  its edges after every change and on every list. Authority stays in the owner store, so a
  stale edge reads as empty.

Directory rows come from D1 inside the owner store (`readDirectory`). An account with no family
row is an adult on its own; an account missing from `cloud_accounts` is reached by no share.
Callers cannot pass a directory.

### Share management: `CloudStore.manageShares(actor, action)`

`actor` is `{account, principal}`, resolved by the Worker from the session. `action.owner` is the
store's account id. Only `principal: 'person'` may manage (the contract). Adults manage their own
sharing. Below the age of digital consent, the guardian may create and widen shares; the child
and the guardian may narrow, revoke and stop all (`intentNarrows` decides what counts as
narrowing). From that age on, only the teen.

| `action.type` | Fields                                            | Result                                                                                     |
| ------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `list`        |                                                   | `{shares:[{shareId, audience, intent, revision, pending, grid}], effective}`               |
| `save`        | `intent`                                          | Creates or replaces the share for that audience; "None" deletes it. Same result as `list`. |
| `revoke`      | `shareId`                                         | Deletes one share. Same result as `list`.                                                  |
| `stop_all`    |                                                   | Deletes every share. Same result as `list`.                                                |
| `access_log`  | `viewer?`, `assistantsOnly?`, `before?`, `limit?` | `{entries}`, newest first.                                                                 |

Refusals are `SharingError` with an HTTP `status` (400 invalid, 403 not allowed, 404 no such
account, 500 store/owner mismatch).

**Ingest calls `sharingCatalogChanged(store, accountId)` after promotion or deletion changes
the catalog** (the metric ids in `coverage()`). It re-materializes every share; a share whose
granted metrics change gets a new revision. A share may name any number of metrics.

`sharingSummary(env, accountId, app)` returns `{people, family}` for the app's "what's shared"
line, from `share_edges` (unexpired, and family edges only while the owner is in that family).

## Read API (built: `worker/cloud/read.js`)

One entry point: `CloudStore.readAs(viewer, {owner, query})`. `query` is an Agent Data v1
`healthmd.agent_data_query`; the answer is `{response, timing}`, where `response` is a
`healthmd.agent_query_response` v1. Web pages, the in-app chat, outside assistants (MCP) and
scheduled jobs all call it, through the owner's store (`ownerStore(env, owner)`).

`viewer` is `{account, principal: 'person'|'agent', client: {kind: 'web'|'mcp'|'in_app_agent'|'scheduled', id, name}}`,
resolved by the Worker from the session or OAuth token, never from a request body. Upload
credentials can't read (403).

| Operation       | MCP tool                      | Rule                                                                     |
| --------------- | ----------------------------- | ------------------------------------------------------------------------ |
| `catalog`       | `healthmd_data_catalog`       | Coverage over the records the viewer may read.                           |
| `records`       | `healthmd_data_records`       | Request ∩ covering shares; values inline up to 64 KiB, else `read_with`. |
| `record_read`   | `healthmd_data_record_read`   | Rechecks that record; base64url chunks with sha256.                      |
| `artifacts`     | `healthmd_data_artifacts`     | Contract bulk rule: one share allows the whole artifact on its own.      |
| `artifact_read` | `healthmd_data_artifact_read` | Rechecks the bulk rule; chunks from R2.                                  |

Built on top:

- `myselfmd_shared_with_me` and the other sharing tools ([sharing-api.md](sharing-api.md#mcp)).
- **Insight visibility**, for the agents/insights backend: `insightVisibleTo(env, viewer, insight)`
  (`worker/cloud/insights.js`, exported from `sharing.js`). The stored insight is
  `{insight_id, inputs:[{owner, record_ids}]}` (contract `parseInsight`).
  - It asks each cited owner's store `citedVisible(viewer, {owner, recordIds})`.
  - The insight is visible only if every cited record still exists and the viewer may read it
    now. One uncovered or deleted citation hides the whole finding.
  - Revoking, expiry and leaving a family apply at once. A child's assistant sees none.
  - The owner always sees findings from their own records.
  - The answer is one boolean, the same for "not shared" and "no such record", and isn't
    logged: no data leaves the store.
  - `citedSources(viewer, {owner, recordIds})` applies the same check and says what the records are
    (app, metric ids, first and last day, count) for showing one insight. Null when any is refused.
  - Call it before showing or returning any stored insight, on every view. Up to 512 cited
    records per owner (the contract's limit).

Rules, all checked by `scripts/verify-read-api.js`:

- A viewer no share covers gets **byte-for-byte the empty store's response**, receipt included:
  no "forbidden" that reveals the owner exists or shares with someone.
- Shares are read and judged on every page, so revoking, expiry and leaving the family take
  effect on the next page.
- Below the age of digital consent, a viewer's outside assistants (`client.kind === 'mcp'`) get
  nothing, not even the child's own data.
- Cursors are HMAC-signed (`CLOUD_READ_SECRET`, falling back to `IDENTITY_SECRET`) and bound to
  owner, viewer, the exact operation, the page limits and the view revision (index revision
  plus the covering shares' revisions). Any change makes the reader start over (400).
- `receipt.index_revision` is an HMAC of the view revision for that viewer, so it doesn't leak
  the owner's raw index revision or activity outside the viewer's view.
- After values or bytes load from R2, each item is judged again against the index and the
  shares as they are now, so a delete or revoke that commits mid-read is honored.
- Reads by anyone but the owner go to the owner's access log: categories, first and last owner
  date, counts, share ids, client name. Never values.

The owner index is the per-series index ([series-index.md](series-index.md)):

- **Scan order.** Records scan in `(owner_date, series_id, idx)` order, with undated runs last. A
  cursor holds the last sample returned. Any split or drop of a run bumps the store revision, so
  older cursors expire. The order is stable, which is all the contract asks.
- **Hints.** `scanSeries(hint, after, limit)` narrows by detail level and owner dates. The dates
  are the request's, intersected with the dates every covering share is limited to, so a narrow
  share over a long history reads only its own dates. `readAs` re-applies every rule.
- **Runs.** A run whose shared fields (metrics, source, detail, date, sensitivity) fail is
  skipped whole. Samples are expanded from the run's file (`expandRun`, one parse per file) only
  when a page returns them, or when a time selection, the request's or a share's, cuts the run.
  `maxScan` counts runs read plus samples expanded.
- **Catalog and artifact counts** come per run: its count, date and time bounds. Only a share
  with a time selection makes the catalog count samples one by one.
- **Single records.** `record_read` and citations use `locateRecord(id)`, found through
  `record_lookup`. Rechecks use `recordExists(id)`, and citations first ask `existingIds(ids)`
  in one query per 100 ids.

Measured with `scripts/measure-series-read.js`: 180 synthetic days of 1,000 samples, a share of
the last 7 days, local SQLite.

| Read                             | Before (`records`)                                           | After (series)             |
| -------------------------------- | ------------------------------------------------------------ | -------------------------- |
| Records, all dates (7,000 items) | 1,210 ms, 198,815 rows                                       | 235 ms, 7,215 rows         |
| Records, the window's dates      | 752 ms, 21,240 rows                                          | 211 ms, 7,187 rows         |
| Catalog                          | 144 ms, 50,375 rows, count 1,991 (wrong: stopped at maxScan) | 0 ms, 17 rows, count 7,000 |

## Timing (measure-first)

Every `readAs` returns `timing: {share_ms, index_ms, r2_ms}`; the Worker sends it as a
`Server-Timing` header on web routes and in structured logs (no ids, no values), so the design's
"Read API latency per request, split into share check, index lookup and R2 fetch" is measured
from the first build.

## Until ingest lands

Sharing develops against `worker/cloud/owner-index-stub.js`: an in-memory `OwnerIndex` loaded
from the contract vectors' synthetic stores. The isolation suite runs the real Read API over the
stub; when ingest's index lands, the same suite runs over it with synthetic uploads.

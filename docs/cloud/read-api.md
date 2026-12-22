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

## Sharing-owned state

In the owner's Durable Object (same SQLite, tables prefixed `sharing_`; sharing owns their
migrations and their rows in account export/deletion lists):

- `sharing_shares`: one row per owner × audience, the `healthmd.data_share` v1 JSON plus
  `revision`, `created_at`, `updated_at`. A second row for one audience is a schema violation
  (unique index) and `activeShares` also fails closed.
- `sharing_access_log`: `at`, viewer `account_id`, `principal`, client kind and name, operation,
  owner category list, record count, artifact count. **Never values, metric values, dates of
  individual records, or cursors.** Owner reads of their own data are not logged.

In D1 `DIRECTORY` (no health values):

- `families(family_id, organizer, created_at, plan_state)`.
- `family_members(family_id, account_id UNIQUE, role 'organizer'|'member', guardian, consent_age_reached, joined_at)`.
  One family per account is the unique index on `account_id`.
- `family_invites(token_hash, family_id, created_by, expires_at, used_at)`: one-time, 7 days.
- `guardian_consents(child, guardian, method, notice_version, at)`.
- `share_edges(owner, audience_type, audience_id, share_id, revision, expires_at)`: a
  **hint** for "Shared with me" listings only. The owner DO writes it after its own commit;
  authority stays in the owner DO, so a stale edge reads as empty.

`consent_age_reached` and `guardian` come from `family_members` (or `true`/`null` for an account
with no family row). The owner DO reads directory rows for exactly the owner and the viewer from
D1 itself; callers cannot pass a directory.

## Read API (sharing-owned, `worker/cloud/read-api.js`)

| Function                                      | Agent Data v1 / MCP tool      | Notes                                                                       |
| --------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------- |
| `sharedWithMe(viewer)`                        | `myselfmd_shared_with_me`     | Owners with at least one share that covers the viewer now; categories only. |
| `catalog(viewer, {owner})`                    | `healthmd_data_catalog`       | Coverage limited to what the viewer may read.                               |
| `records(viewer, {owner, query, page})`       | `healthmd_data_records`       | `agent_data_query` v1 `records`; response is `agent_query_response` v1.     |
| `recordRead(viewer, {owner, record_id, ...})` | `healthmd_data_record_read`   | Rechecks visibility of that record.                                         |
| `artifacts(viewer, {owner, page})`            | `healthmd_data_artifacts`     | Contract bulk rule: one share allows the whole artifact on its own.         |
| `artifactRead(viewer, {owner, artifact_id})`  | `healthmd_data_artifact_read` | Rechecks the bulk rule on every chunk.                                      |
| `insightVisible(viewer, insight)`             | (scheduled insights, web)     | Contract: every cited record readable now.                                  |

`owner` defaults to the viewer. Results for an owner with no covering share are identical to an
empty store (no "forbidden" that would reveal the owner exists or shares with someone else).

Cursors are opaque, HMAC-signed, and bound to owner, viewer, the canonical request, the page
limits and `OwnerIndex.revision()`. A cursor from another viewer, request or index revision is
rejected. Share checks run again on every page, so revoking stops the next page.

Below the age of digital consent, a viewer's outside assistants (`client.kind === 'mcp'`) get no
data, even their own (design: "no outside assistants on the child's account").

## Timing (measure-first)

Every `readAs` returns `timing: {share_ms, index_ms, r2_ms}`; the Worker sends it as a
`Server-Timing` header on web routes and in structured logs (no ids, no values), so the design's
"Read API latency per request, split into share check, index lookup and R2 fetch" is measured
from the first build.

## Until ingest lands

Sharing develops against `worker/cloud/owner-index-stub.js`: an in-memory `OwnerIndex` loaded
from the contract vectors' synthetic stores. The isolation suite runs the real Read API over the
stub; when ingest's index lands, the same suite runs over it with synthetic uploads.

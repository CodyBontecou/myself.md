# myself.md Cloud: Apps and storage API

Status: **in progress, owned by the ingest workstream** (branch `cloud`). The web page
`/dashboard/apps` (web workstream, [web-app.md](web-app.md)) and MCP read the same operations. Built
parts are marked **Built**; the rest is the agreed design for the next PRs.

## Callers and authorization

The Worker verifies the caller's OAuth access token (issuer, audience `<PUBLIC_URL>/mcp`, scope
`myselfmd`) before these routes, the same way as the rest of `/api/*`.

- **Person:** a token from the web client (`myselfmd-dashboard`). May read and change.
- **Agent:** any other OAuth client (MCP assistants). May read only. Changes return
  `403 {"error":"handoff_required","message":…,"manage_url":"<PUBLIC_URL>/dashboard/apps"}`: the
  agent links the owner to the web page (contract: an agent credential may only `read`).
- Upload credentials (`mup_…`) never reach these routes.

A person with no myself.md Cloud account (never connected an app) gets an empty overview with
`account: null`; nothing is created.

## `GET /api/cloud/apps` — Built

Health-free: names, dates, counts, bytes. Never values.

```json
{
  "account": { "region": "eu", "earliest_owner_date": "2024-01-03" },
  "plan": {
    "tier": "included",
    "source_app": "health_md",
    "active": true,
    "quota_bytes": null,
    "used_bytes": 1832211,
    "apps": [{ "app": "health_md", "active": true, "expires_at": null }],
    "beta_until": null,
    "access_ended": null
  },
  "apps": [
    {
      "app": "health_md",
      "used_bytes": 1832211,
      "artifacts": 412,
      "first_date": "2024-01-03",
      "last_date": "2026-12-21",
      "missing_days": 1,
      "missing_dates": [{ "start_date": "2026-11-02", "end_date": "2026-11-02" }],
      "connections": [
        {
          "connection_id": "c_…",
          "app": "health_md",
          "device_name": "iPhone 17 Pro",
          "platform": "apple",
          "profile_name": "Daily to myself.md",
          "schedule": "Every day at 07:00",
          "connected_at": "2026-12-01T08:00:00.000Z",
          "disconnected_at": null,
          "last_upload_at": "2026-12-22T07:00:12.000Z",
          "last_failure": { "reason": "storage_full", "at": "2026-12-20T07:00:09.000Z" },
          "days": 410,
          "first_date": "2024-01-03",
          "last_date": "2026-12-21"
        }
      ]
    }
  ],
  "pending_connections": [],
  "manage_url": "https://myself.md/dashboard/apps"
}
```

- `plan.apps` lists each app's verified purchase: `expires_at` null for lifetime and paid
  downloads. `source_app` is the purchase that lasts longest. `quota_bytes` is the included
  quota while any app purchase is active, else 0. It is `null` while the included amount is
  unannounced (`includedQuotaAnnounced` in `core/cloud-apps.js`); the page then shows the
  amount used with no bar. Uploads are still limited by the placeholder `includedQuotaBytes`.
- `plan.beta_until` is the family beta's last day (`CLOUD_BETA_UNTIL`, UTC) while the account is
  on the beta list and has no active store purchase (a listed person who bought an app reads as
  included with that purchase) ([app-api.md](app-api.md), `worker/cloud/beta.js`), else null. A listed account
  has the included plan (`active` true, its quota) before its first app connects; the connect
  records the beta purchase. The page says "Included in the family beta until 31 January 2027".
- `plan.access_ended` is null while the account has access. Once paid access has ended it is
  `{"ended_at", "delete_at", "deleted_at"}` ([When access ends](#when-access-ends--built)): the page says
  "Read-only: your data will be deleted on 31 May 2027" with the download, and after the
  deletion started `deleted_at` is set.
- An artifact's bytes count once, under the app that first stored them. Per-app `used_bytes` add
  up to `plan.used_bytes`.
- `last_failure.reason` is a transport reason from [app-api.md](app-api.md#order-of-checks)
  (`signed_out`, `disconnected`, `wrong_app`, `storage_full`, `plan_inactive`,
  `app_plan_inactive`); it clears on the next accepted upload.
- `days`, `first_date`, `last_date` per connection count authoritative partitions.
- `missing_days` and `missing_dates` per app: days with nothing stored between the app's first and
  last stored day, over all its connections. A day with only a partial file is stored, as in
  `days`. Ranges are newest first, 50 at most; `missing_days` counts every day. A day may never
  have been sent or may have been deleted: the store can't tell which.
- `pending_connections`: connected apps that haven't stored anything yet.

MCP: **`get_cloud_apps`** (read-only, Built) returns the same body as `structuredContent`.

## `POST /api/cloud/connections/:id/disconnect` — Built

Person only. Revokes the connection's upload credentials at once (the app's next upload fails
with `unauthorized`); the connection stays listed with `disconnected_at`. **Stored data stays**
(design decision: removing a destination keeps cloud data). Returns the new overview. Unknown id: 404. The app's own "Disconnect" (`DELETE /v1/connection`) has the same effect.

## `POST /api/cloud/delete` — Built

Person only (agents get `handoff_required`). Body `{"selection": <selection>, "confirm": "delete"}`:

- `{"type":"all"}` · `{"type":"dates","start_date","end_date"}` ·
  `{"type":"metrics","metric_ids":[…]}`: the contract's `DeleteSelection`, parsed by
  `core/data-share.js parseDeleteSelection`; a record is removed per `deleteRemoves`.
- `{"type":"app","app":"health_md"|"whereday"|"screentime_md"}`, optionally with
  `start_date`/`end_date` (both or neither).

With an app selection, `"disconnect": true` makes it "disconnect and delete": every connected
device of that app is disconnected first (as `POST /api/cloud/connections/:id/disconnect`; its
next upload is refused with `disconnected`), then its data is deleted, so nothing it sends
meanwhile is kept. The response adds `disconnected_connections` (how many were still connected).
`disconnect` with any other selection is `400 invalid_request`.

It covers every stored revision, not only the readable one (history is deleted too).

**As a job** (worker/cloud/delete-jobs.js). A delete is accepted first, in one Durable Object
transaction: the job is written (`delete_jobs`, plus its `jobs` row), `revision()` changes,
for `all` the person's insights and clinic connection reports go
([clinic-connections.md](clinic-connections.md)), and late phone use of an affected evening is cleared. From
then on **every reader leaves out what it selects**: Read API runs, records by id, the catalog
and coverage, raw files (refused as not stored while any part of them is selected), exports
(the file is left out, counted in the job's `withheld`, and the manifest says so), the overview's
counts and dates, late phone use, and everything a viewer reads through a share. What a job
selects is its selection among files **first sent at or before its acceptance**
(`blobs.first_seq`, which pruning never raises and a redaction copies): the same bytes sent again
stay hidden and are deleted with it; a file first sent after acceptance is new data and is kept.

The job's steps then remove the data, a bounded part per step (whole files up to ~100,000
samples, or up to 8 redactions), each step committing its part and the job's totals together.
The request runs steps for about 5 s; the store's alarm runs the rest (10 s per alarm). A failed
step leaves the job `retrying` (the data stays hidden) and is tried again after 30 s, doubling up
to an hour, without end, and holds up no other job; posting the same selection again ("try again
now") runs it at once. Before each step the job is marked started, due again later, with the
alarm set for then: a store reset mid-step (CPU or memory limit) counts as a failed attempt
(`durable_object_reset`), and that job's steps are halved after each. Each step does what one delete did before:

1. An artifact all of whose records go (and stored bytes with no records, for all/app/dates
   selections on their day) is deleted: revisions, blob, records.
2. An artifact only some of whose records go is **redacted**: each removed record's value is
   replaced with `null` at its locator (JSON pointer, or the NDJSON line's `record`), so every
   other record keeps its locator and its **record id** (a record id is minted when its bytes are
   first indexed; a redaction keeps it). The redacted artifact gets a new id,
   `sha256("myselfmd.redacted.v1\n" + old artifact id + "\n" + sha256(new bytes))`, so two
   revisions that become identical once redacted stay separate. A kept record whose value would
   change (its locator is inside a removed one) is removed too and counted. Its revisions point
   at the new artifact, and partitions are promoted again.
3. `revision()` changes, so cursors minted before are refused; then shares are re-materialized
   (`sharingCatalogChanged`).
4. Each deleted or redacted original's SHA-256 is kept (`deleted_blobs`, a hash, no values). The
   same bytes uploaded again are accepted but not stored, and `POST /v1/ingest/known` answers
   `true` for them, so re-sent history stays deleted. Different bytes for the day are stored.
5. Old R2 objects are queued and removed by the store's alarm (a key a stored blob still uses is
   never removed).

A delete is point-in-time: an upload committed after its acceptance is stored normally.

**Queue.** Jobs run one at a time, oldest due first. The same selection while its job is
unfinished returns that job, which now also takes what arrived since it was first accepted
(its acceptance point moves up and is hidden again). With three unfinished, another is
`429 {"error":"delete_queue_full"}`, except `all` (which takes over every unfinished one: they
show `running` with `reason: "replaced_by_all"` and complete when it does) and "disconnect and
delete" (the devices are cut off whatever the queue). A finished job's selection is not kept
(the `jobs` row keeps its counts). Account deletion ends every job: no step starts once it
begins, and the store is wiped after any step in flight.

Response: **200** once completed (below); **202** while the job is `queued`, `running` or
`retrying`, with `job_id`, `status`, `accepted_at`, `notes` and `disconnected_connections` (for a
disconnect), and while retrying `reason` (a fixed code), `attempts` and `next_try_at`. The data
is already hidden. `GET /api/cloud/jobs/:id` (person or agent) follows it; `GET /api/cloud/apps`
lists unfinished ones in `delete_jobs` (`job_id`, `status`, `selection_type`, `accepted_at`; no
metric names or dates). Say "deleted" only once the status is `completed`. A copy in an export
made before the delete stays in that export until it expires. Completed:

```json
{
  "job_id": "job_…",
  "status": "completed",
  "removed_records": 31,
  "deleted_artifacts": 2,
  "redacted_artifacts": 3,
  "notes": ["may_resend", "undated_kept"]
}
```

`notes`: `may_resend` while a connection that could send it again is still connected (for an app
selection, one of that app's; otherwise any) ("Your apps may send this again…");
`undated_kept` for date ranges (records without a date aren't removed by a date range). The web
dialog shows both (web-app.md). MCP: no delete tool (handoff to `manage_url`).

## When access ends — Built

Owner ruling of 26 December 2026, published in the Health.md privacy policy and terms. When a
person's paid access ends (every purchase lapsed, was refunded or revoked, or the family beta
ended for them: off the list, out of a listed organizer's family, or past `CLOUD_BETA_UNTIL`),
their stored data is **read-only and downloadable for 90 days**, they get **an email at the start
and a reminder 7 days before**, and then **their uploads are deleted**. Getting access back first
(a renewal, a restored purchase, being put back on the beta) restores normal use and cancels the
deletion. `worker/cloud/access-ended.js`; checked by `npm run verify:access-ended` and the
isolation area "access ended" (local).

- **Who has access:** the same rule as an upload's plan (an unexpired, unrevoked purchase, a beta
  plan only while the account is listed), plus a listed account while the beta runs. Only an
  account with a recorded purchase or beta plan can end: accounts that sharing alone created never
  had access.
- **Read-only:** uploads are refused with `403 quota_exceeded`/`plan_inactive` (app-api.md),
  Ask and weekly insights with `no_plan`, and a new connect needs a valid purchase. Reads, shares,
  the overview, exports and deletes go on as before.
- **State:** `cloud_access_ended` in DIRECTORY, one row per account: `ended_at` (the last purchase's
  expiry, or when it was seen), `delete_at`, each email's outcome and time, and the deletion's
  start and job. Ids and times only. It is in the person's download (`account/purchases.json`,
  `access_ended`) and goes with account deletion.
- **The daily run** (the Worker's cron, `sweepAccessEnded`), only when `CLOUD_ACCESS_ENDED` is
  `on` (owner, 2026-12-26: **off at launch**; it may be turned on once the store re-check below
  is in, which it now is, and its credentials are confirmed in production). In order: 0. Re-check: purchases that still count are asked again at Apple or Google at most weekly each
  (up to 200 per run, least recently asked first), so a refund, including of a lifetime purchase,
  is recorded (`revoked`) and ends access.
  1. Cancel: a row whose account has access again goes. A connect or `PUT /v1/connection/purchase`
     also removes it at once.
  2. Record: an account whose stored purchases say access ended is **confirmed with the stores
     first** (below). A renewal the app never reported is recorded instead, and nothing starts. If
     any store can't be asked, the account waits: no 90 days, no email, no deletion. Once
     confirmed it gets `delete_at` = now + 90 days, counted from the confirmation.
  3. Notice: the first email ("now read-only", with the deletion date and the link to download).
  4. Reminder: from 7 days before `delete_at`, never on the notice's run. A late reminder moves
     `delete_at` to 7 days after it.
  5. Delete: once `delete_at` has passed and both emails are done, the stores are asked once more
     (a renewal during the 90 days cancels; an unavailable store makes it wait), the row is claimed in one
     statement that also checks access again, and the store runs the owner's own delete everything
     (`{"type":"all"}`, above): hidden at once, removed in steps. A failed start gives the claim
     back for the next run. Each deletion starts once; a repeat returns the same job.
- **Asking the stores again** (`worker/cloud/purchase-recheck.js`; `npm run verify:access-ended`
  against fake stores). Same credentials as connect (`APPLE_IAP_*`, the Google service account).
  - Apple: a subscription's latest status (`getAllSubscriptionStatuses` on the original
    transaction; Family Sharing uses the organizer's original). Active (1) and billing grace (4)
    count, with the grace period's end; expired (2), billing retry (3) and revoked (5) end it, 5 as
    a refund. A lifetime purchase: `getTransactionInfo`, whose `revocationDate` is a refund. A paid
    download (`app:` reference) never ends and isn't asked.
  - Google: the Play Developer API with the purchase token, which connect and `PUT
/v1/connection/purchase` now keep, sealed with `CLOUD_MASTER_KEY` and bound to the purchase
    (`cloud_purchase_checks.token`). Subscriptions: active, in grace or cancelled-but-paid count until
    their expiry; any other state ends it; `410` (a long-ended subscription's token) ends it. One-time
    products: `purchaseState` 1 is a refund. Purchases recorded before tokens were kept have none, so
    they **wait until the app refreshes its purchase**.
  - Unavailable (no key, an outage, any other HTTP error, no token, a pending purchase): wait.
  - The family beta and test purchases (local and staging only) are their own record; test
    purchases are refused as proof on myself.md.
  - Each answer is kept in `cloud_purchase_checks` (when, and `ok`, `revoked` or why it was
    unavailable) and shown in the download's `account/purchases.json`.
- **What is deleted:** every upload and revision and everything derived from them (records,
  insights, R2 objects). The account, sharing, family and purchase records stay until the account
  itself is deleted, as the privacy policy says. A later upload (after access came back) is new.
- **Emails** go through the `EMAIL` binding from the repository's one sender (`server/email.js`,
  support@myself.md). Outcomes: `sent`; `nothing_stored` (no email when the account stores
  nothing); `no_address` (no sign-in email, or a child with no guardian); `failed:<code>` for an
  address that can't take mail. A missing binding or a retryable failure leaves the email due and
  **holds the deletion back** until it goes. Per-host branding (Health.md on cloud.healthmd.app,
  support@healthmd.app) plugs into `emailBrand` in access-ended.js and the sender in
  server/email.js.
- **Children:** a child's access is decided like anyone's. It already follows the guardian where
  the guardian provides it: an Apple Family Sharing purchase is the child's own purchase row, and
  the family beta covers a listed organizer's family. A child's data is never kept or deleted
  because of the guardian's own access ending. For a child below the age of digital consent
  (`minor_ages`), both emails go to their guardian only, never to the child's address
  ([child-data-law.md](child-data-law.md): the guardian manages the child's data); past that age
  they go to the person. The deletion is the same as the guardian's own delete of the child's data.
- **Logs:** counts only (`{"access_ended": {cancelled, ended, notices, reminders, deleted, waiting}}`),
  no ids or addresses.

## A child's assistant

Below the age of digital consent, an outside assistant acting for a child gets nothing here, as
in the Read API (read-api.md): `GET /api/cloud/apps`, `POST /api/cloud/export` and
`GET /api/cloud/jobs/:id` answer `403 {"error":"child_assistant"}`, and the MCP tools
`get_cloud_apps`, `export_cloud_data` and `get_cloud_job` answer with an error. The recorded age
decides (`minor_ages`), so a child who left or was removed from their family still counts. The
child on the web still sees and exports their own data.

## `POST /api/cloud/export` — Built

What the download includes from each table, and what stays out and why: data-inventory.md.
`account/` is built for everything Cloud holds (below). The `legacy/` folder and the
pre-Cloud account files (devices, history, experiments, legacy purchases) come next.

Person **and agent** (the owner's own data). Starts an export, or returns the one already running,
with `202` and the job. The store's alarm writes it in steps (about 15 s or 48 MB per step):

- One zip per part, each under 2 GB and 65,000 files (so plain zip, no ZIP64). Every stored
  artifact is included as uploaded, every revision, at `<app>/<artifact_kind>/<owner_date>/<artifact id>.<json|ndjson>`.
  An artifact changed by a delete keeps its id; its deleted values are `null`.
- `insights/<Monday>.json` (`schema: "myselfmd.cloud_insights"`), one per week that has any: the
  findings written from this account's own data, with text, basis and cited record ids. A finding
  that cites anyone else's records is left out, because bulk download is a separate permission in
  sharing. So is one whose cited records are gone.
- `account/*.json`: the person's account records, one file per area, with no token, token hash,
  password hash or another person's account id:
  - `account.json`: account id, region, created.
  - `sign-in.json`: name, email, picture, linked sign-in providers, and sign-ins (started,
    expires, IP address, browser), read from the EU sign-in database. Only when hosted sign-in is
    on.
  - `authorized-apps.json`: apps and assistants the person allowed, their scopes and how many of
    their sign-ins are active.
  - `purchases.json`: the purchases that give Cloud access.
  - `analytics.json`: the analytics choice, linked anonymous ids and their events (when analytics
    is configured).
  - `sharing.json`, `family.json`: as the person's sharing and family pages show them
    (sharing's `sharingExport`).
  - `assistants.json`: the in-web assistant permission, questions per month, weekly findings runs.
  - `jobs.json`: earlier deletes and exports, and how many deleted uploads are kept deleted.
  - `clinics.json`: the clinic daily connections the person's phones reported, as
    `GET /api/cloud/clinics` shows them ([clinic-connections.md](clinic-connections.md)).
  - Before Cloud (the phone app's account, `MyselfAccount personalExport`): `devices.json`
    (phones, watches, export profiles and schedules), `history.json` (the last 90 days of
    activity and phone request receipts), `experiments.json`, `purchases-before-cloud.json`,
    `authorized-apps-before-cloud.json`, and `legacy-exports.json`, which lists the hosted
    exports. Those files are copied byte for byte under
    `legacy/exports/<device>/<profile>/<day>.<format>`, after the stored artifacts and in steps
    like them. No hashes, receipts, claim tickets or owner keys.

    Tests seed this account through `POST /v1/test/legacy-account`, which exists only in local
    runs (`ALLOW_HTTP_DEV=1`, `CLOUD_TEST_ROUTES=1`, and the migration secret).

  The Worker collects these when the export starts (`account-export.js`); the store keeps them
  with the running export and writes them in its last step. They are a snapshot of that moment.

  **Only in the person's own export.** `account/` is added only when the person starts the
  export on the web (the dashboard client). That job is marked `person_only`, and an assistant
  never sees it: `GET /api/cloud/jobs/:id` and MCP `get_cloud_job` answer 404 / not found, and it
  is never returned as "the running export". An assistant's export (HTTPS or MCP
  `export_cloud_data`) has the uploads, insights and manifest only. The person's export and an
  assistant's run side by side (one of each at a time), so an assistant can't keep the person
  from getting theirs. Exports finished before this rule existed are expired by a store migration. Assistants get account details only through their own scoped tools (isolation
  finding 10).

- `manifest.json` (`schema: "myselfmd.cloud_export"`): connections (device, automation, schedule,
  dates; no credentials), every revision with its file, completeness and whether it is readable,
  the insight files with their counts (`insights: [{file, count}]`), the account files
  (`account: [file]`), and coverage.
- Kept in the account's own region bucket under `acct/<account>/exports/<job>/`, so EU stays in
  the EU and account deletion removes it. Expires after 7 days (`status: "expired"`).

`GET /api/cloud/jobs/:id` for a completed export adds `parts: [{part, bytes, files, url}]` and
`links_expire_at`: each `url` is a signed link, valid 15 minutes, that downloads without signing in
(`GET /api/cloud/exports/<region>/<account>/<job>/part-N.zip?expires=…&sig=…`). Read the job again
for fresh links. A tampered or expired link gives `403`, and an expired export gives `410`.

```json
{
  "job_id": "job_…",
  "kind": "export",
  "status": "completed",
  "files": 412,
  "bytes": 18734211,
  "expires_at": "2026-12-29T18:30:00.000Z",
  "links_expire_at": "2026-12-22T18:45:00.000Z",
  "parts": [
    { "part": 1, "bytes": 2411520, "files": 413, "url": "https://myself.md/api/cloud/exports/us/…" }
  ]
}
```

`files` and `bytes` count stored artifacts and their uncompressed size. Each part's `files`
includes its insight files and `manifest.json`. MCP: `export_cloud_data` starts it, and `get_cloud_job` polls it and
returns the links.

## `POST /api/cloud/account/delete` — Built

Person only (the dashboard client), with `{"confirm":"delete my account"}`. It deletes the whole
myself.md account through the same deletion as `DELETE /api/account`, and returns `202` with
that deletion status (`state`, `statusUrl`, `error`). Agents get `403 handoff_required` with
`manage_url`, and MCP uses the existing `get_account_deletion` handoff. A wrong `confirm` gives `400`.

The Cloud part of that deletion (`deleteCloudAccount`, `worker/cloud/accounts.js`):

1. The person's store deletes its SQLite storage at once, including the wrapped data key. From
   that moment every stored object is unreadable. An export still uploading is aborted.
2. The directory rows go: account, upload credentials (the apps' next upload gets `signed_out`),
   profile name and purchase bindings (so the app purchases can be bound to a new account).
3. The store's alarm removes every R2 object under `acct/<account>/` (artifacts and exports)
   in the account's region, then empties itself.

Repeating it is safe. Signing in again starts a new, empty account with a new id. Sharing rows
(shares, family membership, consents) are removed by sharing's own step, in coordination with
the sharing session.

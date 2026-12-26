# myself.md Cloud: app API (connect and upload)

Status: draft v1 for the `cloud` branch (2026-12-22). Owner: the ingest workstream. The three apps
(Health.md, Whereday, screentime.md; iOS, Android and the screentime.md desktop app) build against
this document. Changes to it go through a PR into `cloud` and are announced in that PR.

Source of truth for the rules: the design doc (myself.md Cloud: design) and the contract proposal
`health-md/packages/contracts/proposals/cloud-sharing-v1` (`classify_upload`, transport errors,
upload credential rules). Agent Data v1 (`health-md/packages/contracts/agent-data/v1`) defines the
Health.md wire format and receipts, which stay unchanged. Where this text and the contract disagree,
the contract wins and this document is a bug.

In each app, myself.md is one more export destination ("Connect to myself.md"). The app's existing
automations decide what is sent and when; this API only connects, uploads and reports status.

Base URL: `https://myself.md`. There is one base URL worldwide. EU accounts are stored in the EU
from launch; apps don't see or choose a region.

## Overview

1. **Sign in** with OAuth 2.0 authorization code + PKCE (S256) in the system browser sheet. The
   access token can only create a connection.
2. **Connect**: `POST /v1/connections` with the access token, the app's purchase proof and the
   device and automation ids. The response carries an **upload credential**. Store it in the
   Keychain / Android Keystore and drop the OAuth tokens.
3. **Upload**: `POST /v1/ingest`, one artifact per request, `Authorization: Bearer <upload credential>`.
4. **Status / disconnect**: `GET /v1/connection` and `DELETE /v1/connection` with the upload
   credential.

| Route                                           | Auth                                    | Purpose                                                                          |
| ----------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------- |
| `GET {issuer}/.well-known/openid-configuration` | none                                    | OAuth endpoints                                                                  |
| `POST /v1/connections`                          | OAuth access token (`myselfmd.connect`) | Create or replace a connection, returns the upload credential                    |
| `GET /v1/connection`                            | Upload credential                       | Account, plan, storage and this connection's state                               |
| `PUT /v1/connection/purchase`                   | Upload credential                       | Refresh the app's purchase proof (renewal, restore)                              |
| `PUT /v1/connection/clinics`                    | Upload credential (Health.md)           | Report clinic daily connections ([clinic-connections.md](clinic-connections.md)) |
| `DELETE /v1/connection`                         | Upload credential                       | Disconnect this device and automation; keeps stored data                         |
| `POST /v1/ingest`                               | Upload credential                       | Upload one artifact                                                              |
| `POST /v1/ingest/known`                         | Upload credential                       | Which of these artifacts are already stored (skip re-sending)                    |

All JSON responses carry `Cache-Control: no-store`. Every response from `/v1/*` carries a
`Server-Timing` header (for example `auth;dur=3, store;dur=12, r2;dur=40`) so apps can log where
time goes; it contains no data.

## 1. Sign in

|                     |                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------- |
| Issuer              | `https://myself.md/auth/realms/myselfmd` (read endpoints from its discovery document)         |
| Grant               | Authorization code with PKCE, `code_challenge_method=S256`; public client, no secret          |
| Scope               | `myselfmd.connect` (exactly; no `openid`/`offline_access` needed, no refresh token is issued) |
| Resource (RFC 8707) | `https://myself.md/v1`                                                                        |
| Providers           | Apple, Google, GitHub, as on the web. Password sign-up stays off                              |

OAuth clients and redirect URIs (registered on the server; anything else is rejected). They are
defined in `server/cloud-app-clients.js`; `worker/migrations/cloud-app-clients.sql` registers them
in the identity database (operator step, idempotent, before the apps ship). If an app leaves out
`resource`, the server uses `https://myself.md/v1`. An app may pass `kc_idp_hint=apple|google|github`
to go straight to that provider, as the web does. Asking for any other scope (`myselfmd`,
`offline_access`) is refused with `invalid_scope`, and the MCP resource with `invalid_target`.
`npm run verify:cloud-app-clients` checks this against the real sign-in server:

| App                         | `client_id`          | Redirect URI                                               |
| --------------------------- | -------------------- | ---------------------------------------------------------- |
| Health.md iOS + Android     | `healthmd-phone`     | `healthmd://myself-md/oauth`                               |
| Whereday iOS + Android      | `whereday-phone`     | `whereday://myself-md/oauth`                               |
| screentime.md iOS + Android | `screentime-phone`   | `screentimemd://myself-md/oauth`                           |
| screentime.md desktop       | `screentime-desktop` | `http://127.0.0.1/oauth` with any port (RFC 8252 loopback) |

iOS uses `ASWebAuthenticationSession` (ephemeral session off, so an existing myself.md browser
sign-in is reused). Android uses Custom Tabs. The desktop app opens the system browser and listens
on a loopback port. Each app sends `state` and checks it on return.

A new person who signs in here gets a myself.md account (the same account as on the web). The
sign-in page says which app is connecting.

The access token lives 5 minutes and is only accepted by `POST /v1/connections`. It can't read data,
call MCP tools or reach any `/api/*` route. Apps must not store it.

## 2. Connect

`POST /v1/connections`, `Authorization: Bearer <access token>`, `Content-Type: application/json`:

```json
{
  "app": "whereday",
  "device": {
    "id": "6f1c1c0e-3f5b-4b8e-9a51-1f0f2d7f0a11",
    "name": "iPhone 17 Pro",
    "platform": "apple"
  },
  "profile": {
    "id": "a6b1d1f4-8c34-4d5f-9a2a-6e0d8c3b9f20",
    "name": "Daily to myself.md",
    "schedule": "Every day at 07:00 · changed days only"
  },
  "purchase": { "store": "app_store", "signed_transaction": "<StoreKit 2 JWS>" }
}
```

| Field                              | Rule                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `app`                              | `health_md`, `whereday` or `screentime_md`. Must match the OAuth client's app                        |
| `device.id`                        | Stable random id the app generates once per install (UUID). Not a hardware id                        |
| `device.name`                      | What the person sees on myself.md, 1–64 chars                                                        |
| `device.platform`                  | `apple`, `android` or `macos`                                                                        |
| `profile.id`                       | The app's id for the automation (export profile) that sends to myself.md, 1–64 chars `[A-Za-z0-9_-]` |
| `profile.name`, `profile.schedule` | Labels shown on myself.md Apps and storage, ≤ 80 and ≤ 120 chars. Update them by connecting again    |
| `purchase`                         | Proof of this app's own paid plan (see below). Required                                              |

Purchase proof, one of:

- `{"store":"app_store","signed_transaction":"<JWS>"}`: a StoreKit 2 `Transaction.jwsRepresentation`
  for the app's Pro subscription or lifetime unlock.
- `{"store":"google_play","product_id":"…","purchase_token":"…"}`.
- `{"store":"app_store","app_transaction":"<AppTransaction JWS>"}`: a paid download from before
  the app went freemium (Health.md only; Whereday and screentime.md were never paid downloads), as the existing myself.md claim flow already accepts.
  Send it only when there is no current in-app purchase transaction.
- `{"store":"app_store","transaction_id":"<originalTransactionId>"}`: for clients without a JWS
  (screentime.md on macOS). The server looks it up with the App Store Server API.

The server verifies the proof with Apple or Google, checks that it's a paid
plan of **this** app (the product list per app is in `core/cloud-apps.js`; each app's PR confirms
its product ids there), and records it on the account. A purchase (App Store transaction or Play order) is bound to the first myself.md account that
proves it; another account presenting it gets `402 purchase_required`. Purchases shared through
Apple Family Sharing (`inAppOwnershipType: FAMILY_SHARED`) count for each covered member: each
member's own family-shared transaction binds to that member's account. A verified purchase of any of the three
apps also gives the account its included myself.md tier. Sending from an app still needs that
app's own paid plan, so a Whereday upload needs a Whereday purchase even if the person has
myself.md through Health.md.

Response `201`:

```json
{
  "connection_id": "c_8Qm1…",
  "upload_credential": "mup_3pN0…43 chars",
  "idle_expiry_days": 30,
  "account": { "display_name": "Sam Rivera", "email": "s•••@example.com" },
  "status": { "…": "same body as GET /v1/connection" }
}
```

- The credential is `mup_` + 43 base64url characters. The server keeps only its SHA-256 hash.
- It is bound to one account, one app, one device and one profile. Connecting again with the same
  `(app, device.id, profile.id)` replaces the credential; the previous one stops working at once.
- Store it in the Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, so background
  automations can upload) or the Android Keystore. Never in backups, logs or analytics.
- It expires after 30 days without use (any `/v1/*` call counts as use). Then every call returns
  `unauthorized` and the person signs in again.

Errors: `400 invalid_request`, `401` (access token missing/expired), `402 purchase_required` (proof
missing, invalid, not this app's paid plan, refunded or expired; a free trial counts as an active subscription), `409 app_mismatch` (`app`
doesn't match the OAuth client). Bodies are `{"error":"<code>","message":"<English text>"}`.

**Family beta.** TestFlight and developer builds can only make Apple sandbox or local test
purchases, which production refuses. While the beta runs, an account on the allowlist connects (and
refreshes) without a valid purchase: the proof is checked first, and only when it fails does the
list stand in. The account gets a `beta` plan for that app, ending with the beta
(`app_purchase.expires_at`). Apps send the purchase proof as usual and change nothing.

- `beta_accounts` (DIRECTORY): the accounts the owner put on the list with
  `node scripts/beta-allow.js add <account id>` (`remove`, `list`). A row works at once, with no
  deploy. An account id is in the person's download (`account/account.json`).
- Everyone in a family organized by a listed account is on the list too, so family members add
  themselves by joining the family on the web; leaving it takes them off. No email or other detail
  is collected. A member needs a myself.md Cloud account (joining creates it) before connecting.
- `CLOUD_BETA_UNTIL` (variable, `2027-01-31`): the beta's last day, UTC. Without it, or after that
  day, nobody is on the list, and a beta plan lapses like an expired subscription: the data is
  read-only for 90 days and then deleted ([storage-api.md](storage-api.md#when-access-ends--built)).
- `worker/cloud/beta.js`; checked by `npm run verify:beta` (the list's SQL on the real schema) and
  `npm run verify:cloud-app-api` (connect in local workerd).

## 3. Upload: `POST /v1/ingest`

One artifact per request, framed exactly as Agent Data v1's HTTPS transport: one `\n`-terminated
JSON manifest line, then exactly `byte_count` artifact bytes.

```
POST /v1/ingest
Authorization: Bearer mup_…
Content-Type: application/x-healthmd-agent-data-ingest
Content-Length: <manifest line + bytes>
```

### Manifests

**Health.md** sends `healthmd.agent_data_ingest` v1, unchanged: same fields, kinds
(`health_data_daily`, `external_provider_daily`, `raw_snapshot`, `raw_changes`), platforms, strict
grammar and 64 MiB limit. No identity fields are added; the owner comes from the credential.

**Whereday and screentime.md** send `myselfmd.app_data_ingest` v1
([schema](app-data-ingest.schema.json)). It has exactly the v1 fields and rules (strict grammar,
unknown fields are `manifest_incomplete`, completeness, 64 MiB). Only `schema`, `artifact_kind`
and `platform` take different values:

| App           | `artifact_kind`         | `artifact_schema` / version    | `physical_format` | `platform`                  | `owner_date`                 |
| ------------- | ----------------------- | ------------------------------ | ----------------- | --------------------------- | ---------------------------- |
| Whereday      | `whereday_visits_daily` | `whereday.visits` / 1          | `json`            | `apple`, `android`          | Local day the visit started  |
| Whereday      | `whereday_points_daily` | `whereday.points` / 1          | `json`            | `apple`, `android`          | Local day of the point       |
| screentime.md | `screentime_device_day` | `screentime.md.device-day` / 1 | `json`            | `apple`, `android`, `macos` | The device-day file's `date` |

(A new manifest schema is needed because the v1 schema's `artifact_kind` and `platform` enums are
frozen. Health.md stays byte-for-byte on v1.)

The artifact bytes are the app's own records file for that day:

- `whereday.visits` v1: the existing Whereday visits JSON plus what the cloud needs and the export
  lacks today: `schema: "whereday.visits"`, `schema_version: 1`, `date`, `timezone` (IANA), a
  stable `id` per visit, and `places`: the saved places the visits refer to (`id`, `name`, `kind`,
  `latitude`, `longitude`, `radius_meters`), referenced from each visit as `place_id`. Outings are
  not sent in v1. The Whereday workstream writes the exact field list in its repo and links it
  from its PR; the server validates only the envelope fields named here.
- `whereday.points` v1: the existing points JSON plus `schema`, `schema_version`, `date` and
  `timezone`.
- `screentime.md.device-day` v1: the existing `screentime.md.device-day.v1` file unchanged
  (`format`, `device`, `date`, `timezone`, `partial`, `records`).

Location data (visits, points) is the `location` sensitivity class in the sharing contract: it is
never shared unless the owner turns location on for that share.

A credential uploads only its own app's kinds. A Health.md credential sending
`whereday_visits_daily` gets `unauthorized`.

### Completeness and today's data

- Past days: `{"type":"complete"}`.
- Today (intraday runs, "Refresh today"): `{"type":"partial","finalized":true,"covered_owner_dates":["<owner_date>"]}`.
  The complete upload of that day replaces it later.
- `raw_snapshot` and `raw_changes` must be complete (v1 rule).

### Order of checks

1. Transport (no receipt): wrong method `405`, wrong content type `415`, body over 64 MiB + 64 KiB
   `413`, rate limit `429` with `Retry-After`. The connection closing early produces nothing; retry.
2. Credential and quota (`classify_upload` in the contract; no receipt):
   - `401 unauthorized`: no credential, unknown, revoked or replaced credential, device
     disconnected on myself.md, another app's artifact kind, or more than 30 days since last use.
     Don't retry automatically; show the run as failed with "Sign in again".
   - `403 quota_exceeded`: storing this artifact would exceed the account's storage (exactly
     filling it is allowed), or the account has no active myself.md plan. Don't retry
     automatically; show the run as failed with "Manage storage".
3. Receipt classification, Agent Data v1 rules: `truncated`, `transient`, `checksum_invalid`,
   `manifest_incomplete`, or accepted. Receipts are HTTP `200` with the unchanged
   `healthmd.agent_ingest_response` v1 body, for every app.

To decide which app an artifact belongs to before the manifest is fully validated, the server
reads `artifact_kind` from the manifest line. If the line isn't JSON or has no known kind, the
request is classified with the credential's own app and then gets the receipt `manifest_incomplete`.

Transport error body (health-free, no account identity, not a receipt):

```json
{
  "schema": "myselfmd.transport_error",
  "schema_version": 1,
  "error": "quota_exceeded",
  "reason": "storage_full",
  "fix_url": "https://myself.md/dashboard/apps"
}
```

`reason` refines the message the app shows; apps key off `error` (or just the status code):

`POST /v1/connections` answers the same `consent_required` body (403) for such a child, before
any purchase is bound or connection made. Nothing the child's app sends is stored until consent is
verified; the rule is sharing's `guardianConsentState` (not legal advice; a lawyer must confirm).

| `error`                  | `reason`                                                                                                                   | Run history text (suggested)                                 | Fix action                                                       |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------- |
| `unauthorized`           | `signed_out` (unknown, expired or replaced credential)                                                                     | "Not sent: signed out of myself.md"                          | Sign in again                                                    |
| `unauthorized`           | `disconnected` (removed on myself.md)                                                                                      | "Not sent: this device was disconnected on myself.md"        | Sign in again                                                    |
| `unauthorized`           | `wrong_app`                                                                                                                | "Not sent: myself.md rejected this data type"                | Update the app                                                   |
| `quota_exceeded`         | `storage_full`                                                                                                             | "Not sent: myself.md storage is full"                        | Manage storage (`fix_url`)                                       |
| `quota_exceeded`         | `plan_inactive` (no active plan; the data is read-only and deleted 90 days later: `access_ended` in §4)                    | "Not sent: your myself.md plan has ended"                    | Manage storage (`fix_url`)                                       |
| `quota_exceeded`         | `app_plan_inactive` (this app's own paid plan ended)                                                                       | "Not sent: this app's paid plan has ended"                   | Restore purchase, then `PUT /v1/connection/purchase`             |
| `consent_required` (403) | `guardian_consent_required` (a child whose guardian hasn't given verified consent; [child-data-law.md](child-data-law.md)) | "Not sent: a parent or guardian needs to approve myself.md"  | Guardian approves on myself.md (`fix_url` = `/dashboard/family`) |
| `history_limit` (403)    | `history_limit` (a day before `backfill.earliest_date`; §3)                                                                | "Not sent: older than the history your myself.md plan keeps" | Plus on myself.md (`fix_url`)                                    |

### Repeats and dedupe

- An artifact is identified by its SHA-256 (`revision_id`). Re-uploading bytes the account already
  stores for the same connection, kind and day returns the same receipt byte for byte, stores
  nothing new and costs no quota. It is accepted even when storage is full.
- Identical bytes sent by two automations or devices are stored once; quota counts unique bytes.
- Partitions are per connection: `(app, device, profile, artifact_kind, owner_date)`. Within a
  partition the v1 promotion rule holds: the newest complete revision is authoritative, a partial
  never displaces a complete one. The receipt's `partition` view describes that partition. Two
- **Only the latest upload of a day is kept** (owner decision, 23 December 2026). When an upload
  makes a revision authoritative, the partition's other partial revisions are deleted: their files
  and index rows go and they stop counting against quota. A partial that arrives after the
  complete one is deleted at once. Complete revisions stay. `known` still answers `true` for the
  deleted partials' bytes, and re-sending them returns `accepted` with the current partition,
  storing nothing. So `partial_revision_present` is `false` once a day is complete.
- Bytes that are already stored, or that the owner deleted, cost no quota at admission, so a
  repeat is never refused as `storage_full`.
  devices or two automations never overwrite each other.
- Older revisions stay in history (full history is the product); they count toward storage until
  the person deletes them.

### Deleted by the owner

If the owner deleted data on the web ([storage-api.md](storage-api.md)) and an app sends the exact
same bytes again, the upload is **accepted** but nothing is stored, and `known` answers `true` for
them, so the app stops resending. The receipt's `partition` is the day's current partition, or
echoes the upload when nothing remains for that day. Changed bytes for the same day are stored as
usual.

### Only changed days: `POST /v1/ingest/known`

Before sending a range, an app can ask which artifacts are already stored for its own connection:

```json
{
  "items": [{ "artifact_kind": "whereday_visits_daily", "owner_date": "2026-12-20", "sha256": "…" }]
}
```

Response: `{"known":[true]}`, one boolean per item, same order. At most 400 items. It only answers
for the calling connection's partitions and never returns data. Apps that already track "only
changed days" locally don't need it; it's for reinstalls, a second automation and backfill.

### History backfill

When myself.md is first added as a destination, the app offers "Also send history from [date]".

- `GET /v1/connection` returns `backfill.earliest_date`, the oldest day the plan accepts, and
  `storage.available_bytes`. **History limit** (owner decision, 23 December 2026): the included
  plan accepts days up to one year before the myself.md Cloud account was created. The date is
  the account's creation date in UTC minus 366 days, so no time zone loses a day. Older history
  is a Plus feature; one year is a placeholder (`includedHistoryDays`) until Plus is priced.
  Clip "Also send history from [date]" to `earliest_date`.
- A new upload for a day before `earliest_date` gets `403` with a `myselfmd.transport_error`
  body, `error` and `reason` both `"history_limit"`, and `fix_url` `/dashboard/apps`; nothing is
  stored. It isn't a receipt, because agent-data v1 receipts have exactly four rejection codes.
  Like every `403`, don't retry it automatically. Show it as a failed run ("Not sent: older than
  the history your myself.md plan keeps"). Builds that predate it read an unknown `403` as
  storage full: wrong text, but no retry and the same fix page. Bytes already stored or deleted keep their usual
  answer. With the plan's date in hand this only happens on a race, such as a stale status.
  Synthetic staging widens the limit (`CLOUD_TEST_HISTORY_DAYS`) so its reserved old test dates
  keep working; local fixtures enforce it.
- Send newest day first, one request at a time (no parallel uploads per device), so recent data
  lands first if storage runs out. Stop at the first `quota_exceeded` and show it in run history.
- Send header `Myselfmd-Upload: backfill` on backfill requests (`scheduled` or `manual` otherwise).
  It doesn't change processing; it lets the server measure backfill cost separately.
- Limits: 64 MiB per artifact; 120 requests per minute per connection (`429` with `Retry-After`
  beyond that; treat as transient).

### Retries

Unchanged from v1: retry transport failures, `429` and `transient` receipts with backoff. Never
retry `truncated`, `checksum_invalid` or `manifest_incomplete` automatically. Never retry `401` or
`403` automatically.

## 4. Status: `GET /v1/connection`

Upload credential. Health-free; used for the app's "Connected to myself.md" row, the account card
and the first-run backfill offer.

```json
{
  "connection": {
    "id": "c_8Qm1…",
    "app": "whereday",
    "device_name": "iPhone 17 Pro",
    "profile_name": "Daily to myself.md",
    "last_upload_at": "2026-12-22T07:00:12Z",
    "idle_expires_at": "2027-01-21T07:00:12Z"
  },
  "account": { "display_name": "Sam Rivera", "email": "s•••@example.com" },
  "plan": { "tier": "included", "source_app": "health_md", "active": true },
  "app_purchase": { "verified": true, "expires_at": null },
  "storage": { "used_bytes": 1288490188, "quota_bytes": 5000000000, "available_bytes": 3711509812 },
  "backfill": { "earliest_date": null },
  "sharing": { "people": 1, "family": true },
  "access_ended": null,
  "open_url": "https://myself.md/dashboard/apps"
}
```

- `plan.tier`: `included`, `plus` or `none`. `plan.source_app` names the purchase that gave the
  included tier (`health_md`, `whereday`, `screentime_md`), or `null` for Plus.
- `access_ended` is null while the account has access. After paid access ended it is
  `{"ended_at", "delete_at", "deleted_at"}`: uploads are refused (`plan_inactive`) and the stored
  data is deleted on `delete_at` unless a purchase is restored first
  ([storage-api.md](storage-api.md#when-access-ends--built)). A successful connect or
  `PUT /v1/connection/purchase` cancels it at once.
- `sharing` is a count summary for the app's "what's shared" line (filled by the sharing
  workstream; `null` until then). It never lists people or data.
- The email is masked; the full address is only on the web.

## 5. Refresh purchase: `PUT /v1/connection/purchase`

Body `{"purchase": {...}}`, the same `purchase` object as connect (the bare object is accepted
too). Apps call it after a renewal, restore or upgrade. The stored purchase takes the new product,
kind and expiry, so an upgrade or a change from lifetime to subscription is recorded as sent.
Returns `200` with the connection status; `402 purchase_required` if the proof isn't an active
paid plan of this app. The server
also re-checks stored purchases with Apple and Google itself (`worker/cloud/purchase-recheck.js`,
from the daily run once `CLOUD_ACCESS_ENDED` is on: a purchase that still counts weekly, and
before access is treated as ended or data deleted), so a renewal or a refund is noticed without
the app. For Google this needs the purchase token: the server keeps the one sent here and with
connect, sealed. Store notifications aren't used yet.

## 6. Disconnect: `DELETE /v1/connection`

Upload credential. Revokes this connection's credential. Stored data stays; deleting it happens on
myself.md (Apps and storage), and the app's removal dialog says so. Returns `204`. Removing the
myself.md destination from an automation calls this.

People can also disconnect a device on myself.md; the app learns it from the next upload
(`401`, `reason: "disconnected"`).

## 7. Server-side behaviour apps can rely on

- The owner is always the credential's account. The manifest never names an account.
- Every stored artifact is encrypted with a per-account key (AES-256-GCM) in a private R2 bucket in
  the account's region. Deleting the account destroys the key first.
- Uploads become readable on the web and to the account's agents right after the receipt.
- A disconnected device keeps its history; reconnecting the same device and automation continues
  the same partitions.

## 8. Indexing: what becomes readable

Every newly stored artifact is split into Agent Data v1 records when it is stored
(`core/agent-data-records.js`). Record ids are SHA-256 of
`healthmd.agent-data.record.v1\n` + artifact id + locator JSON + sorted metric ids JSON, exactly as
the Health.md reference reader computes them. Records are readable (through the Read API,
docs/cloud/read-api.md) only while a revision of their artifact is authoritative in its partition.
Bytes that aren't valid UTF-8 JSON (or NDJSON) of a known shape are still stored and accepted; they
produce no records.

| Artifact                         | Records                                                              | Metric id                                           | Time                              |
| -------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------- |
| Health.md daily, API export, raw | As the Health.md reference directory reader (Agent Data v1 contract) | v1 ids, e.g. `healthmd.health_data#/activity/steps` | v1 rules                          |
| `whereday.visits`                | each `/places/i` and each `/visits/i`                                | `whereday.visits#place`, `whereday.visits#visit`    | visit: `arrivedAt` → `departedAt` |
| `whereday.points`                | each `/points/i`                                                     | `whereday.points#point`                             | `timestamp`                       |
| `screentime.md.device-day`       | each `/records/i`                                                    | `screentime.md.device-day#<type>`                   | `start` → `end`                   |

For the new apps, `source_id` is the artifact schema (as v1 does), `detail_level` is `common` for
places, visits and screen-time records (so Summary shares include them) and `lossless` for
Whereday points (the raw GPS trail, shared only with full detail),
`owner_date` is the manifest's owner date, and day-level summary fields (for example `totalPoints`)
are not records; they stay readable in the whole artifact. A screentime.md day with
`"partial": true` gives records with `capture_status: "partial"`.

## For the web and sharing workstreams

Apps and storage (web) and MCP use session routes documented separately in
`docs/cloud/storage-api.md` (next ingest PR): list apps, devices and connections with last run and
last failure, disconnect, storage per app, export everything, delete by app or dates, delete
account. The connection's last failure (`signed_out`, `storage_full`, …) is recorded by the server
from the `401`/`403` it returned, so the web can show "Last run failed: signed out" without the app
reporting it.

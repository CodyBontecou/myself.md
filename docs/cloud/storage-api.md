# myself.md Cloud: Apps and storage API

Status: **in progress, owned by the ingest workstream** (branch `cloud`). The web page
`/cloud/apps` (web workstream, [web-app.md](web-app.md)) and MCP read the same operations. Built
parts are marked **Built**; the rest is the agreed design for the next PRs.

## Callers and authorization

The Worker verifies the caller's OAuth access token (issuer, audience `<PUBLIC_URL>/mcp`, scope
`myselfmd`) before these routes, the same way as the rest of `/api/*`.

- **Person:** a token from the web client (`myselfmd-dashboard`). May read and change.
- **Agent:** any other OAuth client (MCP assistants). May read only. Changes return
  `403 {"error":"handoff_required","message":…,"manage_url":"<PUBLIC_URL>/cloud/apps"}`: the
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
    "apps": [{ "app": "health_md", "active": true, "expires_at": null }]
  },
  "apps": [
    {
      "app": "health_md",
      "used_bytes": 1832211,
      "artifacts": 412,
      "first_date": "2024-01-03",
      "last_date": "2026-12-21",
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
  "manage_url": "https://myself.md/cloud/apps"
}
```

- `plan.apps` lists each app's verified purchase: `expires_at` null for lifetime and paid
  downloads. `source_app` is the purchase that lasts longest. `quota_bytes` is the included
  quota while any app purchase is active, else 0. It is `null` while the included amount is
  unannounced (`includedQuotaAnnounced` in `core/cloud-apps.js`); the page then shows
  `[INCLUDED STORAGE]`. Uploads are still limited by the placeholder `includedQuotaBytes`.
- An artifact's bytes count once, under the app that first stored them. Per-app `used_bytes` add
  up to `plan.used_bytes`.
- `last_failure.reason` is a transport reason from [app-api.md](app-api.md#order-of-checks)
  (`signed_out`, `disconnected`, `wrong_app`, `storage_full`, `plan_inactive`,
  `app_plan_inactive`); it clears on the next accepted upload.
- `days`, `first_date`, `last_date` per connection count authoritative partitions.
- `pending_connections`: connected apps that haven't stored anything yet.

MCP: **`get_cloud_apps`** (read-only, Built) returns the same body as `structuredContent`.

## `POST /api/cloud/connections/:id/disconnect` — Built

Person only. Revokes the connection's upload credentials at once (the app's next upload fails
with `unauthorized`); the connection stays listed with `disconnected_at`. **Stored data stays**
(design decision: removing a destination keeps cloud data). Returns the new overview. Unknown id: 404. The app's own "Disconnect" (`DELETE /v1/connection`) has the same effect.

## Delete — design (next PR)

`POST /api/cloud/delete` (person only), body
`{"selection": <selection>, "confirm": "delete"}`, where `selection` is the contract's
`DeleteSelection` plus an app filter:

- `{"type":"all"}` · `{"type":"dates","start_date","end_date"}` ·
  `{"type":"metrics","metric_ids":[…]}` (contract, `core/data-share.js parseDeleteSelection`)
- `{"type":"app","app":"whereday"}`, optionally with `start_date`/`end_date`.

Effect, in one Durable Object transaction, so every reader sees the deletion at once:

1. Records the selection removes (contract `deleteRemoves`) leave the index; `revision()` changes
   in the same transaction, so cursors minted before are refused; `sharingCatalogChanged` runs.
2. An artifact all of whose records are removed is deleted (revision rows, blob row) and its R2
   object queued for deletion (alarm-driven, retried until gone).
3. An artifact only some of whose records are removed is **redacted**: its JSON is rewritten
   without the removed values, stored as a new blob under its new SHA-256, re-indexed, and the
   partition's revision points to it. The original object is deleted. Remaining records get new
   record ids (ids hash the artifact), so cursors and cited insights referring to old ids stop
   resolving, which the contract allows after a delete.
4. A tombstone keeps the SHA-256 of each deleted or redacted original (a hash, no values). When an
   app later uploads exactly those bytes again (backfill, a re-sent day), the upload is accepted
   but nothing is stored again, and `POST /v1/ingest/known` answers `true`, so deleted data stays
   deleted. Changed bytes for the same day are stored normally.

Returns `{"job_id","status"}` (`accepted` → `running` → `completed`/`failed`), polled with
`GET /api/cloud/jobs/:id`; the index change is complete when the response returns, and the job
tracks R2 cleanup. MCP: no delete tool (handoff to `manage_url`).

## Export — design

`POST /api/cloud/export` (person **and agent**: the owner's own data, read-only) starts a job that
writes a zip of every stored artifact as uploaded (`<app>/<kind>/<owner_date>/<sha256>.<ext>`)
plus `manifest.json` (connections, revisions, coverage); `GET /api/cloud/jobs/:id` returns a
short-lived download link when complete. MCP: `export_cloud_data` (starts the job) and
`get_cloud_job`.

## Account deletion — design

Person only, `POST /api/cloud/account/delete` with `{"confirm":"delete my account"}`. Destroys
the account's data key first (all stored objects become unreadable at once), deletes the
Durable Object's storage, the directory rows (account, credentials, purchases bindings, share
edges) and then the R2 objects under `acct/<account_id>/`. Purchases become bindable again. MCP:
handoff.

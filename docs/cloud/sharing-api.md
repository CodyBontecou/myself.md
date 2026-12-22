# myself.md Cloud: sharing and family API

Status: **step 1 built** (`worker/cloud/sharing-routes.js`, checked by
`scripts/verify-sharing-routes.js`); family (step 2) and MCP (step 3) are the agreed shapes.
Owner: the sharing workstream (branch `cloud`). Pages:
Sharing, New share, Shared with me, Compare, Family, Who looked at my data
([web-app.md](web-app.md)). Parts marked **Built** are live on `cloud`; the rest is the shape
to build against.

## Callers

Same model as [storage-api.md](storage-api.md#callers-and-authorization). The Worker verifies
the OAuth token before `/api/cloud/*`.

- **Person** (`myselfmd-dashboard` client): may read and change.
- **Agent** (any other client): may read. Changes return
  `403 {"error":"handoff_required","message","manage_url"}`, where `manage_url` is the page that
  makes the change.
- A signed-in person with no Cloud account gets empty results (`account: null`). Nothing is
  created until they connect an app, accept an invite or join a family.

Errors: `400 {"error":"invalid_request","message"}`,
`403 {"error":"not_allowed","message"}`, `404 {"error":"not_found"}`. Messages are written for
people and never reveal another account's existence, age or family.

## People: names and handles

The pages never show account ids. Every person is returned as
`{"id": "<opaque handle>", "name": "Riley", "initial": "R"}`. `id` is a per-viewer handle: an
HMAC of the account id keyed for the viewer, so two viewers can't compare handles. Routes accept
these handles wherever they take a person.

- `name` is the **sharing name** each person chooses (`GET/PUT /api/cloud/profile`,
  `{"name"}`, 1–40 characters). Until they choose one, it is `null` and the pages show
  "Someone". The sign-in name and email are never shown to anyone else.
- A name is visible only to people with a relationship to that person: their family, people they
  share with, and people who share with them.

**Ownership:** sharing owns names (`cloud_profiles(account_id, name, updated)` in D1). Ingest owns
accounts. The web reads both through these routes.

## Choosing who to share with: no lookup by email

There is no "find an account by email": it would let anyone test whether an email has an account
and whether it belongs to a minor. New share instead offers:

1. **People you already know here:** your family and everyone you share with or who shares with
   you (`GET /api/cloud/contacts` → `{"people":[person + {"family": bool}]}`).
2. **Invite someone:** creates the share as an invite. The owner sends the link themselves.

Each contact is `person + {"family": bool, "sharing": "none"|"you_share"|"shares_with_you"|"both"}`,
named people first by name, then unnamed ones.

### Share invites

- `POST /api/cloud/shares/invites` `{"intent"}` (person; the intent's audience is
  `{"type":"invite"}`) → the list below plus `{"invite":{"invite_id","link","expires"}}`. The
  link is `<PUBLIC_URL>/cloud/invite#<token>` (the token stays in the fragment, out of server
  logs); the web page `/cloud/invite` reads it and calls the two routes below. Single use, valid 7 days, stored as a
  hash. Shares nothing until accepted.
- `GET /api/cloud/invites/:token` (signed in) →
  `{"kind":"share","from": person, "categories": grid, "expires"}`. What the recipient would
  see, before accepting.
- `POST /api/cloud/invites/:token/accept` → `{"status":"accepted"}`. This becomes a person share
  from the owner to the recipient, with the owner's intent as they saved it. If the contract
  forbids it (the recipient is under the age of digital consent and outside the owner's family,
  or is the owner), the recipient gets `403 not_allowed` ("This invite can't be used with your
  account.") and the owner's invite shows `"status":"not_accepted"`, with no reason.
- `DELETE /api/cloud/shares/invites/:id` withdraws an unused invite.

## Shares (owner)

`GET /api/cloud/shares` →

```json
{
  "shares": [
    {
      "share_id": "…",
      "audience": { "type": "person", "person": { "id": "…", "name": "Riley", "initial": "R" } },
      "intent": { "what": { "type": "some", "categories": ["sleep"], "metric_ids": [] },
                  "sensitive": [], "from": null, "until": null, "detail": "summary",
                  "bulk_download": false },
      "revision": 2,
      "pending": false,
      "grid": { "sleep": "all", "activity": "off", "places": "off", "…": "…" }
    }
  ],
  "invites": [{ "invite_id", "intent", "created", "expires", "status": "open|accepted|not_accepted|expired" }],
  "effective": [{ "person": {…}, "categories": { "sleep": "all", "…": "…" }, "share_ids": [] }],
  "categories": [{ "id": "sleep", "label": "Sleep", "sensitive": null }, { "id": "places", "sensitive": "location" }]
}
```

`audience` is `{"type":"family","family":{"id","name","size"}}` for a family share (`name` is
null until families get names in step 2; `size` counts members). An invite's `link` is returned
only when it is created. `grid` values are
`off`, `all` or `some` (some metrics of that category). `categories` lists the share screen's
rows from `core/metric-registry.js`, sensitive ones with their switch.

- `PUT /api/cloud/shares` `{"intent"}`: create or replace the share for that audience. A
  person audience is `{"type":"person","person":"<handle>"}` from contacts; a family audience
  is `{"type":"family"}` (your own family). "None" (nothing selected) deletes it. Returns the
  list above.
- `DELETE /api/cloud/shares/:share_id` stops one share. `POST /api/cloud/shares/stop-all`
  `{"confirm":"stop"}` stops every share and open invite. Both return the list.

Intent fields are `core/share-intent.js` in snake_case:

- `what`: `{"type":"all"}` or `{"type":"some","categories":[…],"metric_ids":[…]}`;
- `sensitive`: classes switched on (`reproductive_health`, `mental_health`, `location`,
  `symptoms`, `clinical`, `medications`);
- `from`: a date or null (all history);
- `until`: an instant or null (no end);
- `detail`: `summary` or `full`;
- `bulk_download`: needs `what: all`, `from: null` and `detail: full`.

Sensitive categories (such as Places) are chosen by their switch, never listed in `categories`.
Below the age of digital consent, the guardian creates and widens; the child may narrow or stop.
A change the caller may not make is `403 not_allowed`.

Agents: `GET` only; changes are handoffs to `/cloud/sharing`.

## Shared with me (viewer)

`GET /api/cloud/shared-with-me` →
`{"owners":[{"person", "categories": grid, "expires": null|instant, "via": ["family","person"], "hidden": false}]}`.
It reads `share_edges`, then each owner's store confirms what covers the viewer now, so a stale
hint shows nothing.

`PUT /api/cloud/shared-with-me/:handle/hidden` `{"hidden": true|false}` changes only the viewer's
own view. It is stored in `shared_hidden(viewer, owner)`, and the owner isn't told.

## Reading data (viewer)

All reads go through `readAs` ([read-api.md](read-api.md)), so a page can't see more than the
viewer may.

- `POST /api/cloud/read` `{"owner": "<handle>|null", "query": <agent_data_query>}` →
  `agent_query_response`. `owner: null` means the viewer's own data.
- `GET /api/cloud/series?owner=<handle>&metric=<metric_id>&start=<date>&end=<date>` →
  `{"metric_id","unit":null,"series":[{"owner":<handle>|null,"days":[{"date","value"}]}]}`, one
  entry per `owner` parameter (repeat it, up to 6; none means your own data). One number per owner date, from the metric's
  `common` daily records. Days with no record are **absent, never 0**. If several sources report
  the same day, the value is from the first source by id. 400 if the metric isn't a daily numeric metric.
- Compare passes up to 6 `owner` handles in one call. An owner who shares nothing for that metric,
  or a handle that names nobody you know, returns `days: []`, which looks the same as having no
  data. `POST /api/cloud/read` answers 404 for such a handle.

Agents use the same reads through MCP (Agent Data v1 tools with an `owner` argument, and
`myselfmd_shared_with_me`).

## Who looked at my data (owner)

`GET /api/cloud/access-log?viewer=<handle>&assistants_only=1&before=<id>&limit=50` →
`{"entries":[{"id","at","viewer": person, "principal":"person|agent", "client":{"kind","name"}, "operation", "categories":[…], "first_date","last_date","records","artifacts"}], "next_before"}`.
Kept 365 days. Agents may read the owner's own log.

## Family

One family per account. Roles: `organizer`, `member`. A member below the age of digital consent
has a `guardian`.

- `GET /api/cloud/family` →
  `{"family": null | {"id","name","members":[person + {"role","guardian": person|null, "under_consent_age": bool, "storage_bytes": number|null}], "invites":[…]}, "you": {"role","under_consent_age"}}`.
  `storage_bytes` is set only for the organizer viewing members on the organizer's plan.
- `POST /api/cloud/family` `{"name"}` creates a family with you as organizer. 409 if you're
  already in one.
- `POST /api/cloud/family/invites` `{"role":"member"}` or
  `{"role":"child","birth_month":"2015-04","country":"DE"}` (organizer) → `{"invite_id","link","expires"}`.
  The link is single use and valid 7 days. A child invite records the organizer as guardian. The
  age of digital consent comes from the country (13 to 16; `core/consent-age.js`), and the
  child's account switches to teen control by itself on reaching it. The birth month is kept
  only while the child is under that age.
- `GET /api/cloud/invites/:token` → `{"kind":"family","family":{"name"},"from": person,"role"}`.
  `POST …/accept` joins. 409 if already in a family.
- `POST /api/cloud/family/leave` `{"confirm":"leave"}`. Your family shares end, your person shares
  stay. A member under the consent age can't leave on their own: their guardian removes them.
- `DELETE /api/cloud/family/members/:handle` (organizer, or the guardian for their child). The
  member's family shares end both ways.
- `POST /api/cloud/family/consents` `{"child":"<handle>","method":"…","notice_version":"…"}`
  (guardian) records verifiable guardian consent (`guardian_consents`). Needed before a child
  member's data is stored or shared.

Agents: `GET /api/cloud/family` only; the rest are handoffs to `/cloud/family`.

## Build order

1. Profile names, contacts, shares (owner), share invites, read, series, shared with me, access log.
2. Family: create, invites, join, leave, remove, consents, consent age.
3. MCP: `myselfmd_shared_with_me`, owner-aware Agent Data tools, read-only share and family views,
   handoffs; `docs/mcp-parity.md`.

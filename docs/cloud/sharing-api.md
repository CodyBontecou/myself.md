# myself.md Cloud: sharing and family API

Status: **built** (`worker/cloud/sharing-routes.js` and `worker/cloud/sharing-mcp.js`, checked by
`scripts/verify-sharing-routes.js` and `scripts/verify-family.js`).
Owner: the sharing workstream (branch `cloud`). Pages:
Sharing, New share, Shared with me, Compare, Family, Who looked at my data
([web-app.md](web-app.md)). Parts marked **Built** are live on `cloud`; the rest is the shape
to build against.

## Callers

Same model as [storage-api.md](storage-api.md#callers-and-authorization). The Worker verifies
the OAuth token before `/api/cloud/*`.

- **Person** (`myselfmd-dashboard` client): may read and change.
- **Agent** (any other client): may read, and may stop and narrow the person's own sharing
  see "Agents" under the owner's shares. Other changes return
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
   you (`GET /api/cloud/contacts` → `{"people":[person + {"family": bool}]}`). Assistants get the
   person's own contacts only from the age of digital consent (a child's assistant gets
   `{"people":[]}`), and never a ward's (`?owner=` answers them 403).
2. **Invite someone:** creates the share as an invite. The owner sends the link themselves.

Each contact is `person + {"family": bool, "sharing": "none"|"you_share"|"shares_with_you"|"both"}`,
named people first by name, then unnamed ones.

### Share invites

- `POST /api/cloud/shares/invites` `{"intent"}` (person; the intent's audience is
  `{"type":"invite"}`) → the list below plus `{"invite":{"invite_id","link","expires"}}`. The
  link is `<PUBLIC_URL>/dashboard/invite#<token>` (the token stays in the fragment, out of server
  logs); the web page `/dashboard/invite` reads it and calls the two routes below. Single use, valid 7 days, stored as a
  hash. Shares nothing until accepted.
- `GET /api/cloud/invites/:token` (signed in) →
  `{"kind":"share","from": person, "categories": grid, "labels": [categories], "expires"}`. What the recipient would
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

Agents (owner decision, 24 December 2026): the person's own assistant may stop and narrow their
own sharing, never share more:

- `PUT /api/cloud/shares` when the new intent selects nothing or is no wider than the stored share
  for that audience in every field (categories, metrics, sensitive switches, `from`, `until`,
  detail, bulk download). It's judged against the share as stored, in the same store step as the
  write, so a change the person makes on the web meanwhile is never widened.
- `DELETE /api/cloud/shares/<share_id>`, `POST /api/cloud/shares/stop-all`,
  `DELETE /api/cloud/shares/invites/<invite_id>`. An unknown id answers 200 with the list unchanged.
- Only for its own account, only from the age of digital consent (an unknown age counts as
  under), never for a ward (`?owner=`). An assistant never creates an account: without one, 404.
- Anything else (a wider save, a new audience, bringing a stopped share back, creating an
  invite, another person's sharing) is `403 handoff_required` with `manage_url` `/dashboard/sharing`.
  A child's own assistant is refused before any of these (`not_allowed`, see [MCP](#mcp)).

## Shared with me (viewer)

`GET /api/cloud/shared-with-me` →
`{"owners":[{"person", "categories": grid, "expires": null|instant, "via": ["family","person"], "hidden": false}]}`.
It reads `share_edges`, then each owner's store confirms what covers the viewer now, so a stale
hint shows nothing.

`PUT /api/cloud/shared-with-me/:handle/hidden` `{"hidden": true|false}` changes only the viewer's
own view. It is stored in `shared_hidden(viewer, owner)`, and the owner isn't told. It grants
nothing, so agents may set it too (`myselfmd_set_shared_hidden`).

## Reading data (viewer)

All reads go through `readAs` ([read-api.md](read-api.md)), so a page can't see more than the
viewer may.

- `POST /api/cloud/read` `{"owner": "<handle>|null", "query": <agent_data_query>}` →
  `agent_query_response`. `owner: null` means the viewer's own data.
- `GET /api/cloud/series?owner=<handle>&metric=<metric_id>&start=<date>&end=<date>` →
  `{"metric_id","unit","series":[{"owner":<handle>|null,"days":[{"date","value"}]}]}`, one
  entry per `owner` parameter (repeat it, up to 6; none means your own data). One number per owner date, from the metric's
  `common` daily records. Days with no record are **absent, never 0**. If several sources report
  the same day, the value is from the first source by id. 400 if the metric isn't a daily numeric metric.
  `unit` is `"s"`, `"min"`, `"h"`, `"count"`, `"kcal"`, `"bpm"`, `"ms"` or null when unknown. It comes
  from the metric id alone (`core/daily-units.js`), because records hold bare numbers; it never says
  whether anything is stored. The same thing can have two ids with different units: sleep is
  `healthmd.health_data#/sleep/totalDuration` in seconds and `…#/sleep/total_hours` in hours.
- **Daily names** (`core/daily-names.js`), one definition for the pages, MCP and agents:
  - `health.sleep_minutes` (`unit: "min"`): from `healthmd.health_data#/sleep/totalDuration`
    (seconds ÷ 60), else `…#/sleep/total_hours` (× 60). A day with both takes `totalDuration`.
    Nights are dated by the evening they begin: schema versions 6 and 11 file a night under its
    morning, so those move back a day.
  - `health.steps` (`unit: "count"`): `healthmd.health_data#/activity/steps`.
  - Each source is read through `readAs` as itself, from `start` to the day after `end`, so every
    share rule applies to the stored records first. They're converted and re-dated only after
    that, then trimmed to `start`…`end`.
  - Use these for charts: `healthmd.healthkit_records#metric:*` ids are raw samples and answer 400.
- **`screentime.late_phone_minutes`** (derived, `core/late-phone-use.js`): phone minutes from
  23:00 to 04:00 per evening, summed over phones, computed in the owner's store
  (`late-use-store.js`). Its days are `{"date","value","provisional"}`. `provisional: true` means the
  value may still change: the next morning's screen time hasn't fully arrived, or the evening is
  being recomputed after an upload. An evening D is shown only when the viewer may read every
  `screentime.md.device-day#applications` record of D, and of D+1 if there are any
  (`read.js lateUseAs`: the same shares, dates, sources, sensitivity, expiry and child-assistant
  rule as any read). One hidden record hides the evening. Reads are logged as screen time. It
  can't be shared on its own: it's visible exactly when the screen time it comes from is.
- Compare passes up to 6 `owner` handles in one call. An owner who shares nothing for that metric,
  or a handle that names nobody you know, returns `days: []`, which looks the same as having no
  data. `POST /api/cloud/read` answers 404 for such a handle.

Agents use the same reads through MCP (see [MCP](#mcp)).

## Who looked at my data (owner)

`GET /api/cloud/access-log?viewer=<handle>&assistants_only=1&before=<id>&limit=50` →
`{"entries":[{"id","at","viewer": person, "principal":"person|agent", "client":{"kind","name"}, "operation", "categories":[…], "first_date","last_date","records","artifacts"}], "next_before"}`.
Kept one year (privacy policy): an entry is deleted when it turns 365 days old, by the next read or write of the log or, if none comes, by the store's alarm set for that moment (`pruneAccessLog`, `worker/cloud/sharing-store.js`). Agents may read the owner's own log.

## Family

One family per account. Roles: `organizer`, `member`. A member below the age of digital consent
has a `guardian`.

- `GET /api/cloud/family` →
  `{"family": null | {"id","name","members":[person + {"you","role","guardian": person|null, "under_consent_age", "guardian_consent", "storage_bytes": number|null}], "invites":[{"invite_id","role","created","expires"}]}, "you": {"role","under_consent_age","guardian": person|null}}`.
  Open invites are listed for the organizer only. `storage_bytes` is the bytes the member stores
  (what the quota counts): a number on your own row, and on your ward's row while they are under
  the age of digital consent. It is null on every other row, never another adult's or a teen's past
  that age. A store that doesn't answer shows null.
- `POST /api/cloud/family` `{"name"}` creates a family with you as organizer (1–60 characters).
  409 if you're already in one.
- `POST /api/cloud/family/invites` (organizer) with `{"role":"member"}` or
  `{"role":"child","birth_month":"2015-04","country":"DE"}` → the family state plus
  `{"invite":{"invite_id","link","expires"}}`.
  - The link is `/dashboard/invite#<token>`, single use, valid 7 days.
  - A child invite makes the organizer the child's guardian.
  - The age of digital consent comes from the country (`core/consent-age.js`: 13 to 16 under
    GDPR Art. 8, 13 in the UK and US, 16 for any other country). It counts as reached on the
    first day of the month after the birthday month.
  - A child who has already reached it is invited as a member (400).
- `DELETE /api/cloud/family/invites/:id` (organizer) withdraws one.
- `GET /api/cloud/invites/:token` →
  `{"kind":"family","family":{"name"},"from": person,"role","guardian": person|null}`.
- `POST /api/cloud/invites/:token/accept` joins. Joining as a child hands the inviter guardian
  rights, so the body must be `{"confirm_role":"child"}` (400 otherwise). 409 if you're already
  in a family.
- `POST /api/cloud/family/leave` `{"confirm":"leave"}`.
  - Your own family shares end; your person shares stay.
  - A member under the consent age can't leave: their guardian removes them (403).
  - The organizer leaves last (409 while others remain), and the family is then deleted.
  - A guardian can't leave or be removed while their children are in the family (409).
- `DELETE /api/cloud/family/members/:handle` (organizer, or the guardian for their child). The
  member's own family shares end.
- `POST /api/cloud/family/consents` `{"child":"<handle>","purpose":"collection"|"disclosure","notice_version"}`
  (that child's guardian, after showing the notice) starts a guardian consent. `notice_version`
  must be the current one (`core/parental-notice.js`); any other version returns 400 with the
  current `notice_version`. It returns 202 with
  `"consent":{"consent_id","status":"pending","verification":"card_check"|"unavailable"}`. It
  returns 409 if the child needs no consent or it's already verified.
  - Consent counts only once the server records a completed verification: the guardian's card
    check below. `"unavailable"` means no Stripe test key is configured.
- `POST /api/cloud/family/consents/card-check` `{"child":"<handle>"}` (the guardian) starts a card
  check covering their pending consents for that child. It returns 201
  `{"card_check":{"id","url","amount":50,"currency":"usd"|"eur","expires"}}`. Send the guardian to
  `url`, Stripe's hosted page. Stripe returns them to
  `/dashboard/family?card_check=<session id>&child=<handle>`, or `?card_check=cancelled&child=…`.
  - 409 `card_check_refused` if nothing is pending; 503 `unavailable` if Stripe isn't configured.
- `POST /api/cloud/family/consents/card-check/complete` `{"session_id"}` (the guardian, on return)
  returns 200 with the family state and
  `"card_check":{"status":"verified","refunded":true,"purposes":["collection",…]}`. The charge is
  refunded before anything is recorded.
  - 409 `card_check_refused`: not paid, not this guardian's, or not ours.
  - 503 `unavailable`: Stripe or the refund failed; nothing was recorded, so it is safe to retry.
  - Repeating it is safe. The signed Stripe webhook (`POST /api/cloud/stripe/webhook`,
    `checkout.session.completed`) finishes it too, so the page may find it already done.
  - Configuration: `STRIPE_SECRET_KEY` (must be `sk_test_…`; live keys are refused) and
    `STRIPE_WEBHOOK_SECRET` (`whsec_…`).
  - Who needs it, and what it gates (uploads; sharing, not even by the guardian), is in
    [child-data-law.md](child-data-law.md).
  - Members carry `guardian_consent: {"required","collection","disclosure"}`, visible to the
    child and their guardian only, otherwise null. The guardian's copy also has
    `"records":[{"purpose","status","notice_version","method","requested","verified"}]`, newest
    first, and `"verification":"card_check"|"unavailable"`.

- `GET /api/cloud/family/consent-notice` returns `{"version","status","title","sections":[{"heading","body"}]}`; `status` is `"reviewed"` (the current text, approved by the owner's lawyer on 23 December 2026) or `"draft_pending_legal_review"`.
  `{child}` in the text stands for the child's name. Agents may read it too.
- `POST /api/cloud/family/consents/withdraw` `{"child","purpose"}` (the guardian) withdraws that
  consent: pending and verified records become `withdrawn`. It returns 200 with the family state
  and `"withdrawn":{"purpose","consents":<count>}`. Withdrawing `disclosure` also stops every share
  of the child's data. Withdrawing `collection` stops uploads. Neither deletes anything.
- `POST /api/cloud/family/children/:handle/delete` `{"selection":{…},"confirm":"delete"}` (the
  guardian, while the child is under the age of digital consent) deletes the child's data. The
  body and the answers (200 completed, 202 with the job, 429 `delete_queue_full`) are those of
  `POST /api/cloud/delete` ([storage-api.md](storage-api.md)).
- `GET /api/cloud/family/children/:handle/jobs/:id` (the guardian, under the same rule) follows
  such a delete: the child's delete job, as `GET /api/cloud/jobs/:id` gives it. An unknown id,
  an export job, or a child past the age is `404 not_found`.
  Errors: 403 (not their guardian, or past the age), 404 (unknown handle), 400 (bad body).

**Coming of age.** A child's birth month and country are kept (`minor_ages`) only while they're
under the age. Every directory read computes it from the date. From that day the teen manages
their own sharing and the guardian no longer can, with no one having to act. The row is
dropped the next time the family or the child's consent state is read. Leaving or being removed
from the family does **not** drop it: what we know about the child's age stays, so a removed
child under the legal age still needs a guardian's verified consent and, with no guardian, has
none ([child-data-law.md](child-data-law.md)).

**Acting for a child.** `GET/PUT /api/cloud/shares`, its sub-routes and `GET /api/cloud/contacts`
take `?owner=<handle>`, naming one of the caller's wards. From the ward's age of digital consent,
the ward's contacts answer the former guardian 403, as their shares do. The store's rules decide what the
guardian may do. Handles stay the caller's own: in the ward's contacts the guardian appears
under the same handle as their own member entry in `GET /api/cloud/family` (handles depend
only on the viewer and the account). The guardian's agents may `GET /api/cloud/shares?owner=`
(read only) while the ward is under the age of digital consent; no other agent may.

Agents: `GET /api/cloud/family` only. Every change is a handoff to `/dashboard/family`.

## Who counts as a child; invites under load; refusals

- **A child** is an account with a recorded birth month (`minor_ages`) that hasn't reached the age
  of digital consent for its country, in a family or not: removal from a family, or the family
  ending, doesn't make a child an adult. Without a recorded age, the family row's flag decides,
  and an account with neither is an adult (`readDirectory`; ingest's storage.js uses the same
  rule). A child outside any family receives no shares: no family is not "the same family".
- **Single use holds under concurrency.**
  - A share invite is claimed in the same synchronous store step that finds it open, before
    any await. If storing the share then fails, it reopens.
  - A family invite's writes run in one D1 batch, each only while the invite is still open.
    The loser gets 404.
- **Refusals across Durable Object RPC.** A thrown `SharingError` loses its class over RPC, so
  `CloudStore.manageShares` and `readAs` answer a refusal as data (`refusalAsData`). Callers
  throw it again (`refusalThrown`), so routes answer 400/403/404, not 503. Code calling these
  two methods on a store stub must unwrap them the same way (scripts: `callerSide` in
  `cloud-world.js`).
- **Deletions at the same moment.** A store whose account is being deleted answers
  `manageShares` with nothing to do, so another account's deletion reaching it still completes.

## Account deletion

Ingest's `deleteCloudAccount` (`worker/cloud/accounts.js`, also run from the main account's
purge) calls `sharingAccountDeleted(env, accountId, now, {regionOf, storeIn})`
(`worker/cloud/sharing-account.js`). It runs after the account's store is destroyed and before
its directory rows go. It never waits on anyone else, and it is safe to repeat.

- **Shares the account owned:** their edges and invite routes go; the documents went with its
  store.
- **Shares to the account:** each owner's share ends at once, through a server-only store action
  (`audience_deleted`). A share that had no edge yet, because the owner had nothing stored when
  it was made, is dropped the next time that owner's sharing is read or re-materialized.
- **Its family:**
  - An organizer hands over to the earliest-joined member past the age of digital consent.
  - With none left, the family ends, and the children leave it (their family shares end).
- **Children it was guardian of:**
  - They have no guardian, and their consents with it are deleted.
  - Where the law requires consent, all their sharing stops (`consent_ended`) until a new
    guardian consents.
  - Their recorded age stays.
- **Its own rows:**
  - deleted: membership, hidden views, and, if it is a child, its age and consents;
  - withdrawn: family invites it made.
  - `cloud_profiles` goes with ingest's batch.

Tested in `scripts/verify-account-deleted.js` (part of `verify:sharing`), and against a real Worker
by the account-deletion section of `scripts/verify-cloud-app-api.js`.

## MCP

`worker/cloud/sharing-mcp.js` registers these tools on the existing OAuth MCP server
(`registerCloudAppTools` in `worker/account.js`; most are on the ChatGPT connection too, see [mcp.md](mcp.md)). Each
tool calls the route above as an agent caller, with the token's OAuth client as the access-log
name. A token for the web client arriving over MCP is still treated as an agent.

| Tool                                                                 | Route                                  | Notes                                                                                                                                                    |
| -------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `myselfmd_shared_with_me`                                            | `GET /api/cloud/shared-with-me`        | Same body as the page.                                                                                                                                   |
| `myselfmd_set_shared_hidden` `{person, hidden}`                      | `PUT …/:handle/hidden`                 | Viewer-only.                                                                                                                                             |
| `myselfmd_read_shared_data` `{person?, query}`                       | `POST /api/cloud/read`                 | Agent Data v1, only `operation` required; logged for the owner.                                                                                          |
| `myselfmd_daily_series` `{metric, start, end, people}`               | `GET /api/cloud/series`                | `"me"` for yourself; up to 6.                                                                                                                            |
| `myselfmd_get_sharing {owner?}`                                      | `GET /api/cloud/shares[?owner=<ward>]` | Adds `manage_url` (`/dashboard/sharing[?owner=]`) and `your_name` (the caller's own sharing name). A ward's sharing for their guardian's assistant only. |
| `myselfmd_get_family`                                                | `GET /api/cloud/family`                | Adds `manage_url` (`/dashboard/family`).                                                                                                                 |
| `myselfmd_list_contacts`                                             | `GET /api/cloud/contacts`              | The person's own; empty for a child's assistant.                                                                                                         |
| `myselfmd_access_log` `{person?, assistants_only?, limit?, before?}` | `GET /api/cloud/access-log`            |                                                                                                                                                          |

The whole list, with who may call each tool: [mcp.md](mcp.md).

There are no tools for creating, changing or stopping shares, for invites, or for family
changes. These are owner-only by contract: the tools return `manage_url` and the person acts on
the page. An agent of a child under the age of digital consent reads nothing, including its own
person's sharing. Every sharing and family route answers it `403 not_allowed`: the family, the
child's name, who shares with them, their access log and hiding. The exceptions are `contacts`,
which answers an empty list, the consent notice, which is public text, and reads, which come back
empty from the owner's store. Errors come back as `isError` with the route's status and message.

## Build order

1. Profile names, contacts, shares (owner), share invites, read, series, shared with me, access log.
2. Family: create, invites, join, leave, remove, consents, consent age.
3. MCP: the tools above; `docs/mcp-parity.md`.

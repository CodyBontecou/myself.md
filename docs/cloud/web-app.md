# myself.md Cloud: web app

Status: in progress on the `cloud` branch (2026-12-22). Owner: the web workstream. Design: the web
canvas (Me, Across apps, Agents and insights, Compare, Sharing, New share, Family, Who looked at my
data, Apps and storage) and the myself.md Cloud design doc.

## Routes

The web app is part of the existing dashboard single-page app (`dashboard/cloud/`), mounted under
`/dashboard`. The Worker serves `dashboard/dist/index.html` for each route listed in
`server/dashboard-assets.js`; client-side links switch pages without a reload.

| Path                     | Page                                                       | State |
| ------------------------ | ---------------------------------------------------------- | ----- |
| `/dashboard`             | Me                                                         | Built |
| `/dashboard/across`      | Across apps                                                | Built |
| `/dashboard/agents`      | Assistants (Agents and insights while in-app Claude is on) | Built |
| `/dashboard/shared`      | Old address of Shared with me; opens Sharing               | Built |
| `/dashboard/compare`     | Compare                                                    | Built |
| `/dashboard/invite`      | Share invite (link)                                        | Built |
| `/dashboard/sharing`     | Sharing                                                    | Built |
| `/dashboard/sharing/new` | New share                                                  | Built |
| `/dashboard/family`      | Family                                                     | Built |
| `/dashboard/clinics`     | Clinics (clinic daily connection, read-only)               | Built |
| `/dashboard/access`      | Who looked at my data                                      | Built |
| `/dashboard/apps`        | Apps and storage                                           | Built |

The look is "Plain note" (owner, 2026-12-27): a page reads like a Markdown note. White page, black
text, purple `#`, `##` and `-` marks (CSS only, so assistive technology and copied text don't get
them), highlighted answers, sentences that hold their own controls, tables for settings, and no
cards. Body text is 18 px. Pages use the tokens and `cl-*` classes in `dashboard/cloud.css`, not
their own colours. The font is Atkinson Hyperlegible Next, served from `/dashboard`. The side menu is one flat list; below 768 px it collapses behind a Menu button. Price and storage placeholders stay out of the pages: the Family plan says it comes later until pricing is set.
"See myself.md Plus" appears only on the web.

## Data source

Pages read only through one `CloudSource` (`dashboard/cloud/source.js`). There are two:

- **Live** (`dashboard/cloud/live-source.js`): the signed-in account through the Worker's routes,
  with the dashboard's own sign-in (`dashboard/session.js`; `/dashboard` paths are allowed as the
  return address after sign-in). Signed out, `/dashboard` shows a sign-in screen (Apple, GitHub,
  Google, Reviewer sign-in). "Sign out" sits in the menu footer.
- **Preview** (`createSyntheticSource()`): the canvas family (Jordan, Riley, Sam 15, Ava 9, Casey,
  Morgan) with deterministic made-up values. It is chosen with "Look around with made-up data"
  on the sign-in screen or `?preview=synthetic`, kept for the tab, and every page says so, with
  "Sign in instead".

Gaps in the live source, for the owning sessions:

- Whereday and screentime.md have no daily numeric metric yet, so "Away from home" and "Screen
  time" (placeholder ids without `#`) show no data and aren't requested.
- Insights: no backend yet, so the live source returns none.
- Clinics: only Health.md phones the person already connected to the cloud report their clinic
  connections ([clinic-connections.md](clinic-connections.md)); otherwise the page shows "No
  clinics yet".
- Without a sharing name (`GET /api/cloud/profile` returns `null`) the menu shows "You"; it's set
  on Sharing.

| `CloudSource` method                                    | Real backend (owner)                                                                                     |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `viewer()`                                              | Signed-in account, plan, family (ingest: account; sharing: family directory)                             |
| `series({metric, owners, start, end})`                  | `GET /api/cloud/series`, repeated `owner` (null = you), up to 6 (sharing)                                |
| `apps()`                                                | `GET /api/cloud/apps` (ingest, built; same shape, `storage-api.md`)                                      |
| `disconnect(id)`                                        | `POST /api/cloud/connections/:id/disconnect` (ingest, built)                                             |
| `exportData()`, `job(id)`                               | `POST /api/cloud/export`, `GET /api/cloud/jobs/:id` (ingest)                                             |
| `deleteData(selection, {disconnect})`                   | `POST /api/cloud/delete` with `confirm: "delete"`, plus `disconnect: true` when asked (ingest #188)      |
| `deleteAccount()`                                       | `POST /api/cloud/account/delete {confirm:'delete my account'}` (ingest)                                  |
| `shares(owner?)`                                        | `GET /api/cloud/shares[?owner=<ward>]` (sharing, `sharing-api.md`); `owner?` on every share method below |
| `contacts(owner?)`                                      | `GET /api/cloud/contacts` (sharing)                                                                      |
| `saveShare(audience, intent)`                           | `PUT /api/cloud/shares` (sharing)                                                                        |
| `revokeShare(id)`, `stopAllSharing()`                   | `DELETE /api/cloud/shares/:id`, `POST /api/cloud/shares/stop-all` (sharing)                              |
| `createShareInvite(intent)`, `withdrawInvite(id)`       | `POST /api/cloud/shares/invites`, `DELETE /api/cloud/shares/invites/:id` (sharing)                       |
| `sharedWithMe()`, `setHidden(handle, hidden)`           | `GET /api/cloud/shared-with-me`, `PUT …/:handle/hidden` (sharing)                                        |
| `invitePreview(token)`, `acceptInvite(token, body)`     | `GET /api/cloud/invites/:token`, `POST …/accept` (share or family; sharing)                              |
| `family()`, `createFamily(name)`                        | `GET`/`POST /api/cloud/family` (sharing)                                                                 |
| `createFamilyInvite(input)`, `withdrawFamilyInvite(id)` | `POST /api/cloud/family/invites`, `DELETE …/:id` (sharing)                                               |
| `leaveFamily()`, `removeMember(handle)`                 | `POST /api/cloud/family/leave`, `DELETE /api/cloud/family/members/:handle` (sharing)                     |
| `requestConsent({child, purpose, notice_version})`      | `POST /api/cloud/family/consents` (sharing)                                                              |
| `startCardCheck(child)`, `completeCardCheck(session)`   | `POST /api/cloud/family/consents/card-check`, `…/complete` (sharing #44)                                 |
| `accessLog({viewer, assistantsOnly, before, limit})`    | `GET /api/cloud/access-log` (sharing)                                                                    |
| `insights({limit})`                                     | `GET /api/cloud/insights?limit` → `{insights, note}` ([agents.md](agents.md))                            |
| `clinics()`                                             | `GET /api/cloud/clinics` ([clinic-connections.md](clinic-connections.md))                                |

The synthetic sharing source (`dashboard/cloud/synthetic-sharing.js`) returns the same JSON as
`sharing-api.md`, with per-viewer handles and no account ids. It keeps intents like the owner store
and derives each share's grid and effective access with the same core functions
(`core/share-intent.js`), so the grid on the page follows the contract rules.

Rules the pages keep, whatever the source:

- Missing days are gaps, never zero. Averages use known days only.
- A viewer never sees more than the Read API returns for them; the web app does no access checks of
  its own and holds no data beyond the open page.
- Metric ids in the stub (`sleep_duration`, `time_away_from_home`, `screen_time_total`) are
  placeholders until the metric registry names them.

### Clinics

A clinic can pay for a person's Health.md access; their phone then sends a fixed set of data
straight to the clinic's own server every day (Health.md clinic sponsorship v1, revision 2,
"Daily connection"). The data never passes through the cloud. `/dashboard/clinics` shows each
connection read-only: clinic name, On or Paused, and a table with Sends, When, Last sent, Fresh
data on request, Connected since and Paid by, with the note that the phone sends it straight to
the clinic's server and that it is changed or stopped in the Health.md app. With none it shows
"No clinics yet". When present, the page adds "Example Clinic ended its access. Free access ends
Jan 15." (`grace_ends_on`) and a "Back to <clinic>" link (`return_url`, https only).

Data: `GET /api/cloud/clinics`, which Health.md phones fill with `PUT /v1/connection/clinics`
([clinic-connections.md](clinic-connections.md)): connection details only, and only from phones
the person already connected to the cloud. "Delete everything" (all apps, all dates) clears them
too, and its dialog says so; a still-connected phone reports them again on its next change. The
preview shows one fictional clinic (Example Clinic,
`intake.clinic.example`); `?preview=synthetic&clinics=none` shows the empty state and
`&clinics=ending` a paused clinic whose free access ends.

### What each page needs

- **Me:** daily series for one metric per app over 7 days, 30 days, 1 year or all history; the date
  of the first upload; per app the devices and last upload or failure; storage used and included;
  share counts in both directions; the latest two insights.
- **Apps and storage:** the `GET /api/cloud/apps` overview as documented, used as is. The page shows
  `profile_name · schedule` per connection, each `last_failure.reason` with its fix, disconnected
  connections with "What it sent stays here", and the storage bar per app. With `quota_bytes: null`
  (no limit announced) it shows the amount used ("1.2 GB used") with no bar; agent use shows the questions asked this month (`GET /api/cloud/agent/use`), without the
  included number, which is a placeholder; `[AGENT ALLOWANCE]` stays if that call fails.
  Delete offers all data, one app, or either limited to a date range (metric deletion stays on MCP
  and the API; the page has no metric picker). Export and delete poll the job until it finishes.
  A finished export lists its parts (size and files) with a Download link each; the links are
  signed for 15 minutes, so "Get fresh links" reads the job again, and an `expired` export (after
  7 days) offers a new one. "Delete my account" shows `accountDeletionNotice`
  (`core/account-deletion.js`) and asks for "delete my account" typed out, then reports the
  deletion's `state`. The delete dialog shows the owner-approved warnings for a
  date range ("Your apps may send this again…" and "Records without a date… aren't removed by a
  date range…"), and the notice after a delete repeats the job's `notes` (`may_resend`,
  `undated_kept`), so MCP clients and the page say the same thing. When one app is picked and
  it has a connected device, the dialog offers "Also disconnect this app's devices" (checked to
  start): it sends `disconnect: true` (ingest #188), drops "Your apps may send this again" from the
  warnings, and the notice adds how many devices were disconnected (`disconnected_connections`).
  The guardian's delete on Family has no such box (the child-delete route refuses `disconnect`).
  A big delete answers `202` and goes on in the background (ingest): the data is hidden everywhere
  at once, and the Delete data panel shows a line per job, polling `GET /api/cloud/jobs/:id` every
  2 s (every 15 s while it only retries): `queued` "Waiting for an earlier delete to finish…",
  `running` "Deleting… It's already hidden everywhere. You can close this page.", `retrying` "Not
  deleted yet. It stays hidden and we keep trying." with "Try again now" (the same body again,
  which gives the same job), then the usual "Deleted…" notice. `failed` (only when account deletion
  cancels the job) says so; a job a later "delete everything" replaced ends `completed` with
  `reason: replaced_by_all` and says "covered by deleting everything". "All" and an app delete with
  `disconnect` are never refused. An export taken while a delete runs leaves those files out; the
  export line adds "N files still being deleted are left out" from the job's `withheld`. After a reload the page follows the jobs `GET /api/cloud/apps` lists in
  `delete_jobs` (no dates or names: "All your data", "Data in a date range"). A refused fourth
  delete (`429 delete_queue_full`) shows the route's message in the dialog. Family's guardian
  delete shows the same lines ("All of Ava's data: Deleting…"), following the job through
  `GET /api/cloud/family/children/:handle/jobs/:id` (`childJob`); the preview runs "All apps" this
  way: running, retrying, and completed after "Try again now".
- **Sharing:** one page for both directions (owner, 2026-12-27). `GET /api/cloud/shares` and
  `GET /api/cloud/shared-with-me` make one row per person: what they see of yours (`effective`, so
  the family share and a share just for them add up) and what you see of theirs. Picking a person
  (`?person=` opens one) shows both sides: which shares it comes from, with Edit, and their data,
  from `series` for the last 14 days of every chartable metric in a shared category. Missing days
  are gaps, and "Not shared with you" lists what stays off. Below: the family share, open invites
  and your sharing name. "Hide from my view" changes only the viewer's view; the owner isn't told.
  A hidden person keeps their row if they still see something of yours, marked "Hidden"; otherwise
  they sit behind "Show n hidden". Stop all my sharing asks for confirmation first. A guardian's page for
  a child (`?owner=`) has the child's side only.
- **New share:** contacts (family, plus people you share with or who share with you) and "someone
  new, by link". There is no lookup by email (privacy: it would reveal who has an account or is a
  minor). People with no sharing name show as "Someone". The form builds the wire intent; "Edit"
  prefills it from the share's `intent`, `?with=` starts with that person chosen, and an empty selection can only be saved as "Stop
  sharing". The notice names the audience and says their assistants can read it too.
- **Compare:** one `series` call with you plus up to 5 people. Only people who share the measure's
  category can be added. Each person is a strip of dots on one shared scale, with
  their average as a line. Days with no record have no dot; they never drop to zero. The
  canvas's "Source" column (Apple Watch, Pixel Watch) is left out on purpose: device names are
  owner-only, so a viewer never learns which devices someone owns.
- **Share invite:** `/dashboard/invite#<token>`. The token stays in the fragment (out of server logs).
  The page shows who is sharing and which categories, says their assistants can read it too, and
  accepts with `POST …/accept`. A refused or expired invite shows the server's message.
- **Family:** the family's members with role (Organizer, Member, or Child when under the age of
  digital consent) and who controls their data (themselves, or their guardian). With no family,
  the page offers to start one; joining is by invite link only.
  - The organizer invites a member or a child (birth month and country, used only to work out the
    consent age). The page shows the server's message when a child has already reached it.
    Open invites can be withdrawn.
  - Remove (organizer, or a guardian for their child) and Leave confirm first and show the
    server's reason when refused: a child under the consent age can't leave, the organizer
    leaves last, a guardian stays while their children are in the family.
  - A guardian sees a panel per child. When `guardian_consent.required`, it lists the two
    consents the law separates ([child-data-law.md](child-data-law.md), pending a lawyer):
    storing their data (`collection`: without it their apps can't upload) and sharing it
    (`disclosure`: without it nobody, not even the guardian, can widen their sharing). Each shows
    the verified record (date, method, notice version), a pending request, or "Give consent".
    That opens the notice from `GET /api/cloud/family/consent-notice` (the drafted text in
    `core/parental-notice.js`, sharing #53), with `{child}` replaced by the child's name and
    "Draft, pending legal review · version …" under it while its status is
    `draft_pending_legal_review`. It sends `{child, purpose, notice_version}` with the version it
    showed. The page never records consent
    itself: it counts only once the server records a completed verification.
  - Verification is a card check (sharing #44; owner decision): a 0.50 charge (USD, or EUR for an
    EU/EEA child) refunded at once, on Stripe's hosted page. When the guardian's
    `guardian_consent.verification` is `card_check`, the dialog says so before the redirect, then
    calls `POST …/consents/card-check {child}` and goes to its `url`. A pending request offers
    "Finish with a card check". With `unavailable` (no Stripe key) the page says verification
    isn't available yet.
  - On return (`?card_check=<session>&child=`) the page always calls `POST
…/card-check/complete`, which is idempotent (the webhook may have finished it), then drops the
    query: "Verified. The 0.50 charge was refunded." A 409 says nothing was verified and offers to
    try again; a 503 keeps the query so a reload retries. `?card_check=cancelled` says nothing was
    charged.
  - "Withdraw consent" shows for a verified or pending purpose and says what happens before it
    runs (`POST …/consents/withdraw {child, purpose}`): withdrawing sharing stops every share of
    the child's data at once; withdrawing storing stops uploads; nothing is deleted.
  - "Delete Ava's data" (while the child is under the age) opens the same app-and-dates picker
    as Apps and storage and sends `POST /api/cloud/family/children/<handle>/delete
{selection, confirm:'delete'}`; the answer and its notes are those of `/api/cloud/delete`. A
    202 is followed with `GET /api/cloud/family/children/<handle>/jobs/<id>` (ingest).
  - A child under the consent age sees who their guardian is, and that their apps can't upload
    while collection consent is missing.
  - A new invite link also shows as a QR code (drawn in the page with `qrcode`, nothing sent), with
    a note that anyone who scans it can use it.
  - A Storage column shows `storage_bytes` for your own row and your wards' while they are under the
    consent age (sharing-api.md); null shows as "—" ("Not shown" to screen readers), never 0.
  - "Manage Ava's sharing" in the guardian panel opens the ward's sharing (below).
- **Your sharing name:** a panel on Sharing (your own, not a ward's) reads `GET /api/cloud/profile`
  and saves with `PUT {name}` (1–40 characters, trimmed). It says who sees the name and that the
  sign-in name and email never show. The menu re-reads the viewer after a save.
- **A ward's sharing (guardian):** `/dashboard/sharing?owner=<handle>` and `/dashboard/sharing/new?owner=`
  call the same routes with `?owner=` (`sharing-api.md`, "Acting for a child"). The page reads
  the family to name the ward and check that you're their guardian; any other handle shows an
  error, as the routes answer 404. Titles and notices name the ward ("Ava’s sharing", "Share
  Ava’s data"), and on the ward's contact list (their family only) you show as "You".
  - Until `guardian_consent.disclosure` is verified, the ward shares nothing: a panel says so and
    links to the Family page, "Share with someone" is hidden and a new share can't be sent. Stop
    and narrowing edits stay available, as the store allows them. If the server still refuses a
    widening (403, "A guardian’s verified consent is needed…"), the form shows its message.
  - Agents read a ward's sharing with `myselfmd_get_sharing {owner}` (the guardian's assistant
    only, while the ward is under the age); changes hand off to the page.
- **Invite page, family invites:** shows the family and inviter; a child invite states who will be
  their guardian and needs the joiner to confirm it before "Join family" sends
  `{"confirm_role":"child"}`. 409 ("already in a family") is shown as the server sends it.
- **Across apps:** two of your own daily measures (Compare, Against; the same one can't be on
  both sides) over 30 days, 90 days or a year, from two `series` calls. The timeline draws each on
  its own scale with gaps for missing days; "Each night/day" plots one dot per day that has both,
  with a least-squares trend. "What your agent sees here" compares the days above the median of
  one measure with the rest, computed in the page from your own numbers, and says it's a
  pattern, not a diagnosis. Days missing from either app are left out, never zero. Fewer than 6
  days with both and it says so instead. "Ask about this" opens Agents and insights. The canvas's
  "Show the 90 records" is dropped for now (owner, 2026-12-23). The default is sleep
  against "Phone use after 11 pm" (`screentime.late_phone_minutes`, derived on the server from
  screentime.md's phone device-days; owner, 2026-12-23). A day marked `provisional` (the next
  morning's file hasn't arrived) is a hollow dot, with a note. Whereday and screentime.md's total
  have no daily metric on the live source yet, so those pairs show no data there.
- **Who looked at my data:** `GET /api/cloud/access-log` (`viewer`, `assistants_only`,
  `before`, `limit=50`), newest first and grouped by day. Each read names the person or "their
  assistant", how they read it (on the web, through an MCP client, in an app, a scheduled task),
  what they did in counts (read, opened, listed, downloaded), the categories and the dates
  covered. Never values. The person filter lists everyone who can see your data now plus anyone
  in the log. "Show earlier" pages with `next_before`. It is always your own log: the route
  has no `?owner=`, so there is no view for a ward.
- **Daily metric ids:** sleep and steps use the server's daily names `health.sleep_minutes` and
  `health.steps` (sharing-api.md, series): the route picks the Health.md id, dates each night by
  the evening it begins, and returns `unit`; `inPageUnit` in `source.js` converts `s`/`h` to the
  minutes the pages show. `screentime.late_phone_minutes` is derived the same way. Whereday's time
  away needs a home place (owner, 2026-12-25: the most-visited overnight place, which the person
  can change; ingest builds it) and screentime.md has no daily total yet (ingest), so live pages say so
  (`notYet`): Me shows "Not yet" for Whereday, Across apps and Compare list them as "not
  available yet", and Sharing doesn't chart them. The synthetic preview still shows them.
- **No record lists in v1** (owner, 2026-12-25): the dashboard shows charts and summaries only. It
  doesn't call `POST /api/cloud/read` to list individual records; those stay available through
  "Export all my data" and MCP (`myselfmd_read_shared_data`).

### Family beta: Health.md first

The family beta starts with Health.md; Whereday and screentime.md join about a week later (owner,
2026-12-24). `dashboard/cloud/destinations.js` lists which apps can send to myself.md yet; flip an
app when its destination ships. Until then, for a person with nothing stored from an app and no
device connected:

- Me shows "Not connected" and "Whereday joins soon" for its strand, without an empty chart.
- Across apps offers only measures from apps with something stored ("· no data yet" on the
  others), so it opens on sleep against steps. No pair says "Only 0 nights"; it says no nights have
  both numbers.
- Apps and storage says the app can send to myself.md soon and that there's nothing to set up yet,
  instead of telling people to add a destination they can't find.
- Sharing says "no data" beside an empty measure.
- The Family plan no longer promises agent use, since in-app Claude is deferred.

The preview shows this family with the sessionStorage key `myselfmd-cloud-preview-health-only`;
`npm run verify:cloud-web` checks it at both widths.

### Agents and insights backend

`/dashboard/agents` is built against a stub (`dashboard/cloud/synthetic-agents.js`): the preview shows
the canvas's answer to every question, four insights and two assistants. The live source returns
weekly insights from `GET /api/cloud/insights`, sends asks to `POST /api/cloud/agent/ask` and lists
connected assistants from `GET /api/cloud/assistants`. Shapes not yet built
are the page's proposal; the backend may change them, and the page follows.

**All in-app Claude is deferred** (owner, 2026-12-24): weekly insights as well as Ask your data.
Assistants connected over MCP stay in v1. The shell reads `GET /api/cloud/agent/permission` once
per load (`dashboard/cloud/features.js`); `insights_enabled` and `ask_enabled` false or missing
mean off, and while off the route answers `status: not_available`. With both off:

- The menu item and page are **Assistants**: only the MCP address and the connected assistants,
  with disconnect. The page reads neither `GET /api/cloud/insights` (403 `not_available` while off)
  nor the permission.
- Me has no "This week's insights" panel and doesn't read insights.
- New share and its invite page drop "Their myself.md weekly insights can also send what you share
  to Anthropic"; the delete wording drops "and from any insight that cited it" (Apps, Family).
- The preview turns insights on with the sessionStorage key `myselfmd-cloud-preview-insights`, as
  the server's flag would; `npm run verify:cloud-web` checks both states, and `npm run
verify:cloud-live` follows staging's flag (the stubbed permission answers run only while it's
  on).

**Ask your data is postponed** (owner, 2026-12-24). It shows only when `GET
/api/cloud/agent/permission` gives `ask_enabled: true`; false or missing hides the question box, its
examples and the conversation. With no chat, the permission, its off switch and the EU and
"not available" lines move into Weekly insights and speak of weekly insights only. Apps and
storage hides "Agent use this month", and Across apps hides "Ask about this", both from `GET
/api/cloud/agent/use`. The chat code stays for later.

1. **Ask your data (built, postponed; [agents.md](agents.md)):** the page caps a question at 500 characters
   and says each one stands alone (no follow-up context). A refusal (`{error, message}`: 400,
   403, 404, 429, 503) shows its `message` in the conversation. `POST /api/cloud/agent/ask {question}` for the signed-in viewer, reading
   only through the per-viewer Read API (own data plus what is shared with them), so every read of
   someone else's data lands in their access log as `in_app_agent`. Returns (or streams)
   `{paragraphs:string[], items:string[], citations:[{app, label}], caveat}`: `citations` say what
   it read by app ("sleep · 7 nights"), and `caveat` is the "patterns, not diagnosis" line for
   health questions. Agents may only read (no tool that shares, deletes or changes family). Errors:
   429 with a plain message when the month's agent allowance is used up.
2. **Weekly insights (route built, [agents.md](agents.md); and the weekly run too):**
   `GET /api/cloud/insights?limit` returns `{insights: [{id, created_at, text, apps, basis,
people}], note}`, made every Monday. `basis` names the counts and, when it uses someone else's data, whose ("Uses
   Riley's shared sleep · hidden if Riley stops sharing"). Filter each with
   `insightVisibleTo(env, viewer, insight)` on every read (read-api.md), so a stopped share hides
   it at once. Me shows the first two. Both pages show `note` under the list, and a failed
   insights call leaves the rest of Me working.
3. **Connected assistants (built):** `GET /api/cloud/assistants` returns the viewer's OAuth MCP
   clients `{assistants: [{client_id, name, last_used}]}`. The page lists each with "Last connected
   …" (`last_used` is the last connection or renewal, not each read) and says each assistant chose
   its own name. "Disconnect" on each row confirms first and sends `DELETE
/api/cloud/assistants/:client_id` (person only, children included; [agents.md](agents.md)). The
   dialog says the assistant loses access within 5 minutes (its access token runs out) and that what it already read stays with it. A 404 means it was already disconnected,
   so the page reloads the list instead of showing an error.
4. **Privacy lines** (owner decision; full text in `core/privacy.js`, "Insights and Ask your
   data"): when `GET /api/cloud/agent/use` gives `provider: "Anthropic"`, the page says under the
   question box that the question and the data it needs, including what others share, go to
   Anthropic (with a Privacy policy link), and under weekly insights that they are written with
   Claude by Anthropic. With `provider: null` (fixed words, nothing sent) neither shows. The share
   form and its invite-link page always say the other person's insights and answers can send what
   you share to Anthropic, except on a child's share below the age of digital consent, which is
   never sent.
   **Turning it on (built, backend and page):** nothing works until the person agrees
   once. `GET /api/cloud/agent/permission` returns `{allowed, status, provider, version, text:
{title, body[], agree, decline}, …}`. While `status` is `"needs_permission"`, show `text` with
   its two buttons in place of the question box; "agree" sends `POST` with `{allow: true, provider,
version}` from that same read (409: read again and show the new text). When it is on, show an off
   switch that sends `{allow: false}`. Asking without it answers 403 `permission_needed`.
   The page shows `text` as sent, never reworded, with a link to the privacy policy. "Not now" leaves
   a one-line "off" note with a way back; turning it off does the same, and insights already written
   stay. `not_in_region` replaces the question box with "Insights and Ask your data aren’t available
   yet for accounts whose data is stored in the EU."; `not_available` with a line saying they aren't
   available for the account. If the read fails, the question box shows and asking gives the
   server's reason.
5. **Agent allowance** used this month, for Apps and storage: `GET /api/cloud/agent/use` returns
   `{month, questions_used, questions_included, status, provider}` (built). `status` `"not_in_region"`
   means the account's data is stored in the EU, where Ask your data and insights aren't offered yet:
   the page can say so instead of showing the question box (the ask route answers 403 with a
   `message` either way). The page shows the questions used, not
   the included number, which is a placeholder until pricing is set.
6. **MCP:** `myselfmd_list_insights` (built), same route. Asking the in-app agent has no MCP equivalent by
   design: an MCP client is itself the agent and reads the same tools.

## MCP parity

Every web capability maps to an MCP operation or a documented handoff. Share changes, deletion,
family membership and account actions are human-only by contract (an agent credential may only
`read`), so MCP links to the web page for those instead of performing them.

| Web capability                    | MCP                                                                                                      | Status          |
| --------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------- |
| Me: series by range               | `myselfmd_daily_series` (`people: ["me"]`) (sharing)                                                     | Built (sharing) |
| Health explorer (Health.md hosts) | `myselfmd_daily_metrics`, `_day_timeline`, `_notes`, `_patterns`, `_review` ([explorer.md](explorer.md)) | Built           |
| Me, Apps: uploads and storage     | `get_cloud_apps` (ingest)                                                                                | Built           |
| Me: sharing summary               | `myselfmd_get_sharing`, `myselfmd_shared_with_me` (sharing)                                              | Built (sharing) |
| Sharing: what others share        | `myselfmd_shared_with_me`, `myselfmd_read_shared_data` (sharing)                                         | Built (sharing) |
| Compare                           | `myselfmd_daily_series` with up to 6 `people` (sharing)                                                  | Built (sharing) |
| Hide someone from my view         | `myselfmd_set_shared_hidden {person, hidden}` (sharing)                                                  | Built (sharing) |
| Accept a share invite             | Handoff: the person opens the link and accepts while signed in                                           | By contract     |
| Me, Agents: insights              | `myselfmd_list_insights`, off with the page ([agents.md](agents.md))                                     | Deferred        |
| Agents: ask your data             | None by design: an MCP client is the agent, reading the same tools                                       | Deferred        |
| Agents: connected assistants      | `myselfmd_list_assistants` (agents backend)                                                              | Built (agents)  |
| Apps and storage: agent use       | `myselfmd_agent_use`, off with the page                                                                  | Deferred        |
| Sharing grid, contacts            | `myselfmd_get_sharing` (read-only, `manage_url`) (sharing)                                               | Built (sharing) |
| Stop or narrow a share, stop all  | `myselfmd_stop_share`, `myselfmd_narrow_share`, `myselfmd_stop_all_sharing`                              | Built           |
| Create or widen a share           | Handoff: `manage_url` `/dashboard/sharing`                                                               | By contract     |
| Withdraw a sharing invite         | `myselfmd_withdraw_invite`                                                                               | Built           |
| Create invite links               | Handoff: `manage_url` `/dashboard/sharing/new`                                                           | By contract     |
| Family                            | `myselfmd_get_family` (read-only, `manage_url`) (sharing)                                                | Built (sharing) |
| Who looked at my data             | `myselfmd_access_log` (sharing)                                                                          | Built (sharing) |
| Export all my data                | `export_cloud_data`, `get_cloud_job` (ingest)                                                            | Built (ingest)  |
| Disconnect a device               | Handoff: `403 handoff_required` with `manage_url` (ingest)                                               | Built           |
| Delete data, delete account       | Handoff: link to `/dashboard/apps`; owner signs in                                                       | By contract     |
| Leave family, invites, guardian   | Handoff: `manage_url` `/dashboard/family`                                                                | By contract     |
| A ward's sharing (guardian)       | `myselfmd_get_sharing {owner}` (read); changes hand off to `/dashboard/sharing?owner=<handle>`           | Built (sharing) |
| Clinics: daily connections        | `get_cloud_clinics` (read-only); changes are in the Health.md app on the phone                           | Built           |

The sharing tools are listed with their routes in [sharing-api.md](sharing-api.md#mcp). They call
the same routes as these pages, so validation, grants and the access log are the same on both.

## Verification

`npm run verify:cloud-web` builds the dashboard and drives every `/dashboard` route in Chrome at 1440
and 375 px: headings, current menu item, menu closing after navigation, range switching, no
horizontal overflow and no console errors. On Apps and storage it also checks failure wording,
disconnect (cancel and confirm), export, delete by app with date validation, disconnect and
delete (the box, its warning and the notice), a background delete (running, retrying, Try again
now, Deleted) on Apps and on Family, and the typed
account-deletion confirmation. Screenshots go to ignored `.local/cloud-web/`.
It serves the pages with the dashboard's real Content-Security-Policy, so a blocked font or image
fails it, and it starts signed out: the sign-in screen, then the preview.

`npm run dashboard:preview` builds the dashboard and serves it on `http://127.0.0.1:4317`
(`PORT`, `HOST` to change) with the server's Content-Security-Policy and no API, for looking at the
synthetic preview: open `/dashboard?preview=synthetic`. Recorded Argent e2e tests for Clinics run
on it (`.argent/e2e/cloud-clinics-*.yaml`, on port 4318):
`argent e2e run <name> --platform chromium --device <chromium id>`. The phone-width test needs a
Chrome window booted at `--window-size=500,1000`; its script sets a 390 × 844 viewport.

`npm run verify:cloud-live` checks the live source on a Worker read-only: it serves this checkout's
pages on the Worker's origin, signs in as the reviewer, opens every page at 1440 and 375 px and
fails on a failed `/api/cloud` call, a console error, an error on the page or an overflow. Set
`CLOUD_LIVE_ORIGIN` (staging, synthetic data only) and `CLOUD_LIVE_REVIEWER` (a JSON file with
the reviewer's `password`, never printed). Screenshots go to ignored `.local/cloud-live/`.
With `CLOUD_LIVE_EXPORT=1` it also exports from Apps and storage (the Worker keeps the zip 7 days),
waits for it and checks the first part's link returns a zip, printing counts only. It never
deletes the account (the reviewer is shared). It opens the delete dialog, checks the disconnect box
shows for each stored app with a connected device (and starts checked) and for no other, then
cancels, then deletes once more against a stubbed `202` and job (answered in the browser, with an
abort underneath and an empty 1990 day picked), and follows it to "Deleted". It checks
`GET /api/cloud/apps` lists `delete_jobs`. It deletes and disconnects nothing.

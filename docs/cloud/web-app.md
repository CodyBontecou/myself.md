# myself.md Cloud: web app

Status: in progress on the `cloud` branch (2026-12-22). Owner: the web workstream. Design: the web
canvas (Me, Across apps, Agents and insights, Shared with me, Compare, Sharing, New share, Family,
Who looked at my data, Apps and storage) and the myself.md Cloud design doc.

## Routes

The web app is part of the existing dashboard single-page app (`dashboard/cloud/`), mounted under
`/cloud`. The Worker serves `dashboard/dist/index.html` for each route listed in
`server/dashboard-assets.js`; client-side links switch pages without a reload.

| Path                 | Page                  | State       |
| -------------------- | --------------------- | ----------- |
| `/cloud`             | Me                    | Built       |
| `/cloud/across`      | Across apps           | Placeholder |
| `/cloud/agents`      | Agents and insights   | Placeholder |
| `/cloud/shared`      | Shared with me        | Placeholder |
| `/cloud/compare`     | Compare               | Placeholder |
| `/cloud/sharing`     | Sharing               | Placeholder |
| `/cloud/sharing/new` | New share             | Placeholder |
| `/cloud/family`      | Family                | Placeholder |
| `/cloud/access`      | Who looked at my data | Placeholder |
| `/cloud/apps`        | Apps and storage      | Placeholder |

The side menu groups pages as Your data, People and Account. Below 768 px it collapses behind a
Menu button. Placeholders such as `[INCLUDED STORAGE]` stay as written until pricing is set.
"See myself.md Plus" appears only on the web.

## Data source

Pages read only through one `CloudSource` (`dashboard/cloud/source.js`). Today the only
implementation is `createSyntheticSource()`, the canvas family (Jordan, Riley, Sam 15, Ava 9,
Casey, Morgan) with deterministic made-up values, and every page shows "Preview with synthetic
data". When the sibling APIs land, a live source replaces it behind the same interface; the pages
don't change.

| `CloudSource` method                  | Real backend (owner)                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| `viewer()`                            | Signed-in account, plan, family (ingest: account; sharing: family directory) |
| `series({owner, metric, start, end})` | Read API, per viewer, daily values (sharing: `docs/cloud/read-api.md`)       |
| `uploads()`                           | `GET /api/cloud/apps` and plan/storage (ingest: `docs/cloud/storage-api.md`) |
| `sharesOut()`                         | Owner's `healthmd.data_share` list (sharing)                                 |
| `sharedWithMe()`                      | Owners who share with this viewer, categories only (sharing)                 |
| `insights({limit})`                   | Weekly insights store (agents backend, not started)                          |

Rules the pages keep, whatever the source:

- Missing days are gaps, never zero. Averages use known days only.
- A viewer never sees more than the Read API returns for them; the web app does no access checks of
  its own and holds no data beyond the open page.
- Metric ids in the stub (`sleep_duration`, `time_away_from_home`, `screen_time_total`) are
  placeholders until the metric registry names them.

### What each page needs

- **Me:** daily series for one metric per app over 7 days, 30 days, 1 year or all history; the date
  of the first upload; per app the devices and last upload or failure; storage used and included;
  share counts in both directions; the latest two insights.
- **Apps and storage:** per app the storage bytes and connections (device, automation summary,
  last upload, last failure with reason), disconnect, plan and quota, export, delete by app, dates
  or metrics, account deletion. Ingest has proposed this shape for `docs/cloud/storage-api.md`.
- **Sharing, New share, Shared with me, Compare, Family, Who looked at my data:** to be listed with
  their PRs, from the sharing workstream's Read API and share management routes.

### Agents and insights backend (not started)

The page will be built against a stub. It needs:

1. Chat: a Worker endpoint that streams a Claude reply for the signed-in viewer, using the per-viewer
   agent-data tools, with each answer's cited records (kind and count) and a "not medical advice"
   label.
2. Weekly insights: a list per viewer with text, apps used, basis ("9 of 30 nights · 18 records
   cited"), the owners whose data it used, and visibility recomputed per the contract (a finding is
   hidden when any cited record is no longer readable).
3. Connected assistants: the viewer's OAuth MCP clients with last use, and a connect link to
   `myself.md/mcp`.
4. Agent allowance used this month, for Apps and storage.

## MCP parity

Every web capability maps to an MCP operation or a documented handoff. Share changes, deletion,
family membership and account actions are human-only by contract (an agent credential may only
`read`), so MCP links to the web page for those instead of performing them.

| Web capability                   | MCP                                                         | Status            |
| -------------------------------- | ----------------------------------------------------------- | ----------------- |
| Me: series by range              | Agent-data record/catalog tools with owner filter (sharing) | Planned (sharing) |
| Me: uploads and storage          | Apps/storage read tool (ingest)                             | Planned (ingest)  |
| Me: sharing summary              | `myselfmd_shared_with_me` and owner share list (sharing)    | Planned (sharing) |
| Me: insights                     | Insights read tool (agents)                                 | Not started       |
| Create, change or stop a share   | Handoff: link to `/cloud/sharing`; owner signs in           | By contract       |
| Export all my data               | Export tool (ingest)                                        | Planned (ingest)  |
| Delete data, disconnect a device | Handoff: link to `/cloud/apps`; owner signs in              | By contract       |
| Leave family, invites, guardian  | Handoff: link to `/cloud/family`; owner signs in            | By contract       |

## Verification

`npm run verify:cloud-web` builds the dashboard and drives every `/cloud` route in Chrome at 1440
and 375 px: headings, current menu item, menu closing after navigation, range switching, no
horizontal overflow and no console errors. Screenshots go to ignored `.local/cloud-web/`.

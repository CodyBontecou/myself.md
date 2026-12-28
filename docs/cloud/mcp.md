# myself.md Cloud over MCP

Owner: the agents workstream. People bring their own assistant (Claude, ChatGPT and others) by
connecting it at `/mcp` and signing in with OAuth, scope `myselfmd`. This page lists every Cloud
tool, the route behind it and what is left to the website. Tools call the same routes as the
pages, as an **agent**, so checks, handles and the access log are one code path.

**Who may call them:** the person's own assistant. An assistant of a child below the age of digital
consent reads no data: lists are empty, or the call is refused. Everything another person shares is
read through `readAs` in the owner's store and appears in their "Who looked at my data".

## The ChatGPT connection

`/mcp/chatgpt` is a separate, narrower OAuth resource: neither connection takes the other's tokens,
and its tokens don't open the API. It has every read below except `get_cloud_job`, plus
`myselfmd_set_shared_hidden`. Left out: `export_cloud_data` and `get_cloud_job`, whose links download
everything the person stored, and the four tools that share less, because that connection changes no permissions. The list is `chatgptToolNames` in `server/chatgpt-tools.js`.

## Read

| Tool                                                               | Route                           | Notes                                                                                                               |
| ------------------------------------------------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `myselfmd_read_shared_data {person?, query}`                       | `POST /api/cloud/read`          | Own data, or a person's. Start with `{"operation":{"type":"catalog"}}`, then `records`. Unknown fields are refused. |
| `myselfmd_daily_series {metric, start, end, people}`               | `GET /api/cloud/series`         | One number a day, up to 6 people.                                                                                   |
| `myselfmd_shared_with_me {}`                                       | `GET /api/cloud/shared-with-me` | Who shares with the person, what and until when.                                                                    |
| `myselfmd_list_contacts {}`                                        | `GET /api/cloud/contacts`       | Whom they can share with. No `owner`: a ward's contacts are for the guardian on the web.                            |
| `myselfmd_get_sharing {owner?}`                                    | `GET /api/cloud/shares`         | What the person shares. `owner`: a ward's, for the guardian's assistant.                                            |
| `myselfmd_get_family {}`                                           | `GET /api/cloud/family`         | Members, roles, guardians, open invites, consent notice.                                                            |
| `myselfmd_access_log {person?, assistants_only?, limit?, before?}` | `GET /api/cloud/access-log`     | The person's own log only. Counts and dates, never values.                                                          |
| `myselfmd_list_assistants {}`                                      | `GET /api/cloud/assistants`     | Assistants the person connected.                                                                                    |
| `myselfmd_daily_metrics {metrics?, start, end}`                    | `GET /api/cloud/daily`          | Health.md hosts only, like the four below ([explorer.md](explorer.md)). Every metric by day.                        |
| `myselfmd_day_timeline {date}`                                     | `GET /api/cloud/day`            | One day, 6 am to 9 am the next morning.                                                                             |
| `myselfmd_notes {start?, end?}`                                    | `GET /api/cloud/notes`          | The person's own day notes. Writing is on the web.                                                                  |
| `myselfmd_patterns {today?}`                                       | `GET /api/cloud/patterns`       | What went together in 8 weeks.                                                                                      |
| `myselfmd_review {period, today?}`                                 | `GET /api/cloud/review`         | A week, month or year as Markdown.                                                                                  |
| `get_cloud_apps {}`                                                | `GET /api/cloud/apps`           | Apps, devices, storage, plan.                                                                                       |
| `get_cloud_job {job_id}`                                           | `GET /api/cloud/jobs/:id`       | An export or delete, with download links.                                                                           |

## Change

Nothing here gives anyone more access. The last four share less (owner decision, 24 December 2026): the
person's own shares only, never a ward's, and never for a child's assistant. The store compares a
narrower share with the one stored at that moment, so an old request can't widen it.

| Tool                                                                                    | Route                                      | Notes                                                                               |
| --------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------- |
| `myselfmd_set_shared_hidden {person, hidden}`                                           | `PUT /api/cloud/shared-with-me/:id/hidden` | Changes only the person's own view.                                                 |
| `export_cloud_data {}`                                                                  | `POST /api/cloud/export`                   | The person's own data.                                                              |
| `myselfmd_stop_share {share_id}`                                                        | `DELETE /api/cloud/shares/:id`             | An unknown id answers the list unchanged.                                           |
| `myselfmd_narrow_share {audience, what, sensitive, from, until, detail, bulk_download}` | `PUT /api/cloud/shares`                    | The whole new choice, every field required. Wider in any field: `handoff_required`. |
| `myselfmd_withdraw_invite {invite_id}`                                                  | `DELETE /api/cloud/shares/invites/:id`     | Sharing invites only.                                                               |
| `myselfmd_stop_all_sharing {confirm}`                                                   | `POST /api/cloud/shares/stop-all`          | `confirm: "stop"`. Withdraws open invites too.                                      |

## Deferred with weekly insights

`myselfmd_list_insights`, `myselfmd_get_insight`, `myselfmd_agent_permission`,
`myselfmd_turn_off_agent` and `myselfmd_agent_use` exist in code but aren't registered on either
connection until a later release ([agents.md](agents.md)).

## Left to the website

These answer an assistant with 403 `handoff_required` and a `manage_url` to give the person.

| Action                                                                                          | Page                 |
| ----------------------------------------------------------------------------------------------- | -------------------- |
| Create or widen a share; invite links; the sharing name; a ward's sharing                       | `/dashboard/sharing` |
| Start or leave a family, invites, remove a member, guardian consent, card check, a child's data | `/dashboard/family`  |
| Disconnect a device, delete data, delete the account                                            | `/dashboard/apps`    |
| Disconnect an assistant                                                                         | `/dashboard/agents`  |

Accepting an invite is on the invite's own page.

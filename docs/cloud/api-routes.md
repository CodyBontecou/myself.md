# API routes

Every route the Worker serves under `/v1/` and `/api/cloud/`, with who may call it and where it is
documented. `npm run verify:api-routes` (in CI) keeps this table, the code and the docs in step:

1. Every path the code matches (`worker/**`, `server/application.js`) has a row here, and every
   row's path is matched by the code.
2. Each row's document names the route as `METHOD /path` on one line (path parameters may be
   spelled `:name` or `<name>`).
3. Every `METHOD /path` under `/v1/` or `/api/cloud/` that a document in `docs/` names is a row
   here, so no document describes a route that doesn't exist.

The public site's routes (`server/public-discovery.js`, its own OpenAPI) and the hosted QA Worker
(`worker/cloud-qa.js`) are outside this list.

## Errors

Every error answer (status 400 or above) under `/api/cloud/` has one shape:

```json
{ "error": "not_found", "message": "Not found.", "retry_after": 30 }
```

- `error` is a code (`^[a-z][a-z0-9_]*$`) a client can branch on. `message` is an English
  sentence for a person. `retry_after` (seconds) is there when the answer has a `Retry-After`
  header, mostly 429 and 503.
- Other fields a route adds stay, e.g. `manage_url` with `handoff_required`.
- Common codes: `invalid_request` (400), `unauthorized` (401), `forbidden` and `handoff_required`
  (403), `not_found` (404), `method_not_allowed` (405), `conflict` (409), `gone` (410),
  `payload_too_large` (413), `unsupported_media_type` (415), `rate_limited`, `delete_queue_full` and
  `quota_exceeded` (429), `unavailable` (503). A route's own document names its other codes.
- The Worker applies the shape at the boundary (`worker/cloud/error-shape.js`), so a route that
  answers a bare sentence still reaches the client as code plus message.
- The `before Cloud` rows keep the hosted service's shape, which shipped phone apps read. `/v1/`
  routes already answer `{"error": code, "message": text}` ([app-api.md](app-api.md)).

`npm run verify:error-shape` checks the shaping and the paths it leaves alone;
`npm run verify:cloud-app-api` checks real answers from the routes in local workerd.

Callers: **app** = an app's upload credential (or, for `POST /v1/connections`, its sign-in token);
**person** = the web app (a `myselfmd-dashboard` token); **agent** = an assistant's MCP token
(reads only, unless the row says otherwise); **link** = a signed, expiring URL; **ops** / **stripe** / **test** = a shared
secret, Stripe's signature, or local test runs only; **before Cloud** = the hosted service that
Cloud replaces.

| Method | Path                                                 | Caller                   | Documented in               |
| ------ | ---------------------------------------------------- | ------------------------ | --------------------------- |
| POST   | /v1/connections                                      | app                      | cloud/app-api.md            |
| POST   | /v1/ingest                                           | app                      | cloud/app-api.md            |
| POST   | /v1/ingest/known                                     | app                      | cloud/app-api.md            |
| GET    | /v1/connection                                       | app                      | cloud/app-api.md            |
| PUT    | /v1/connection/purchase                              | app                      | cloud/app-api.md            |
| PUT    | /v1/connection/clinics                               | app                      | cloud/app-api.md            |
| DELETE | /v1/connection                                       | app                      | cloud/app-api.md            |
| POST   | /v1/ops/store-sweep                                  | ops                      | cloud/series-index.md       |
| POST   | /v1/test/owner-index                                 | test                     | cloud/read-api.md           |
| POST   | /v1/test/legacy-account                              | test                     | cloud/storage-api.md        |
| GET    | /api/cloud/apps                                      | person, agent            | cloud/storage-api.md        |
| GET    | /api/cloud/clinics                                   | person, agent            | cloud/clinic-connections.md |
| POST   | /api/cloud/connections/:id/disconnect                | person                   | cloud/storage-api.md        |
| POST   | /api/cloud/delete                                    | person                   | cloud/storage-api.md        |
| POST   | /api/cloud/account/delete                            | person                   | cloud/storage-api.md        |
| POST   | /api/cloud/export                                    | person, agent            | cloud/storage-api.md        |
| GET    | /api/cloud/jobs/:id                                  | person, agent            | cloud/storage-api.md        |
| GET    | /api/cloud/exports/:region/:account/:job/part-:n.zip | link                     | cloud/storage-api.md        |
| GET    | /api/cloud/assistants                                | person, agent            | cloud/agents.md             |
| DELETE | /api/cloud/assistants/:client_id                     | person                   | cloud/agents.md             |
| GET    | /api/cloud/agent/use                                 | person, agent            | cloud/agents.md             |
| GET    | /api/cloud/agent/permission                          | person, agent            | cloud/agents.md             |
| POST   | /api/cloud/agent/permission                          | person, agent (off only) | cloud/agents.md             |
| POST   | /api/cloud/agent/ask                                 | person                   | cloud/agents.md             |
| GET    | /api/cloud/insights                                  | person, agent            | cloud/agents.md             |
| GET    | /api/cloud/insights/:id                              | person, agent            | cloud/agents.md             |
| POST   | /api/cloud/insights/run                              | test                     | cloud/agents.md             |
| GET    | /api/cloud/profile                                   | person, agent            | cloud/sharing-api.md        |
| PUT    | /api/cloud/profile                                   | person                   | cloud/sharing-api.md        |
| GET    | /api/cloud/contacts                                  | person, agent            | cloud/sharing-api.md        |
| GET    | /api/cloud/shares                                    | person, agent            | cloud/sharing-api.md        |
| PUT    | /api/cloud/shares                                    | person, agent            | cloud/sharing-api.md        |
| DELETE | /api/cloud/shares/:id                                | person, agent            | cloud/sharing-api.md        |
| POST   | /api/cloud/shares/stop-all                           | person, agent            | cloud/sharing-api.md        |
| POST   | /api/cloud/shares/invites                            | person                   | cloud/sharing-api.md        |
| DELETE | /api/cloud/shares/invites/:id                        | person, agent            | cloud/sharing-api.md        |
| GET    | /api/cloud/invites/:token                            | person                   | cloud/sharing-api.md        |
| POST   | /api/cloud/invites/:token/accept                     | person                   | cloud/sharing-api.md        |
| GET    | /api/cloud/shared-with-me                            | person, agent            | cloud/sharing-api.md        |
| PUT    | /api/cloud/shared-with-me/:handle/hidden             | person, agent            | cloud/sharing-api.md        |
| POST   | /api/cloud/read                                      | person, agent            | cloud/sharing-api.md        |
| GET    | /api/cloud/series                                    | person, agent            | cloud/sharing-api.md        |
| GET    | /api/cloud/daily                                     | person, agent            | cloud/explorer.md           |
| GET    | /api/cloud/day                                       | person, agent            | cloud/explorer.md           |
| GET    | /api/cloud/patterns                                  | person, agent            | cloud/explorer.md           |
| GET    | /api/cloud/review                                    | person, agent            | cloud/explorer.md           |
| GET    | /api/cloud/notes                                     | person, agent            | cloud/explorer.md           |
| PUT    | /api/cloud/notes/:date                               | person                   | cloud/explorer.md           |
| DELETE | /api/cloud/notes/:date                               | person                   | cloud/explorer.md           |
| PUT    | /api/cloud/pins                                      | person                   | cloud/explorer.md           |
| GET    | /api/cloud/access-log                                | person, agent            | cloud/sharing-api.md        |
| GET    | /api/cloud/family                                    | person, agent            | cloud/sharing-api.md        |
| POST   | /api/cloud/family                                    | person                   | cloud/sharing-api.md        |
| GET    | /api/cloud/family/consent-notice                     | person, agent            | cloud/sharing-api.md        |
| POST   | /api/cloud/family/invites                            | person                   | cloud/sharing-api.md        |
| DELETE | /api/cloud/family/invites/:id                        | person                   | cloud/sharing-api.md        |
| POST   | /api/cloud/family/leave                              | person                   | cloud/sharing-api.md        |
| DELETE | /api/cloud/family/members/:handle                    | person                   | cloud/sharing-api.md        |
| POST   | /api/cloud/family/consents                           | person                   | cloud/sharing-api.md        |
| POST   | /api/cloud/family/consents/card-check                | person                   | cloud/sharing-api.md        |
| POST   | /api/cloud/family/consents/card-check/complete       | person                   | cloud/sharing-api.md        |
| POST   | /api/cloud/family/consents/withdraw                  | person                   | cloud/sharing-api.md        |
| POST   | /api/cloud/family/children/:handle/delete            | person                   | cloud/sharing-api.md        |
| GET    | /api/cloud/family/children/:handle/jobs/:id          | person                   | cloud/sharing-api.md        |
| POST   | /api/cloud/stripe/webhook                            | stripe                   | cloud/sharing-api.md        |
| GET    | /api/cloud/status                                    | before Cloud             | cloud-service.md            |
| GET    | /api/cloud/purchase-account                          | before Cloud             | cloud-service.md            |
| POST   | /api/cloud/subscription                              | before Cloud             | cloud-service.md            |
| POST   | /api/cloud/credential                                | before Cloud             | cloud-service.md            |
| POST   | /api/cloud/credential/renew                          | before Cloud             | cloud-service.md            |
| POST   | /api/cloud/access                                    | before Cloud             | cloud-service.md            |
| PUT    | /api/cloud/access                                    | before Cloud             | cloud-service.md            |
| GET    | /api/cloud/exports                                   | before Cloud             | cloud-service.md            |
| DELETE | /api/cloud/exports/:id                               | before Cloud             | cloud-service.md            |
| POST   | /api/cloud/uploads                                   | before Cloud             | cloud-service.md            |
| PUT    | /api/cloud/uploads/:id                               | before Cloud             | cloud-service.md            |

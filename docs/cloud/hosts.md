# Two hostnames on one Worker

Phase 1 of the plan "Health.md Cloud: move to cloud.healthmd.app" (owner, 2026-12-25). The
production Worker will answer on `myself.md` and `cloud.healthmd.app`, one account per person.
This page covers the host table and links (B2). Sign-in per host is B3
([two-host-sign-in.md](two-host-sign-in.md)).

## The host table (`server/hosts.js`)

| Field       | First host     | `PUBLIC_URL_ALIASES` | `HOSTS` entries                       |
| ----------- | -------------- | -------------------- | ------------------------------------- |
| `origin`    | `PUBLIC_URL`   | each alias           | `<brand> <origin>`, comma-separated   |
| `issuer`    | `OAUTH_ISSUER` | `OAUTH_ISSUER`       | `<origin>` + the realm path           |
| `brand`     | `myselfmd`     | `myselfmd`           | `myselfmd` or `healthmd`              |
| `analytics` | on             | on                   | on for `myselfmd`, off for `healthmd` |

Production will have `"HOSTS": "healthmd https://cloud.healthmd.app"`. Until B3 and B7, it's empty,
and nothing changes on myself.md. A malformed entry is left out (verify:cloud-staging fails on one).

## Links follow the request's host

`worker/index.js` and the account Durable Object pass the request's host down as `LINK_ORIGIN`
(`withLinkOrigin`); `linkOrigin(env)` reads it. These use it:

- `manage_url` handoffs (sharing, family, apps, assistants, the agent permission), the app API's
  `fix_url` and `open_url`, invite links, the export download links, the Stripe return page, the
  claim link and the deletion status link;
- the 401 `WWW-Authenticate` `resource_metadata` (Worker and account object);
- the sign-in form's Origin check (a form on one host can't post to the other);
- MCP tool descriptions that name a page.

Still on the first host on purpose: the store notification address registered with Apple and
Google, the operator's analytics page, and, until B3, token audiences, sign-in resources, the
sign-in callback and the issuer in discovery.

## Production checks use the host list

`productionHostnames` is `myself.md` and `cloud.healthmd.app`, a subdomain included.
`namesProductionHost(env)` is true when `PUBLIC_URL`, an alias, a `HOSTS` origin or the issuer is
one of them. These refuse whatever the flags say:

- test purchases and the test history window (`worker/cloud/test-purchases.js`);
- synthetic testers and the raised sign-in limit (same file);
- the model (`worker/cloud/model.js`);
- the staging isolation check (`scripts/staging.js check`): no production host in any staging name.
  The owner-approved second staging host, `staging-cloud.healthmd.app`, is a sibling of
  `cloud.healthmd.app`, not a subdomain, so it passes. Staging still has no routes until B6.

## No usage analytics on cloud.healthmd.app

Owner, 2026-12-26. On a host with `analytics` off, `POST /api/analytics/anonymous` and
`POST /api/analytics/events` answer `{"enabled":false}` and record nothing.
`deploy/cloudflare/analytics-exclusions-healthmd.json` is the healthmd.app zone's rule that keeps
Cloudflare Web Analytics off `cloud.healthmd.app` and `staging-cloud.healthmd.app`. **Owner step
(phase 3):** add it to that zone's Configuration Rules. verify:cloud-staging fails if a production host
has no exclusion rule. The dashboard's script and CSP still allow the beacon; B5 removes it per host.

## The `https://myself.md` literals

`scripts/host-literals.js` sorts every line with the literal in `core/`, `server/`, `dashboard/`
and `worker/` (160 lines in 37 files on 2026-12-26): 144 stay myself.md (its public site, guides,
blog, SEO ids, the myself.md app, ChatGPT catalog widgets) and 16 lines in 6 files are per host. These
are the MCP server's website and icon, the ChatGPT instructions, the Cloud preview's sample invite
links and the app clients SQL. They change with B3 and B5. `npm run verify:hosts` fails when a file
gains or loses one.

## Checks

`npm run verify:hosts` (about 6 s): a local Worker as `127.0.0.1` and `cloud.test`. It checks the
401 header, `manage_url` from the apps and sharing routes on each host, and analytics off on the
Health.md host and on for the first host. `npm run verify:cloud-staging` covers the host list.

# Two hostnames on one Worker

Phase 1 of the plan "Health.md Cloud: move to cloud.healthmd.app" (owner, 2026-12-25). The
production Worker will answer on `myself.md` and `cloud.healthmd.app`, one account per person.
This page covers the host table and links (B2) and sign-in per host (B3). The sign-in spike and
its measurements are in [two-host-sign-in.md](two-host-sign-in.md) (B1).

## The host table (`server/hosts.js`)

| Field       | First host     | `PUBLIC_URL_ALIASES` | `HOSTS` entries                       |
| ----------- | -------------- | -------------------- | ------------------------------------- |
| `origin`    | `PUBLIC_URL`   | each alias           | `<brand> <origin>`, comma-separated   |
| `issuer`    | `OAUTH_ISSUER` | `OAUTH_ISSUER`       | `<origin>` + the realm path           |
| `brand`     | `myselfmd`     | `myselfmd`           | `myselfmd` or `healthmd`              |
| `analytics` | on             | on                   | on for `myselfmd`, off for `healthmd` |

Production will have `"HOSTS": "healthmd https://cloud.healthmd.app"`. Until B7, it's empty,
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
Google, and the operator's analytics page. Sign-in follows the host too (next section).

## Sign-in

Each host has its own sign-in server (`worker/identity.js` `identity(env, host)`, option A of the
spike): its issuer `https://<host>/auth/realms/myselfmd`, its resources `/mcp`, `/mcp/chatgpt` and
`/v1`, its provider callbacks and its login and consent pages. Both read the same identity
database and signing keys, so a person is one account (`ACCOUNT_NAMESPACE|sub`) on both. `/config`,
`/dashboard/config`, `/.well-known/oauth-protected-resource` and discovery name the request's host.

**Paired rule** (owner, 2026-12-26): on host H, only H's issuer and H's resources.

- Tokens: `tokenCheck(env, host, path)` is what MCP (`worker/index.js`), the app API
  (`worker/cloud/routes.js`) and the account object (`server/application.js`) verify: H's issuer
  and H's audience (aliases of the first host count as the first host).
- Sign-in routes refuse another host's `resource` with `invalid_target`: authorize, the login and
  consent forms, the provider shortcut, native sign-in and the token endpoint.
- The token endpoint reads the resources a code or refresh token was issued for before redeeming
  it, so one from the other host is refused without being spent or rotated (`grantResources`).
  Behind that, `onlyForHost` drops any answer whose access token isn't H's own and deletes the
  refresh token that came with it.

The spike showed why: the sign-in server checks resources against database rows shared by both
hosts, so without these checks a myself.md code or refresh token redeemed on cloud.healthmd.app came
back as a token mixing both hosts.

**Providers.** Google uses the same client on both hosts, with a second callback. GitHub and Apple
web sign-in on cloud.healthmd.app use Health.md's own GitHub app and Apple Services ID (owner,
2026-12-25), from the optional secrets `HEALTHMD_GITHUB_AUTH_CLIENT_ID`,
`HEALTHMD_GITHUB_AUTH_CLIENT_SECRET` and `HEALTHMD_APPLE_AUTH_CLIENT_ID` (same team, key and
private key as `APPLE_AUTH_*`). Until they're set, the cloud login page offers only the providers
it has a client for; the phone's native Apple sign-in doesn't need a Services ID. Deleting an
account revokes a web Apple grant with myself.md's Services ID, then Health.md's.

**Client rows** (`server/host-clients.js`, `worker/migrations/host-cloud-healthmd.sql`): the host's
three resources, `healthmd-phone` on its `/v1`, and the web dashboard's callback, sign-out page and
`/mcp` on it. Whereday and screentime.md stay on myself.md. `beta-release.js schema` applies them to
production once production `HOSTS` lists the host (B7); `staging.js` does for staging's `HOSTS`.
Not applied anywhere yet.

### Owner console steps

1. Google Cloud console, the existing OAuth web client: add the authorized redirect URI
   `https://cloud.healthmd.app/auth/realms/myselfmd/broker/google/endpoint` (and
   `https://staging-cloud.healthmd.app/...` only if staging gets real Google sign-in; it has none now).
2. GitHub: a new OAuth app "Health.md", homepage `https://cloud.healthmd.app`, callback
   `https://cloud.healthmd.app/auth/realms/myselfmd/broker/github/endpoint`. Store its id and a
   secret as `HEALTHMD_GITHUB_AUTH_CLIENT_ID` and `HEALTHMD_GITHUB_AUTH_CLIENT_SECRET`.
3. Apple Developer, the same team: a new Services ID named "Health.md" with Sign in with Apple on,
   primary App ID as for myself.md's Services ID, domain `cloud.healthmd.app`, return URL
   `https://cloud.healthmd.app/auth/realms/myselfmd/broker/apple/endpoint`. Store the identifier as
   `HEALTHMD_APPLE_AUTH_CLIENT_ID`. The existing key (`APPLE_AUTH_KEY_ID`) signs for it if that key
   has Sign in with Apple enabled for the primary App ID; otherwise add it to the key.
4. With B7: set production `HOSTS`, add the route, then `beta-release.js schema`.

### A fresh database's first signing key

The sign-in server makes its signing key on the first request that needs one. On an empty identity
database, two concurrent first requests can each make one (seen in the spike). Both keys are
published and stay valid, and the Worker's verifier refetches the key set once on an unknown key
id, so nothing fails; but a check that compares key sets fetched in parallel sees different sets.
Production and staging have their keys already. On a fresh database (a rehearsal, a local fixture),
send one `GET /auth/realms/myselfmd/protocol/openid-connect/certs` before anything concurrent.

## Production checks use the host list

`productionHostnames` is `myself.md` and `cloud.healthmd.app`, a subdomain included.
`namesProductionHost(env)` is true when `PUBLIC_URL`, an alias, a `HOSTS` origin or the issuer is
one of them. These refuse whatever the flags say:

- test purchases and the test history window (`worker/cloud/test-purchases.js`);
- synthetic testers and the raised sign-in limit (same file);
- the model (`worker/cloud/model.js`);
- the staging isolation check (`scripts/staging.js check`): no production host in any staging name.
  The owner-approved second staging host, `staging-cloud.healthmd.app`, is a sibling of
  `cloud.healthmd.app`, not a subdomain, so it passes. Staging serves it as a custom domain (B6;
  staging.md, "The second host").

## No usage analytics on cloud.healthmd.app

Owner, 2026-12-26. On a host with `analytics` off, `POST /api/analytics/anonymous` and
`POST /api/analytics/events` answer `{"enabled":false}` and record nothing.
`deploy/cloudflare/analytics-exclusions-healthmd.json` is the healthmd.app zone's rule that keeps
Cloudflare Web Analytics off `cloud.healthmd.app` and `staging-cloud.healthmd.app`. **Owner step
(phase 3):** add it to that zone's Configuration Rules. verify:cloud-staging fails if a production host
has no exclusion rule. The web app's CSP on such a host also leaves out the Cloudflare beacon, so it
can't load even if the zone injects it (B5).

Owner, 2026-12-27: nothing about analytics shows there either. The web app's account menu has no
Analytics preferences or Product analytics, and `dashboard/analytics.js` stays off on any page
with `data-brand` (no consent prompt, no event sent). `/operator/*` and the other
`/api/analytics/*` routes (preferences, access, report) answer 404 there: the operator report is
myself.md's product analytics, and none are recorded on this host. Checked by verify:cloud-web
(signed-in operator fixture), verify:hosts and the Argent e2e `cloud-healthmd-only`.

## Brand per host

`core/brands.js` holds what a host calls itself, chosen by the host's `brand`. myself.md's words and
links are unchanged (checked by `verify:hosts`, and its ChatGPT text is byte-for-byte the same).
On a `healthmd` host:

| Where                                                                                                          | What changes                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sign-in, consent, error and sign-out pages; Connected logins (`worker/identity.js`, `server/account-links.js`) | name "Health.md" in titles, headings and text; "Back to Health.md" goes to `https://healthmd.app`; consent links `https://healthmd.app/privacy-policy.html`; no "Return to app" link (that screen is in the myself.md app only)                                                                                                                                                                                    |
| The web app (`/dashboard`, and `/login` where the apps sign in)                                                | the Worker marks the page `data-brand="healthmd"` and titles it "Health.md Cloud"; `dashboard/cloud/brand.js` reads it, so the menu, sign-in screen, page titles and running text say Health.md / Health.md Cloud                                                                                                                                                                                                  |
| MCP server (`server/application.js`)                                                                           | name and title "Health.md", website `https://healthmd.app`, icon `https://healthmd.app/assets/app-icon/icon_192x192.png`                                                                                                                                                                                                                                                                                           |
| MCP tools (`server/host-tools.js`)                                                                             | no `delete_account`, `delete_cloud_export`, `disconnect_phone`, `disconnect_watch`, `create_phone_pairing`, `set_usage_analytics_preference`, `export_cloud_data`, nor the 51 tools for the myself.md app's phones, watches, uploaded files and saved goals, nor the operator's `get_product_analytics_report`, nor `get_cloud_job`; titles and descriptions name Health.md Cloud (see "Assistant tools per host") |
| Parental consent notice (`core/parental-notice.js` `noticeFor`)                                                | "Health.md Cloud", support@healthmd.app and https://healthmd.app/privacy-policy.html; only Health.md among the apps; its own version, `2026-12-27b-healthmd`, pending legal review (see "Parental notice per host")                                                                                                                                                                                                |
| ChatGPT instructions (`server/chatgpt-tools.js`)                                                               | the host's own `/mcp/chatgpt`, docs and `/cloud` links; Health.md's privacy, terms and support (`mailto:support@healthmd.app`); myself.md's embedded terms text is left out                                                                                                                                                                                                                                        |
| Email (`server/email.js`)                                                                                      | `createEmailSender(env, brand)` sends from `Health.md <support@healthmd.app>`                                                                                                                                                                                                                                                                                                                                      |
| myself.md's public site (`server/brand-redirects.js`)                                                          | 302: `/` → `/dashboard`; `/privacy` and `/terms` → healthmd.app's privacy policy and terms; every other marketing page (`/pricing`, `/faq`, `/docs…`, `/blog…`, `/datasets…`, `llms.txt`, sitemap, their `.md` forms) → `https://healthmd.app/`                                                                                                                                                                    |

Not changed: the reviewer sign-in page (myself.md's directory review), the legacy storage notices
(`core/cloud-notices.js`, about the myself.md app's plan, sent from support@myself.md) and the public
site.

Emails sent without a request (the access-ended notice and reminder, `worker/cloud/access-ended.js`)
go out under the brand of the host the person **last signed in on** (lead decision, 2026-12-26): each
code redeemed at the token endpoint records the host's brand in `sign_in_hosts` (DIRECTORY,
`worker/cloud/sign-in-hosts.js`; refreshes don't count). The email's name, sender and apps link
follow it; with no row (signed in before this, or the table not yet created) it is myself.md's. The
row is in the person's download (`account/account.json`) and deleted with the account. For a child,
the guardian's last sign-in decides, as the guardian gets the email.

**Health.md mail:** `healthmd.app` is onboarded to Cloudflare Email Service (2026-12-26, DNS on the
healthmd.app zone) and `support@healthmd.app` is in `send_email[0].allowed_sender_addresses` in
`wrangler.jsonc`; mail to it forwards to the owner.

## Web app loading on cloud.healthmd.app

2026-12-27 (cloud-web-perf). On a `healthmd` host the web app loads its own build:
`scripts/build-dashboard.js` writes `dashboard/dist/healthmd/app-<hash>.js` and `style-<hash>.css`
(style.css + analytics.css + `dashboard/cloud-skeleton.css`) with `manifest.json`, compiled with
`globalThis.HEALTHMD_WEB = true` (`dashboard/build-flags.d.ts`). `brandDocument` swaps the page's
script and stylesheet for them, and `/dashboard/healthmd/*` is served `immutable` on that host only
(404 elsewhere). myself.md keeps `/dashboard/app.js` (built with the flag false, so the Health.md
code is dropped) and its `no-store` assets; verify:hosts checks both.

The page also carries `<meta name="cloud-session">`: issuer, client id, providers, and whether a
Better Auth session cookie came with the request (presence only, never its value). With it
`dashboard/session.js` skips `/config` and `get-session`: no cookie shows the sign-in card at once;
a cookie goes straight to `authorize?prompt=none`. A stale cookie costs one wasted redirect; the
callback's `login_required` then sets `healthmd-stale-session-cookie` in localStorage, so the next
load asks `get-session` first, and a successful sign-in clears it.

While signing in and while the Me page loads, the app shows skeletons (`Skeleton` in
`dashboard/cloud/ui.js`: `role="status"`, `aria-busy`, a hidden label; no animation under
`prefers-reduced-motion`). Timing: `node scripts/measure-cloud-web.mjs` (results in `.perf/`); e2e:
`cloud-healthmd-sign-in-page`, `cloud-healthmd-skeleton-to-data` (local Worker,
`scripts/cloud-web-local.js`).

## Assistant tools per host

Owner, 2026-12-27, from the standing guardrail of 2026-11-14: on a Health.md host, assistants are
read-only on health data, may change app settings such as export profiles, and never touch
destinations, endpoints, tokens, connections or purchases. So the MCP server there (both `/mcp` and
`/mcp/chatgpt`) withholds `delete_account`, `delete_cloud_export`, `disconnect_phone`, `disconnect_watch`,
`create_phone_pairing`, `set_usage_analytics_preference`, `export_cloud_data` (a zip of
everything stored, with links that work without a sign-in for a while). It also withholds the 51 tools that work only with the myself.md app (owner, 2026-12-27; `uploadedFileTools`, `pairedDeviceTools` and `savedPlanTools`): the 17 that read the files that app uploaded before Cloud, such as
`review_activity_sleep` and `read_cloud_export`, which never find Health.md's data, the 27 for its paired phones and watches, such as `query_phone_data`, `export_phone_data` and the profile tools, and the 7 for saved goals, phone-down experiments and reflections, which can't be set up or reviewed without the others. This
replaces the earlier decision of the same day to keep `export_phone_data` and the profile tools there.
Someone who also uses the myself.md app connects their assistant at `https://myself.md/mcp` for those.
It also withholds the 7 about that app's own plan, purchases, file format, site and analytics
(`appInformationTools`) and, except on ChatGPT, `get_public_documentation`; `get_privacy_policy` gives
Health.md's policy, terms and support address.
The server there is for Health.md's users only (owner, 2026-12-28), so it also withholds the operator's
`get_product_analytics_report` (`operatorTools`): an operator is offered the same tools as anyone.
It withholds `get_cloud_job` too (owner, 2026-12-28), as assistants there can't start an export or delete.
The withheld tools aren't listed, and a call answers as for any unknown tool. The REST query API (`/api/v1/queries`) queries that app's phones too, so it answers only on myself.md (404 on a Health.md host). myself.md keeps
every tool. Tool titles and descriptions there say Health.md for the service (`hostToolText`); "open myself.md"
still means the myself.md app. The consent page says what the scopes allow in words
(`requestedPermissions` in `worker/identity.js`). `npm run verify:hosts` lists the tools on both hosts and checks the refusals; see also
docs/mcp-parity.md.

The Cloud tools are named `healthmd_*` there (`hostToolName`; owner, 2026-12-28) and `myselfmd_*` on
myself.md, in descriptions and input hints too. Code, docs and the ChatGPT allowlist use the
`myselfmd_*` names; the host's name is applied when a tool is registered. The `myselfmd` scope and
the realm path stay.

## Account deletion per host

`get_account_deletion`, the web app and `/delete-account` show the host's own notice
(`accountDeletionNoticeFor` in `core/account-deletion.js`). It is one account under both names, so
Health.md's says that what myself.md, Whereday or screentime.md stored in it goes too.

## Parental notice per host

The notice a guardian reads before consenting for a child (`core/parental-notice.js`) is in the
host's words: on a Health.md host it names Health.md Cloud, support@healthmd.app and
https://healthmd.app/privacy-policy.html, and of the apps it names only Health.md, not Whereday or
screentime.md (owner, 27 December 2026); nothing else in it changes. `GET
/api/cloud/family/consent-notice` and `myselfmd_get_family` return the request's host's text. Each
wording has its own version (`2026-12-23` for myself.md, `2026-12-27b-healthmd` for Health.md), and
a consent on a host accepts only that host's version, so the record names the text the guardian
read. The lawyer approved the myself.md wording (23 December 2026); the Health.md wording is
served as `draft_pending_legal_review` until that review covers it, and the Family page says so
under the notice.

## The `https://myself.md` literals

`scripts/host-literals.js` sorts every line with the literal in `core/`, `server/`, `dashboard/`
and `worker/`. Since B5 every one is myself.md's own (its public site, guides, blog, SEO ids, the
myself.md app, ChatGPT catalog widgets, the first host's app clients, `core/brands.js`); what both
hosts show comes from `core/brands.js` or the request's host. `npm run verify:hosts` fails when a
file gains or loses one, or when a literal is marked per host.

## Checks

`npm run verify:hosts` (about 7 s): the paired rule on token payloads from the spike, the host
client SQL (generated, idempotent, touches only `healthmd-phone` and the dashboard), and a local
Worker as `127.0.0.1` and `cloud.test`. On that Worker: the 401 header, the sign-in metadata,
`manage_url` from the apps and sharing routes on each host, analytics off on the Health.md host and
on for the first host, and 18 cross-host tokens refused (MCP, ChatGPT and `/v1`; the other host's
token, and tokens mixing one host's issuer with the other's resource). `npm run verify:two-host-sign-in` (about 7 s) runs the real sign-in server: in process, one GitHub identity
signing in on both hosts stays one person with one login, each provider identity belongs to one
person, and a provider callback can't be finished on the other host; then on a local Worker
answering as 127.0.0.1 and localhost, per-host discovery, login page and provider redirect, the same
person on both hosts, and 22 cross-host cases refused: the other host's resource at authorize, a
code or refresh token from one host redeemed on the other (both ways; afterwards it still works on
its own host, so the refusal spent nothing), tokens used on the other host, a login form posted
from the other host. Whereday gets no sign-in on the second host. The isolation suite's two-host
cases are in isolation-report.md. `npm run verify:cloud-staging` covers the host list.

# Two hostnames, one sign-in: spike results

Phase 1, B1 of the plan "Health.md Cloud: move to cloud.healthmd.app" (owner, 2026-12-25). One Worker
will answer on `myself.md` and `cloud.healthmd.app`. Each host has its own issuer
(`https://<host>/auth/realms/myselfmd`); both share one sign-in database and its signing keys, and an
account stays `ACCOUNT_NAMESPACE|sub`. This page decides how Better Auth runs on two hosts.

Measured with `node scripts/spike-two-host-sign-in.js` (in process, Node 26, one SQLite database,
synthetic user only; results in `.perf/two-host-sign-in.json`). Three runs, 2026-12-26.

## The two options

|                                         | A: one instance per host                 | B: one instance, base URL from the request                |
| --------------------------------------- | ---------------------------------------- | --------------------------------------------------------- |
| How                                     | `createIdentity` with that host's issuer | Better Auth `baseURL: { allowedHosts }`, JWT issuer unset |
| Discovery and token `iss`               | per host                                 | per host                                                  |
| Signing keys                            | shared (one `jwks` table)                | shared                                                    |
| Same person, same `sub` on both hosts   | yes                                      | yes                                                       |
| GitHub sign-in on cloud.healthmd.app    | that host's callback and GitHub app      | **myself.md's callback and app**                          |
| Apple sign-in on cloud.healthmd.app     | that host's Services ID                  | **myself.md's Services ID**                               |
| Login and consent pages, resources list | per host                                 | static (myself.md)                                        |

**Choice: A.** Option B only makes the issuer follow the request. The social providers' redirect URIs
and client ids, the login and consent pages, the trusted origins and the resources list are static
options, so on cloud.healthmd.app it sent GitHub sign-in to
`https://myself.md/auth/realms/myselfmd/broker/github/endpoint` with myself.md's GitHub app. That
fails (the state cookie is on the other host), and GitHub and Apple need a different client per host
anyway (the plan's console steps). Making those per host means one configuration per host, which is
option A. `worker/identity.js` already builds the instance on every request, so A costs nothing new:
it picks the host's configuration instead of the single one.

## Timings

| What                                                     | Run 1   | Run 2   | Run 3   |
| -------------------------------------------------------- | ------- | ------- | ------- |
| First instance build in a fresh process (cold)           | 30.4 ms | 17.3 ms | 18.7 ms |
| Instance build per request, median of 40 (both hosts)    | 2.1 ms  | 1.8 ms  | 2.9 ms  |
| Token check, one issuer (`jwtVerify`, mean of 2 × 4,000) | 104 µs  | 117 µs  | 81 µs   |
| Token check, the set of two issuers (mean of 4,000)      | 102 µs  | 121 µs  | 87 µs   |
| Health.md app sign-in (authorize + token), myself.md     | 7.1 ms  | 4.8 ms  | 7.4 ms  |
| The same on cloud.healthmd.app                           | 5.6 ms  | 3.8 ms  | 4.7 ms  |

A second issuer is within the noise of the token check (±10 µs on ~100 µs). Option A adds no module
code, so the Worker's cold start doesn't change; the per-request build is the one it does today.

## Finding: the sign-in server doesn't keep the hosts apart

With both hosts' resources registered (`oauthResource` rows are in the shared database, and the
`healthmd-phone` client lists `/v1` of both), the sign-in server issued tokens that mix hosts:

| Request                                              | Issued token                                  | "Set" verifier accepts it on | "Paired" verifier |
| ---------------------------------------------------- | --------------------------------------------- | ---------------------------- | ----------------- |
| On myself.md, asking for `cloud.healthmd.app/v1`     | `iss` myself.md, `aud` cloud.healthmd.app/v1  | cloud.healthmd.app           | nowhere           |
| A myself.md code redeemed at cloud.healthmd.app      | `iss` cloud.healthmd.app, `aud` myself.md/v1  | myself.md                    | nowhere           |
| A myself.md refresh token used at cloud.healthmd.app | `iss` cloud.healthmd.app, `aud` myself.md/mcp | myself.md                    | nowhere           |
| The same with the other host's resource              | refused, `invalid_target`                     | —                            | —                 |

The resource check uses the database, not the instance's `resources` option, so a per-host list
doesn't separate them. A "set" verifier (any issuer of the set, this host's audience) accepts three
of these on a host they weren't issued for; it would fail B4's case "a token for one host is refused
on the other".

**So the verifier must pair them:** on a request to host H, accept only H's issuer and H's audiences.
That refuses every mixed token above and accepts each host's own tokens. It is stricter than the
plan's wording ("the verifier accepts the set of issuers"), which needs updating. As defence in
depth, the sign-in route can also refuse a `resource` of another host before Better Auth sees it, and
refuse a token response whose audience isn't the host's (B3).

None of this crosses between people: every mixed token is the same person and the same client. It
matters because a token's host decides the name, links and consent the person saw.

## Other observations

- **Upload credentials aren't host-bound.** `mup_` credentials are database rows, so a Health.md
  device connected on myself.md keeps uploading after the app moves to cloud.healthmd.app.
- **Browser sessions are per host.** Cookies are host-only, so a person signs in once on each host
  (one account, two sessions in the shared `session` table).
- **Rate limits are shared.** The sign-in limits are keyed by address and path, which are the same
  on both hosts, so both hosts count against one limit.
- **First-key race (both options, one host too).** On an empty database, two first requests at once
  each create a signing key. Production and staging already have theirs; a fresh database (rehearsal,
  local runs) should make one request first.

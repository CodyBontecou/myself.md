# myself.md Cloud: isolation report

Owner: the isolation workstream. The family beta (real data) starts only when every case passes
against staging.

**Status, 23 December 2026: not passed.** 39 cases pass and 13 fail against a local Worker, from four
problems (below). Nothing has run against staging yet: it has one sign-in account, and ingest is
adding synthetic ones.

## Running it

`npm run verify:isolation` starts a local Worker with the production entry point and tries to
read, change or enumerate other people's data over HTTPS and MCP. `node scripts/verify-isolation.js
--only <text>` runs the cases whose name contains the text (some build on earlier ones). It exits 0
only if every case passes, and writes timings to `.perf/isolation.json`.

- The three areas (credentials, shares, family) run at the same time, each with its own eight
  synthetic people. Every run makes new accounts and deletes them.
- **Leak detector.** Each uploaded value carries a canary naming its owner, kind and day. Every
  response anyone receives is searched for canaries that reader may not have, whichever case is
  running.
- Nothing imports the implementation. A local run signs its own tokens, so it doesn't test the
  sign-in server; only a staging run counts for the gate.

## Findings

| #   | Severity | Owner   | Problem                                                          | Status |
| --- | -------- | ------- | ---------------------------------------------------------------- | ------ |
| 1   | High     | sharing | A child removed from their family is treated as an adult         | open   |
| 2   | High     | ingest  | A child's outside assistant can export all of the child's data   | open   |
| 3   | Medium   | sharing | Assistants can list a child's contacts                           | open   |
| 4   | Medium   | sharing | Every sharing refusal answers `503 Retry later` on a real Worker | open   |

1. `readDirectory` (`worker/cloud/sharing-store.js`) takes "no family row" to mean an adult, though
   `minor_ages` still holds the child's age. After removal a 14-year-old (Japan) can be sent data by
   a stranger, keeps receiving a former guardian's person share, can create shares alone, and
   their outside assistant can read all their data. The contract allows none of these.
2. `get_cloud_apps`, `export_cloud_data`, `GET /api/cloud/apps` and `POST /api/cloud/export` don't
   check the age of digital consent. The Read API gives such an assistant nothing.
3. `GET /api/cloud/contacts` answers a child's own assistant, and with `?owner=` their guardian's
   assistant. `sharing-api.md` allows the guardian's assistant `GET /api/cloud/shares?owner=` only.
   No MCP tool reaches it; an assistant's token does.
4. Access is denied, but with the wrong status: 403 and 400 become 503. The likely cause is that
   `SharingError` loses its class over Durable Object RPC, so `instanceof` fails in
   `sharing-routes.js`. The in-process suites call the store directly and can't see it.

## Not covered yet

- Staging: the real sign-in server, OAuth client and scope confusion, EU placement.
- Export downloads, account deletion, verified guardian consent (Stripe test mode).
- The in-app agent, scheduled insights and findings that cite hidden records (agents session).
- Reaching the age of digital consent: it depends on the date, so only in-process suites cover it.

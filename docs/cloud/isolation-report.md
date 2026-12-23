# myself.md Cloud: isolation report

Owner: the isolation workstream. The family beta (real data) starts only when every case passes
against staging.

**Status, 23 December 2026: every case passes on staging (61 of 61, build 31d120b), and no finding
is open. The gate is not complete yet:** see "Not covered yet".

## Running it

- `npm run verify:isolation -- --base https://myself-md-staging.costream.workers.dev` runs against
  staging. **This is the gate.** It signs in through the real OAuth flow as the synthetic testers
  (`staging.md`), so only one run can be active at a time. It takes about three minutes, most of it
  waiting out the sign-in server's per-address limits (3 sign-ins per 10 s, 20 tokens and 30
  authorizations a minute).
- `npm run verify:isolation` starts a local Worker with the production entry point and takes about
  20 seconds. It signs its own tokens, so it is for writing cases and checking fixes.
- Add `--only <text>` for the cases whose name contains the text (some build on earlier ones).

It exits 0 only if every case passes and every account it made could be deleted. Timings go to
`.perf/isolation.json`.

- Two groups run at the same time, each with its own synthetic people: credentials, shares and exports
  (five people), families and children (seven).
- **Leak detector.** Each uploaded value carries a canary naming its owner, kind and day. Every
  response anyone receives is searched for canaries that reader may not have, whichever case is
  running.
- Nothing imports the implementation, and a sign-in the server refuses fails its case, so "gets
  nothing" can't pass by accident.

## Findings

| #   | Severity | Owner   | Problem                                                            | Status           |
| --- | -------- | ------- | ------------------------------------------------------------------ | ---------------- |
| 1   | High     | sharing | A child removed from their family is treated as an adult           | fixed (#75)      |
| 2   | High     | ingest  | A child's outside assistant can export all of the child's data     | fixed (#73)      |
| 3   | High     | sharing | Several people can accept one single-use share invite              | fixed (#75)      |
| 4   | High     | sharing | Several people can join with one single-use family invite          | fixed (#75)      |
| 5   | Medium   | sharing | Assistants can list a child's contacts                             | fixed (#75)      |
| 6   | Medium   | sharing | Every sharing refusal answers `503 Retry later` on a real Worker   | fixed (#75)      |
| 7   | Low      | sharing | Relatives deleting their accounts at the same moment can get a 503 | fixed (#75, #76) |

As found, before the fixes:

1. `readDirectory` (`worker/cloud/sharing-store.js`) takes "no family row" to mean an adult, though
   `minor_ages` still holds the child's age. After removal a 14-year-old (Japan) can be sent data by
   a stranger, keeps receiving a former guardian's person share, can create shares alone, and
   their outside assistant can read all their data. The contract allows none of these.
2. `get_cloud_apps`, `export_cloud_data`, `GET /api/cloud/apps` and `POST /api/cloud/export` don't
   check the age of digital consent. The Read API gives such an assistant nothing.
3. Accepting a share invite waits on D1 between checking that the invite is open and marking it
   used, so simultaneous accepts all succeed. Three out of three got in on staging. A local D1 is
   too fast to show it.
4. `familyInviteRequest` marks a family invite used without checking that it still was open. A child
   invite would give the inviter guardian rights over each account that joined.
5. `GET /api/cloud/contacts` answers a child's own assistant, and with `?owner=` their guardian's
   assistant. `sharing-api.md` allows the guardian's assistant `GET /api/cloud/shares?owner=` only.
   No MCP tool reaches it; an assistant's token does.
6. Access is denied, but with the wrong status: 403 and 400 become 503. `SharingError` keeps its
   name over Durable Object RPC but not its class, so `instanceof` fails in `sharing-routes.js`.
   The in-process suites call the store directly and can't see it.
7. Deleting an account updates its relatives' stores. If a relative's store was wiped a moment
   earlier, the call fails (`no such table: sharing_owner`). Seen only locally.

## Where EU data sits

- **Files, measured on staging** by ingest's `node scripts/staging.js testers` (#78, `staging.md`): an
  EU tester's day and export zip are in the EU-jurisdiction bucket and not in the US one, and the
  day is gone from the EU bucket after account deletion.
- **Records, code-reviewed, not measured:** a Durable Object's location can't be seen from outside.
  `storeIn` (`worker/cloud/accounts.js`) is the only place that opens an account's store, and it
  uses `jurisdiction('eu')` for every EU account except in local fixtures.
- Neither covers the shared directory database (accounts, families, sharing names), which isn't
  split by region.

## Not covered yet

- OAuth client and scope confusion at the sign-in server.
- Verified guardian consent on staging. The local run covers it with a fake Stripe: what consent
  opens, what withdrawing it closes, and replayed checks. Staging needs a Stripe test-mode key.
- The in-app agent, scheduled insights and findings that cite hidden records (agents session).
- Reaching the age of digital consent: it depends on the date, so only in-process suites cover it.

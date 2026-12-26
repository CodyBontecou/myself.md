# myself.md Cloud: isolation report

Owner: the isolation workstream. The family beta (real data) starts only when every case passes
against staging.

**Status, 24 December 2026: the isolation gate for the family beta is passed, for families outside the
EU.** The build the production runbook ships, b71c642, passed the whole suite on staging: 143 of 143
cases (Worker version 4ee14fb9-d7b7-4494-9afb-5daaa97b4ee7). No finding is open. The result counts for
that build only: a change to the server code or the settings needs a new run, and a change only to browser
code needs a review and a browser test on staging. EU families wait until family and sharing details are stored only in the EU.

**25 December 2026:** the fixes after the first sign-in on production (#224) passed too: 144 of 144 on
staging, on 4218a07 (Worker version 4a86cc4c-0999-4abf-832f-33517bb8184c). The merged version, 1be9b22,
has the same server code. Its later changes are to the sign-in code in the browser, which this suite
doesn't run: they were reviewed here, and tested in a browser on staging by the web workstream
(`scripts/verify-cloud-live.js`).

The next production release, 25eec23 (the sign-in fixes, the site restyle, and Whereday and
screentime.md), passed as well: 144 of 144 on staging (Worker version
ece5c4de-bfa6-4a10-bfbe-5324e1edca23). The suite doesn't show whether the released versions of those two
apps can send to myself.md yet.

The build before b71c642, 4d755a3, had 156 cases. b71c642 has fewer because the in-app agent is off, so the
cases for its answers and insights don't apply; six cases for the beta list are new.

| Needed before the beta                             | Status                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------- |
| The whole suite passes on the build that ships     | **Pass:** b71c642, 143 of 143                                                     |
| No open finding                                    | **Pass:** all fourteen are fixed                                                  |
| Guardian consent cases                             | **Pass**, with the store-held upload gate (#116) in place                         |
| Sign-in names, emails and addresses only in the EU | **Pass** on staging (#142). Production has the EU database since the beta release |
| Family and sharing details only in the EU          | **Not met:** needed before EU families join (see "Not covered yet")               |

**No Claude inside the app or web until a later release** (owner decision, 24 December 2026): weekly
insights as well as "Ask your data". A run with the real model is no longer needed for the beta. Outside
assistants over MCP stay. One switch, `IN_APP_AGENT_ENABLED`, turns both on, and it is off (#216). With
it off, five cases (`scripts/isolation/no-model.js`) check that:

- nobody can turn the agent on, on the web or through an assistant;
- no route in `api-routes.md` and no tool that only reads returns an answer or an insight, and the tools
  for them are gone;
- nobody's data is read for one, though ben has eight weeks of data and a relative's share;
- no request leaves for a model. Only the local run can show this. It has a Claude key in place, so
  only the switch stops it, and blocks and records every outgoing request. Before the switch, the same
  recorder caught a request to `api.anthropic.com`.

An insight stored before the switch can't be opened either (in-process, `verify-insights.js`). It does
stay in the person's own "export everything", which holds all we keep about them. Production has none.

**The beta list** (#220, `scripts/isolation/beta.js`): an account the owner lists, and the members of the
family it organizes, get a free plan until 31 January 2027. Seven cases check that nobody else gets it or is
told they have it, that nothing in a request puts someone on the list, that leaving the family or coming off the list ends the
plan at once, and that a child who needs a guardian's consent is still refused. The list doesn't look at
where people live: a member in the EU gets the plan too. Until the EU move, keeping EU families out is up
to whoever adds accounts to the list.

**Two owner rules of 24 December 2026 are in 4d755a3 and pass on staging:**

- A person's own assistant may stop or narrow their own shares and withdraw their share invites,
  never for a ward and never to share more (#204, over MCP #209). The cases try 17 ways to share
  more, bring back stopped and expired shares, act for a child or on someone else's share, and race
  the person's own change. Family invites stay with the person on the web.
- What a relative shares reaches our model only if that relative agreed and hasn't turned it off
  (#206). This matters again when the in-app agent returns. Whether insights already written about them
  should then disappear is an open question for the owner; today they stay while the share lasts, and
  no case covers it.

**The family beta starts without children who need a guardian's consent** (owner decision, 23 December
2026). Nothing has to be switched off for that: the consent cases pay with Stripe test cards, and the
card check has no live mode yet, so a real child who needs consent can't upload or be shared. Live Stripe
keys wait for launch.

**EU accounts' data stays out of Anthropic for now** (owner decision, 23 December 2026), because
Claude can't be kept in the EU. An EU route may come later. Until then, someone in the EU gets no
"Ask your data" and no weekly insights, and an EU relative's data is left out of everyone else's.

## Running it

- `npm run verify:isolation -- --base https://myself-md-staging.costream.workers.dev` runs against
  staging. **This is the gate.** It signs in through the real OAuth flow as the synthetic testers
  (`staging.md`), so only one run can be active at a time. It takes about ten minutes.
- Add `--claude` on a build with the real model. It costs about 25 questions and up to 11 weekly
  runs. A run fails if the model that answers isn't the one it was started for.
- `npm run verify:isolation` starts a local Worker with the production entry point and takes about
  a minute. It signs its own tokens, so it is for writing cases and checking fixes. It has the
  in-app agent on; `--ask-off` turns it off, like staging and production. CI runs both. The suite asks
  the server which cases apply.
- On staging, the consent cases pay with Stripe test cards. They read the test-mode key from ingest's
  staging secrets while running, with the owner's permission; it is never printed or stored.
- Add `--only <text>`, as often as needed, for the cases whose name contains the text (some build on
  earlier ones).

It exits 0 only if every case passes and every account it made could be deleted. Timings go to
`.perf/isolation.json`.

**After the production deploy:** `npm run verify:production`, the runbook's last step. It takes seconds
and only reads: it never signs in, sends no credential and touches no account. Besides GET requests it
sends two empty POSTs that must be refused for want of a sign-in. The only trace is the sign-in server's
own count of requests per address.

- Over HTTPS: health, sign-in and MCP discovery on this origin only, every read route closed to someone
  not signed in and in the Cloud error shape, the pages up, only the live apps able to start a
  sign-in, and no answer naming a `workers.dev` address. Only Health.md (`healthmd-phone`) is live at
  first; when Whereday and screentime.md join, add them to the default of `--apps` in the script.
- From Cloudflare, with `wrangler` (it needs the operator's login): every test switch is off, people sign
  in with the EU database (`IDENTITY_EU`; without it the Worker quietly uses the emptied global one), and
  variables, databases, buckets and stores are those in `wrangler.jsonc`. This is the only way to see that
  the store sweep and test purchases are off: from outside, the first answers 404 either way and the
  second needs a sign-in.
- It can't show that real App Store and Play receipts, Apple, Google and GitHub sign-in, email or the
  daily cron work. Staging has none of these, so the suite doesn't cover them either.

- Two groups run at the same time, each with its own synthetic people: credentials, OAuth clients, shares and exports
  (five people), families and children (seven).
- **Leak detector.** Each uploaded value carries a canary naming its owner, kind and day. Every
  response anyone receives is searched for canaries that reader may not have, whichever case is
  running.
- Nothing imports the implementation, and a sign-in the server refuses fails its case, so "gets
  nothing" can't pass by accident.
- **Two hosts** (`scripts/isolation/two-hosts.js`, local only; docs/cloud/hosts.md). The local Worker
  also answers as `cloud.test`, a second host like cloud.healthmd.app, and signs tokens as either host's
  sign-in server. Three cases: one person reads the same data, apps, family and name on both, and a
  change on one is seen on the other; 24 tokens (web, MCP, ChatGPT, the app API; the other host's, and
  ones mixing one host's issuer with the other's resource) are refused; someone else asking on the second
  host gets what they get on the first, nothing. The sign-in server's own cross-host cases (codes and
  refresh tokens redeemed on the other host, the other host's resource at authorize, one login per
  provider identity) run against the real sign-in server in `npm run verify:two-host-sign-in`.

## Findings

| #   | Severity | Owner             | Problem                                                            | Status           |
| --- | -------- | ----------------- | ------------------------------------------------------------------ | ---------------- |
| 1   | High     | sharing           | A child removed from their family is treated as an adult           | fixed (#75)      |
| 2   | High     | ingest            | A child's outside assistant can export all of the child's data     | fixed (#73)      |
| 3   | High     | sharing           | Several people can accept one single-use share invite              | fixed (#75)      |
| 4   | High     | sharing           | Several people can join with one single-use family invite          | fixed (#75)      |
| 5   | Medium   | sharing           | Assistants can list a child's contacts                             | fixed (#75)      |
| 6   | Medium   | sharing           | Every sharing refusal answers `503 Retry later` on a real Worker   | fixed (#75)      |
| 7   | Low      | sharing           | Relatives deleting their accounts at the same moment can get a 503 | fixed (#75, #76) |
| 8   | Low      | ingest or sharing | A guardian who has just paid can get a 503                         | fixed (#90)      |
| 9   | Medium   | sharing           | A child's assistant can read the child's whole family              | fixed (#156)     |
| 10  | High     | ingest            | An assistant can export sign-in, purchase and children's details   | fixed (#172)     |
| 11  | Medium   | ingest            | Of two deletes at once, one can leave its data and say it's done   | fixed (#180)     |
| 12  | Medium   | ingest            | Nobody can delete an export they made before Cloud                 | fixed (#192)     |
| 13  | High     | ingest            | A year of heavy data can't be deleted in one request               | fixed (#201)     |
| 14  | Medium   | ingest            | Leaving the family or the beta list doesn't end the beta plan      | fixed (#220)     |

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

8. Finishing a card check right after paying answered 503 in all three staging runs with real test
   cards before the fix, and worked on a retry. Nothing leaked. The likely cause is the webhook and
   the guardian's return asking Stripe for the same refund at once; Stripe's own log wasn't checked.
   The suite no longer retries, and the first run after the fix passed.
9. `myselfmd_get_family` and `GET /api/cloud/family` don't check who is asking. The assistant of a
   child under the age of digital consent gets every member's name and person id, their roles, who
   guards whom, and the child's own consent state. By contract it reads nothing. No case covered
   it before. The same assistant could also read the child's sharing name and hide people from their view.
   Now every sharing and family route refuses it.

10. Since #169 the export holds `account/`: email, IP addresses, browser, purchases, and the birth
    month and country of the person's children. `POST /api/cloud/export` gives it to an assistant too,
    and an assistant can open an export the person started on the web. No other route gives an assistant
    these details, apart from the email with its own scope. The MCP tool leaves `account/` out. Birth
    month and purchases were seen in a file on a local Worker; the sign-in parts are from the code. The fix (#172)
    gives `account/` only to an export the person starts on the web, which no assistant can read.

11. A delete plans which files to change, then rewrites them one by one. If another delete finished
    meanwhile, those files had new ids, so the first skipped them and still answered "completed".
    Deletes now run one at a time, and plan again if a file changed. The case then ran five deletes
    at once over 54 days: 10 of 10 local runs failed before the fix, and 10 of 10 passed with it.

12. The handler for Cloud's download links took every address under `/api/cloud/exports/`, so the
    phone's `DELETE /api/cloud/exports/:id` always answered 404. Nobody else could see the files, and
    production doesn't have the bug. Found by calling every route in `api-routes.md` as every kind of
    caller it isn't for, which is now a case.

13. Found by ingest's timing on staging, with 365 days of 10,000 samples: deleting one metric answered
    503 after 20 s, and deleting the whole year answered 503 after 34 s. Deleting 31 days at a time
    worked. Now the data is hidden as soon as the delete is accepted, and a job removes it in steps.
    Ingest's timing on staging after the fix, on synthetic accounts:

    | Delete                         | Answered after | Finished after |
    | ------------------------------ | -------------- | -------------- |
    | Everything (365 days)          | 7.5 s          | 175 s          |
    | One app, with disconnect (365) | 11.8 s         | 173 s          |
    | One metric (334 days)          | 6.7 s          | 292 s          |
    | A year by dates (334 days)     | 0.8 s          | 0.8 s          |
    | The whole account (365 days)   | 0.9 s          | 1.9 s          |

    After the first two, no file, byte or job was left. After the last, the last file in storage and
    all 20 days sampled were gone. The store was never reset. An earlier metric delete was interrupted by
    a deploy; it finished by itself, after 32 minutes.

    Review of the fix found eight more problems in how jobs wait, repeat, fail and end, all fixed before
    it was merged. Eight cases cover this (`scripts/isolation/delete-jobs.js`). They hold a job half
    way, which only a local Worker allows, so they run locally and in CI, not on staging. On staging, the
    other deletion cases follow each delete until it has finished.

14. Found while #220 was in review, so it was never on staging or in production. New connections were
    refused, but the plan stayed active and a phone already connected could upload until the beta's last
    day, because the plan was read from the stored purchase alone. A beta plan now counts only while the
    account is on the list. This gave nobody access to someone else's data.

One failure has no known cause: on build 598d2fb, one of the five deletes in that case didn't answer
"completed". Everything it chose was gone, and the case hasn't failed since. The Worker now logs why a
delete fails, and the case shows the answer.

## Where EU data sits

- **Files, measured on staging** by ingest's `node scripts/staging.js testers` (#78, `staging.md`): an
  EU tester's day and export zip are in the EU-jurisdiction bucket and not in the US one, and the
  day is gone from the EU bucket after account deletion.
- **Records, code-reviewed, not measured:** a Durable Object's location can't be seen from outside.
  `storeIn` (`worker/cloud/accounts.js`) is the only place that opens an account's store, and it
  uses `jurisdiction('eu')` for every EU account except in local fixtures.
- **Sign-in details, measured on staging:** the suite reads the databases. No table outside the EU
  holds an email address or the test computer's IP address, and the global sign-in database knows
  people only by id. The same search finds both in the EU database, so it does work.
- **Not in the EU yet:** the shared directory database (accounts, families, sharing names), which isn't
  split by region. See "Not covered yet".

## Not covered yet

- **Required and not met:** the EU promise also covers family and sharing details (owner decision,
  23 December 2026). They are still in a database without EU jurisdiction. The approved plan
  (`eu-directory-plan.md`) moves everyone's to one EU database. The test is on branch
  `cloud-isolation-eu`, fails as it should today, and joins the suite with the move.
- A real model. "Ask your data" and the weekly insights have run only with the stand-in, and both are
  off. The cases for Claude are written: whose numbers an answer has, instructions hidden in a question
  or a sharing name, and diagnoses. They must pass with `--claude` before either is released.
- The text sent to a model. The cases check what is read (the owner's access log), cited and shown,
  with a US relative as the control for the EU block. In-process tests capture the text itself:
  `verify-ask.js`, `verify-insights-job.js` and `verify-model.js`. They also cover an answer stopped
  half way by taking the permission back. A relative's name spelled differently from their sharing
  name still reaches the model, as the privacy text says.
- Assistants people connect themselves, such as Claude or ChatGPT. They are the person's own choice, so
  the EU block and the permission don't apply to them.
- Late phone use when the evening may be read and the next morning may not: a share has no end date
  for records today, so it can't be made from outside.
- Reaching the age of digital consent: it depends on the date, so only in-process suites cover it.

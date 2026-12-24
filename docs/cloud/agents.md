# myself.md Cloud: agents and insights

Owner: the agents workstream (branch `cloud-agents`). Started 23 December 2026. Sources: the design
doc's Agents section and [read-api.md](read-api.md) ("Insight visibility").

**Deferred to a later release, and off: everything that uses a model, weekly insights and Ask your
data** (owner decision, 24 December 2026). In v1 people bring their own assistant over MCP
([mcp.md](mcp.md)). The code, tests and queue design stay. One Worker variable,
`IN_APP_AGENT_ENABLED=1`, turns both on; no deployed Worker sets it, staging included. While it is off:

- `modelFor` returns null whatever key or stand-in is set, so nothing goes to a model;
- the Monday cron queues nothing, and a message queued before ends as `off`: nothing read or stored;
- `GET /api/cloud/insights`, `/insights/:id`, `POST /insights/run` and `POST /api/cloud/agent/ask`
  answer 403 `not_available` to everyone, before anything is read, so earlier findings don't show.
  "Export everything" still holds the person's own stored findings (myself.md has none);
- `GET /api/cloud/agent/permission` and `/agent/use` give `ask_enabled: false`,
  `insights_enabled: false` and `status: "not_available"`. Agreeing is refused; taking an earlier
  permission back still works;
- `myselfmd_list_insights`, `myselfmd_get_insight`, `myselfmd_agent_permission`,
  `myselfmd_turn_off_agent` and `myselfmd_agent_use` aren't registered on either connection.

Before turning it on: put the "Weekly insights" section and the insights words of the ChatGPT section
back in `core/privacy.js`, and the insights lines in `core/mcp-guide.js` and
`server/chatgpt-tools.js` (all as in commit `db41f4e`; the questions wording is in `65054f0`); test
quality and cost with the real model; set the monthly number; create the production queue; and add
the EU route (Amazon Bedrock in an EU region). The sections below describe it switched on, the rule
about relatives' own permission included.

An agent acts for one person and sees what that person may see: their own data from the three
apps, plus what others share with them. It reads only through `CloudStore.readAs`, never a store's
tables, and it can't share, delete or change anything.

| Part                                                         | State         |
| ------------------------------------------------------------ | ------------- |
| Stored insights, `GET /api/cloud/insights`, MCP list tool    | Deferred, off |
| Weekly run for one person, against a stand-in for the model  | Deferred, off |
| Its schedule; production has no queue yet (owner step)       | Deferred, off |
| Claude (`worker/cloud/claude.js`), staging only              | Deferred, off |
| Quality and cost with Claude                                 | Deferred      |
| Ask your data (`POST /api/cloud/agent/ask`), stand-in model  | Deferred, off |
| Connected assistants (`GET /api/cloud/assistants`), MCP read | Built         |
| Questions used this month (`GET /api/cloud/agent/use`), MCP  | Deferred, off |

**Below the age of digital consent, agents and insights are off** (owner decision, 23 December
2026). `agentsAllowed` (`worker/cloud/insights.js`) decides it before anything is read, stored or
listed, and turns on by itself when the person reaches that age.

## The weekly run

`runWeeklyInsights(env, account, now, week)` (`worker/cloud/insights-job.js`) writes one person's
insights.

1. **Who:** an existing account, past the age of digital consent, with an active plan.
2. **Reads** the last 56 days, up to yesterday, as the person's `scheduled` agent through `readAs`:
   - own sleep, steps, active energy, exercise, resting heart rate, heart rate variability, places
     and visits, and app use;
   - from up to 6 people who share with them, only the Health.md measures in that list. Each such
     read is in the owner's access log. People the person hid are skipped. So are children under
     the age of digital consent, because the notice their guardian agreed to names no model
     provider, and people who haven't turned on their own insights (see "The one-time permission").
   - Never cycle, mental health, symptoms, clinical records, medications or unclassified metrics.
3. **Finds patterns in code** (`core/insight-patterns.js`): a change between the two 4-week halves,
   a weekday that stands out, days with more or less of one thing set against another (a day goes
   with the night after it, a night with the day after it), and a weekday that stands out for both
   the person and someone who shares with them. A pattern needs enough days, a difference worth
   mentioning and a high Welch's t. On unrelated synthetic data about 5 in 100 people still get a
   chance pattern in a run.
4. **Asks the model** to pick 3 to 5 of at most 12 patterns and word them. It gets averages and
   differences as text: no daily values, dates, names, places, app names or ids.
5. **Checks the wording** (`wordingProblem`). A finding is dropped if it has a number that isn't the
   pattern's own, names a condition, treatment or cause, gives orders, or leaves out the other
   person. It can't tell whether "more" and "less" were swapped; that has to be measured with the
   real model.
6. **Stores** through `storeInsights`, which checks every citation again.

The basis and citations come from the pattern, never from the model. A day cites one record per
metric and artifact, because records of one metric, day and artifact are shared and deleted
together; so the count in "records cited" is lower than the number of records read.

Each run logs one line, `{"insight_run":{outcome, people, records, patterns, refused, stored, model,
input_tokens, output_tokens, ms}}`: no ids, text or values, and no provider error messages.

## The schedule

`worker/cloud/insights-schedule.js`. On Mondays the daily cron queues one message per account with
an active paid app, holding only the account id and the week. The queue `INSIGHTS_QUEUE` runs one
account per message, at most 10 at once.

- **Once a week:** the person's store claims the week (`insight_runs`), so a message delivered
  twice writes once. A run that dies gives its week up after 30 minutes.
- **Retries:** a failed model gives the week back and is tried again after 10 minutes, up to 3
  times. After that the week is skipped.
- **Production:** `wrangler.jsonc` has no queue binding, so Mondays do nothing there. Turning it
  on is an owner step: create the queue, then add the binding and consumer as in
  `wrangler.staging.jsonc`.
- **Staging** has the queue `myself-md-staging-insights` (created by `staging:deploy`) and no cron.
  `POST /api/cloud/insights/run` queues a run for the signed-in synthetic account. It exists only
  where `syntheticLoginAllowed`, so never on myself.md.

## Ask your data

**Deferred, and off** with weekly insights (see the top). `core/agent-permission.js` can also word the
permission for insights alone, under its own version, should they come back without questions.

`POST /api/cloud/agent/ask {question}` (`worker/cloud/ask.js`, numbers in `core/ask-data.js`), up to
500 characters. Returns `{paragraphs, items, citations: [{app, label}], caveat}`. Read-only, and each
question stands alone: nothing earlier is sent along.

1. **Choose:** the model gets the question, the ten daily measures and `{{person:n}}` for each adult
   who shares, and picks up to 4 measures, whose data, and 1 to 56 days ending yesterday. It can't
   ask for anything else, so sensitive categories, place names and app names are out of reach.
2. **Read:** code reads only that, as the person's `in_app_agent`. Reading someone else's data shows
   in their access log.
3. **Word:** the model gets averages, highest and lowest days and the latest 14 daily values, and
   writes the answer. Unlike the weekly job, this sends daily values and dates to the model.
4. **Check:** an answer with a number or person that isn't in the facts, or with medical or causal
   words, is replaced by the facts in fixed sentences. The other person's sharing is checked again;
   if it stopped meanwhile, the answer isn't shown.

- **Names:** sharing names of family, contacts and everyone who shares, hidden people included, become `{{person:n}}` before the question leaves, when written as in the
  sharing profile (case matters). A name written another way does reach the model, and so does
  anything else the person types.
- **Urgent signs** (chest pain, trouble breathing, self-harm and similar) get a fixed answer that
  points to emergency services and a doctor. Nothing is read, sent or counted. English only, and a
  word list: it will miss some.
- **Refused:** 403 for outside assistants (they have the read tools), children below the age of
  digital consent, accounts whose data is stored in the EU (`not_in_region`), people who haven't turned it on (`permission_needed`), and no active plan; 429 when the month's questions are used up; 503 without a
  model or when it fails. Every refusal has a `message` for the page.
- **Allowance:** `monthlyAsks` = 100, a placeholder; the owner sets the number before launch. A failed
  question isn't counted unless the model was paid for it. The store keeps only the count per month.
- **Logs:** one line `{"agent_ask": …}` with counts. Questions and answers are never stored or logged.

## Connected assistants and monthly use

`worker/cloud/assistants.js`, read-only, the same for the web page and MCP.

- `GET /api/cloud/assistants` (`myselfmd_list_assistants`) returns `{assistants: [{client_id, name,
last_used}]}` from the sign-in database: the OAuth clients the person allowed or that can still renew
  their access, without myself.md's own apps. `last_used` is when it last connected or renewed its access (tokens last 5 minutes), not
  each read. An assistant picks its own name, so the page must not present it as verified.
  A child sees their list on the web, and their assistant gets none.
- `DELETE /api/cloud/assistants/:client_id` (id URL-encoded) disconnects one and returns the list that
  is left. It deletes the consent, a sign-in code not used yet and every token the assistant could renew with, so it must ask
  again to connect. A code or renewal running at that very moment is refused: the token endpoint
  hands an assistant tokens only while its consent exists (`worker/assistant-consent.js`), and
  answers `invalid_grant` otherwise. **The access token it already holds works until it expires, at most 5 minutes
  later**, because tokens are checked without the database: pages say "within 5 minutes". Copies it
  already read stay with its provider. Only the person on the web: an assistant gets 403
  `handoff_required` with `manage_url`. Anything not in the person's own list, myself.md's own
  sign-in and the apps that upload included, answers 404. A child may disconnect their own, since it
  only takes access away.
- `GET /api/cloud/agent/use` (`myselfmd_agent_use`) returns `{month, questions_used,
questions_included, status, ask_enabled, insights_enabled, provider}`. Months are UTC. `status` is `"ready"`, `"needs_permission"`, `"not_in_region"`
  (data stored in the EU) or `"not_available"` (a child, no account, or no model). `provider` is `"Anthropic"` when Claude words the
  answers and insights, null with the stand-in or no model. Below the age of digital consent both
  counts are 0 and `provider` is null.

## The model

`modelFor(env, me)` (`worker/cloud/model.js`) is the only way to a language model. It returns
`{provider, paidBy: 'myself.md'|'person', ask({about, system, input, schema, maxOutputTokens})}` or null, so the
provider, the model and whose key pays can change without touching callers. Owner decisions, 23
December 2026: myself.md pays, on its own Claude key, with a monthly question allowance per person;
both the weekly insights and Ask your data may send daily values and dates to Anthropic, including
what others share with the person if they agreed too.

**Data stored in the EU goes to no model yet** (owner decision, 23 December 2026). Claude's own API
can't be limited to the EU (only `us` or `global`). `routes` in `model.js` says, for each region's
accounts, whether there is a model and which regions' data it `takes`: `us` takes `us`, `eu` has
none. The stand-in follows the same routes. So:

- an EU account can't ask (403 `not_in_region`, before anything is read or sent) and its weekly run
  ends as `no_region`; `GET /api/cloud/agent/use` gives `status: "not_in_region"`;
- an EU relative's shared data isn't read for a US account, and their sharing name is still replaced
  before a question is sent. The answer says it couldn't use their data. The weekly run also leaves
  out earlier findings that cite them;
- shares, the web pages and people's own assistants over MCP work as before.

The route will be Claude on Amazon Bedrock in an EU region, after the beta (owner decision, 24
December 2026). The owner creates the AWS account. EU accounts get no insights until then.

To open it, add an EU provider in `modelFor` and its route. It may then take `us` data as well.

### The one-time permission

Owner decision, 23 December 2026: nothing is sent until the person agrees, once, and they can turn
it off. `modelFor` checks it right before **every** request, so no caller can skip it and turning it
off stops an answer or a run half way. It holds for the stand-in too, so tests and staging go
through the same step.

- **What is stored** (the person's own store, `agent_permission`): the company, the version of the
  words shown, and when it was given and ended. Another company or a new version asks again. Deleting
  the account deletes it.
- **The words** are in `core/agent-permission.js`, sent with every read. Change the version when
  their meaning changes, and keep `core/privacy.js` in step.
- `GET /api/cloud/agent/permission` (`myselfmd_agent_permission`) returns `{allowed, status,
ask_enabled, insights_enabled, provider, version, text: {title, body[], agree, decline}, agreed_at, turned_off_at}`.
- `POST /api/cloud/agent/permission` with `{allow: true, provider, version}`, copied from the read, turns it on. 409
  `changed` when they are no longer current. Only the person on the website can: an assistant gets
  403 `handoff_required`; a child 403 `not_available`; an EU account 403 `not_in_region`.
- `POST {allow: false}` (`myselfmd_turn_off_agent`) turns it off. An assistant may do this for the
  person, since it only sends less.
- **Without it:** asking answers 403 `permission_needed` and the weekly run ends as `no_permission`,
  both before anything is read. `GET /api/cloud/agent/use` has `status: "needs_permission"`. Insights
  already written stay.
- **It covers what the person shares too** (owner decision, 24 December 2026). Someone's shared data
  is read for a relative's insights or answer, and sent, only if that someone has agreed to the same
  company in today's words and hasn't turned it off. `peopleSharing` leaves the others out before
  anything is read, `ask` checks everyone in `about` again right before each request (one who turned
  it off meanwhile fails the run, which is tried again without them), and a finding about someone who
  turned it off while the model wrote isn't stored. Findings already written stay while the share
  lasts. Shares, the web pages and people's own assistants over MCP don't depend on it.

**Claude** (`worker/cloud/claude.js`) answers wherever the `ANTHROPIC_API_KEY` secret is set and
`MODEL_STAND_IN` isn't, except on myself.md: `modelFor` refuses it there until the isolation tests pass with the real model, and
turning it on is a code change. On staging the key goes in `.local/staging/secrets.json`. Staging
uses it once `MODEL_STAND_IN` is removed from `wrangler.staging.jsonc` and deployed.

- Claude Opus 5.6 at medium effort, structured output, no tools, one message. To be measured
  against cheaper models and lower effort before launch.
- A safety refusal is tried once more on the model Anthropic picks. Any other incomplete answer
  counts as failed. Its tokens are in the log line, and the question counts towards the month.
- The request carries no account id or other identifier. SDK logging is off.
- Anthropic deletes API data within 30 days, keeps flagged content for up to 2 years, and doesn't
  train on it by default. Opus 5.6 can't be used with zero retention without Anthropic's approval.
- `core/privacy.js`, "Weekly insights", tells people all this. Keep it true when what is
  sent, the provider or the retention changes.
- A child's shared data is still never sent: their guardian's notice names no model provider.

`MODEL_STAND_IN=1` wins over a key and gives a stand-in that returns the patterns in fixed words. It is for local
fixtures and synthetic staging, and is refused on myself.md.

## Stored insights

An insight belongs to the person it was written for and is stored in that person's `CloudStore`
(`worker/cloud/insights-schema.js`, with its own version table). It is never listed for anyone
else, even when it cites their data. A row holds the finding (text, apps, basis) and its citations
in the contract's form, `inputs: [{owner, record_ids}]`.

- **Storing** (`storeInsights(env, account, findings, now)`, `worker/cloud/insights.js`): a finding
  is dropped unless it is well formed and the person's `scheduled` agent may read every record it
  cites at that moment. Up to 512 records per owner, up to 7 owners.
- **Viewing** (`visibleInsights`): every citation is checked again with `insightVisibleTo` on every
  view, by every reader. One record that is deleted or no longer shared hides the whole finding.
  The response doesn't say that anything was hidden. Below the age of digital consent the list is empty.
- **Hide from my view** also hides findings that cite the hidden person.
- **Names** aren't stored: the text says `{{person:1}}` for the first cited owner who isn't the
  viewer, and the current sharing name replaces it when shown ("Someone" without one).
- **Deleting:** the owner's delete removes, in the same transaction, their stored findings that
  cite a deleted record; deleting everything removes all of them. A finding in someone else's
  store that cites the deleted records stops showing at once, and its row goes within 12 weeks.
  Account deletion drops the whole store.
- **Kept** 12 weeks: older ones are removed when a run stores new ones.
- In "export everything" (`insights-export.js`): only findings that cite nothing but the person's own
  current records. The ones built on shared data are shown in the app but never put in the zip.

### `GET /api/cloud/insights?limit=20`

Newest first, `limit` 1 to 50. Same result for the web page and for `myselfmd_list_insights {limit?}`.

```json
{
  "insights": [
    {
      "id": "ins_…",
      "created_at": "2026-12-21T06:00:00.000Z",
      "text": "You and Riley both sleep less on Sunday nights.",
      "apps": ["health_md"],
      "basis": "Based on 8 of the last 30 nights · 16 records cited · Uses data shared by Riley · hidden if they stop sharing",
      "people": [{ "id": "<handle>", "name": "Riley", "initial": "R" }]
    }
  ],
  "note": "Patterns in your data, not medical advice."
}
```

### `GET /api/cloud/insights/:id`

One insight, for the web page and `myselfmd_get_insight {id}`: the list's item, `note`, and
`sources`, what its cited records are. No values and no record ids; an assistant reads the values
with `myselfmd_read_shared_data`, where the read is checked and logged as usual.

```json
"sources": [
  { "person": null, "app": "health_md", "metric_ids": ["…"], "records": 8, "first_date": "2026-11-01", "last_date": "2026-12-20" },
  { "person": { "id": "<handle>", "name": "Riley", "initial": "R" }, "app": "health_md", "…": "…" }
]
```

`person` is null for the viewer's own data. Someone else's sources appear in their "Who looked at my
data" as a `catalog` read, and only when the insight is shown. The rule is the list's: every cited record is checked on
every view (`citedSources`, `worker/cloud/read.js`, the same check as `citedVisible`). An unknown id,
someone else's insight, one that cites someone hidden, a stopped share or a deleted record, and any
insight below the age of digital consent all answer the same 404.

`npm run verify:insights` checks all of this, the weekly run included, on the real `CloudStore` and Read API with synthetic
data.

# myself.md Cloud: agents and insights

Owner: the agents workstream (branch `cloud-agents`). Started 23 December 2026. Sources: the design
doc's Agents section and [read-api.md](read-api.md) ("Insight visibility").

An agent acts for one person and sees what that person may see: their own data from the three
apps, plus what others share with them. It reads only through `CloudStore.readAs`, never a store's
tables, and it can't share, delete or change anything.

| Part                                                         | State       |
| ------------------------------------------------------------ | ----------- |
| Stored insights, `GET /api/cloud/insights`, MCP list tool    | Built       |
| Weekly job that writes insights (Claude API)                 | Not started |
| Ask your data (`POST /api/cloud/agent/ask`)                  | Not started |
| Connected assistants (`GET /api/cloud/assistants`), MCP read | Not started |
| Agent allowance used this month, cost per user               | Not started |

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
  The response doesn't say that anything was hidden. A child's outside assistant sees none.
- **Hide from my view** also hides findings that cite the hidden person.
- **Names** aren't stored: the text says `{{person:1}}` for the first cited owner who isn't the
  viewer, and the current sharing name replaces it when shown ("Someone" without one).
- **Deleting:** the owner's delete removes, in the same transaction, their stored findings that
  cite a deleted record; deleting everything removes all of them. A finding in someone else's
  store that cites the deleted records stops showing at once, and its row goes within 12 weeks.
  Account deletion drops the whole store.
- **Kept** 12 weeks: older ones are removed when a run stores new ones.
- Not yet in "export everything" (ingest's `export.js`).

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

`npm run verify:insights` checks all of this on the real `CloudStore` and Read API with synthetic
data.

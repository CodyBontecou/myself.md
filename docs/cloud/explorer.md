# Health explorer

The part of the web app where a person looks through their own health data: Me, Metrics, a page per
metric, Days, a page per day, Patterns and Reviews. It is offered on a Health.md host only
(`HEALTHMD_WEB` in the bundle, `explorerRequest` and `registerExplorerTools` in the Worker).

Owner decisions, 2026-12-28: compare a person only with their own usual, never with goals or
published health ranges; patterns come from arithmetic, not AI; notes are private, are stored in the
cloud and are in the export; assistants can read notes and never write them.

## Rules

- **Usual range:** 8 of every 10 days (10th to 90th percentile) over the 90 days before the day
  compared, which is not itself included. It needs 21 days with data; before that the pages say
  there aren't enough days. A value is compared as it is shown, after rounding.
- **A night** belongs to the evening it begins (`core/daily-names.js`).
- **A day page** runs from 6 am to 9 am the next morning, so it ends with the night that follows.
- **Missing days** are left out of every average and drawn as gaps, never zero.
- **Patterns** cover the last 8 weeks: a fixed list of pairs, weekdays, and the last 4 weeks with
  the 4 before. The thresholds are in `core/explore-review.js`. Pairs that showed nothing are listed
  too. The wording says two things went together, not that one caused the other.
- **Units** are the ones Health.md exports, which are metric.

The rules live in `core/explore.js`, `core/explore-review.js` and `core/day-timeline.js`, used by the
page and the Worker alike; the metrics are in `core/explorer-metrics.js`.

## Routes

All are the signed-in person's own data. A child's assistant below the age of digital consent is
refused. Assistants get 403 `handoff_required` for the three that write.

| Route                                                                  | Answer                                                                                              |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `GET /api/cloud/daily?start&end[&metric=…]`                            | `metrics: [{metric_id, name, group, unit, days}]`, `pins`, `first_date`, `sent_by`, `pending_days`  |
| `GET /api/cloud/day?date[&timezone]`                                   | `sleep`, `heart` (5 minute averages), `steps` (half hours), `workouts`, in minutes from `starts_at` |
| `GET /api/cloud/patterns[?today]`                                      | The patterns found and the pairs that showed nothing                                                |
| `GET /api/cloud/review?period[&today]`                                 | A week (`2026-W51`), month (`2026-12`) or year (`2026`) as Markdown                                 |
| `GET /api/cloud/notes[?start&end]`                                     | `notes: [{date, text}]`                                                                             |
| `PUT /api/cloud/notes/:date` `{text}`, `DELETE /api/cloud/notes/:date` | One note a day, up to 4,000 characters                                                              |
| `PUT /api/cloud/pins` `{metric_ids}`                                   | Up to 12 metrics, in order                                                                          |

`pending_days` above 0 means older days had no sealed values yet and this request read as many files
as it may (24). Asking again continues. It reaches 0 at once when the sealed values are filled in
([series-index.md](series-index.md), `SERIES_VALUES_BACKFILL`).

## Storage

`day_notes` holds each note encrypted with the account's key, bound to its date; `explorer_pins`
holds metric ids. "Delete everything" removes both. Deleting a date range of app data keeps notes,
which each have their own delete. The export has `notes/<year>.md` and `account/explorer.json`.
A share never includes notes.

## Checks

`npm run verify:health-explorer` (synthetic data), `node scripts/measure-explorer.js [days]` for
timings, and the Argent tests `.argent/e2e/cloud-explorer-*.yaml`.

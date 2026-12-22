# myself.md Cloud: sharing categories and sensitivity

`core/metric-registry.js` places every stored metric id in one sharing category. The category
decides two things: what "Some" means in the share screen, and the contract sensitivity class.
The Read API calls `recordSensitivity(metric_ids)` on every read, so the owner index stores
metric ids only. A change here applies to data that is already stored, with no reindex.

`npm run verify:data-share` checks it against the contract: every record in the contract
vectors gets the same sensitivity from this registry. It also checks that every category in the
Health.md registry is placed somewhere, so a new upstream category fails the check instead of
being shared by accident.

## Categories

| Category      | Class (off under "All") | Comes from                                                                                        |
| ------------- | ----------------------- | ------------------------------------------------------------------------------------------------- |
| Activity      | none                    | Activity, Mobility, Cycling                                                                       |
| Workouts      | none                    | Workouts (routes go to Places)                                                                    |
| Sleep         | none                    | Sleep                                                                                             |
| Heart         | none                    | Heart, Vitals, Respiratory                                                                        |
| Body          | none                    | Body, Body Measurements, Hearing; daylight, UV, handwashing, toothbrushing, water                 |
| Nutrition     | none                    | Nutrition, Vitamins, Minerals                                                                     |
| Mindfulness   | none                    | Mindful minutes and sessions                                                                      |
| Screen time   | none                    | `screentime.md.device-day#*`                                                                      |
| Places        | `location`              | `whereday.visits#visit`, `whereday.points#point`, workout and exercise routes                     |
| Cycle         | `reproductive_health`   | Reproductive Health                                                                               |
| Mental health | `mental_health`         | State of mind, mood, valence, emotions, GAD-7, PHQ-9                                              |
| Symptoms      | `symptoms`              | Symptoms; number of falls                                                                         |
| Clinical      | `clinical`              | Clinical Records, Clinical Documents, Vision prescriptions; audiograms, inhaler, insulin, alcohol |
| Medications   | `medications`           | Medications                                                                                       |

**Unclassified** (hidden under "All" until the owner names the metric): provider sidecars
(`provider:*`, e.g. WHOOP), unknown `health_data` sections, and any selection id or wire type the
Health.md registry doesn't list.

## Judgment calls for owner review

These are placements the Health.md registry doesn't decide. Each errs toward hiding:

- Mood and mental-health assessments sit under "Mindfulness" in the Health.md registry. Here
  they are Mental health (sensitive), and mindful minutes stay in Mindfulness.
- Blood alcohol, alcoholic beverages, insulin delivery, inhaler usage and audiograms are Clinical
  (sensitive), not Body or Heart.
- Blood glucose and blood pressure stay in Heart (non-sensitive), as in the registry's Vitals.
- WHOOP and other provider data are unclassified, so the owner has to name them.
- Android raw records are looked up by wire type in the Android selection-id table. A wire type
  that isn't a selection id is unclassified until the Health.md Android contract lists them.

## Data

`core/metric-registry-data.js` is generated from health-md
`apps/cli/crates/healthmd-mcp/assets/metric-registry-v1.json` (its sha256 is in the file
header) by `node scripts/generate-metric-registry.js <path>`. It holds only selection id →
registry category for each platform.

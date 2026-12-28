# myself.md: what we hold about a person, and what "download all my data" includes

Every table the Worker and its Durable Objects create, where it lives, what it holds about the
person, and where it goes in the download (`POST /api/cloud/export`, storage-api.md). `npm run
verify:data-inventory` fails when a table in the code is missing here or a row here names a table
that no longer exists, so a new table needs a decision before it ships.

**In the download** says where the rows go in the zip, or why they stay out:

- `data/…`: uploaded artifacts and insights (built; storage-api.md).
- `account/<file>.json`: account records, one file per area, rows of this person only.
- **no: secret**: credentials, token hashes, signing keys. Including them would let the file
  act as a login, so the download names what exists (for example "3 upload credentials, last
  used …") without the secret.
- **no: not the person's**: rows about the service or about other people.
- **no: derived**: indexes rebuilt from data already in the download.
- **no: in progress**: state of a running job, gone when it ends.

Rows in `account/` follow the person's view: their own rows, and for shared things (a family,
a share) only what the person could already see in the app. `account/sharing.json` and
`account/family.json` come from sharing's `sharingExport(env, me)` (worker/cloud/sharing-export.js),
so their visibility rules stay in one place with the pages'.

## Sign-in (IDENTITY global, IDENTITY_EU people; identity-eu-plan.md)

| Table                  | Where                       | Holds                                                                                               | In the download                                        |
| ---------------------- | --------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `user`                 | people (stand-in in global) | name, email, picture, created                                                                       | `account/sign-in.json`                                 |
| `account`              | people                      | linked sign-in providers and their account ids; encrypted provider tokens                           | `account/sign-in.json` without tokens or password hash |
| `session`              | people (stand-in in global) | sign-ins: created, expires, IP address, browser; 30 days after last use, expired rows deleted daily | `account/sign-in.json` without the token               |
| `verification`         | people                      | sign-in codes valid for minutes                                                                     | no: secret                                             |
| `oauthConsent`         | global                      | apps and assistants the person allowed, scopes, when                                                | `account/authorized-apps.json`                         |
| `oauthAccessToken`     | global                      | short-lived tokens of those apps                                                                    | no: secret (counted in `authorized-apps.json`)         |
| `oauthRefreshToken`    | global                      | long-lived tokens of those apps                                                                     | no: secret (counted, with last use)                    |
| `oauthClient`          | global                      | registered apps (dynamic registration is anonymous)                                                 | no: not the person's (named in `authorized-apps.json`) |
| `oauthClientAssertion` | global                      | client assertion replay guard                                                                       | no: not the person's                                   |
| `oauthClientResource`  | global                      | which resources a client may ask for                                                                | no: not the person's                                   |
| `oauthResource`        | global                      | the service's resources                                                                             | no: not the person's                                   |
| `jwks`                 | global                      | signing keys                                                                                        | no: secret                                             |
| `rateLimit`            | global                      | keyed hashes and counts, not linkable to a person                                                   | no: not the person's                                   |
| `reviewer_access`      | global                      | the app-review reviewer switch                                                                      | no: not the person's                                   |

## Cloud directory (DIRECTORY)

| Table                   | Where     | Holds                                                                                                                       | In the download                                                                            |
| ----------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `cloud_accounts`        | DIRECTORY | account id, sign-in subject, region, created                                                                                | `account/account.json`                                                                     |
| `cloud_purchases`       | DIRECTORY | purchases that give Cloud access: store, product, expiry, revoked                                                           | `account/purchases.json`                                                                   |
| `cloud_credentials`     | DIRECTORY | upload credential hashes                                                                                                    | no: secret (counted per connection in `manifest.json`)                                     |
| `consent_gates`         | DIRECTORY | accounts whose collection waits for a guardian's consent                                                                    | no: derived (the consent state is in `account/family.json`)                                |
| `beta_accounts`         | DIRECTORY | accounts the owner put on the family beta (id and when)                                                                     | no: not the person's (the owner's beta list; the beta plan is in `account/purchases.json`) |
| `cloud_purchase_checks` | DIRECTORY | when each store purchase was last asked again and the answer; for Google, the purchase token sealed with `CLOUD_MASTER_KEY` | `account/purchases.json` (`rechecked_at`, `recheck`; the token is secret)                  |
| `sign_in_hosts`         | DIRECTORY | the host (brand) each sign-in subject last signed in on, and when; the brand of emails sent without a request               | `account/account.json` (`last_sign_in_host`)                                               |
| `cloud_access_ended`    | DIRECTORY | when paid access ended, the deletion date, the emails' outcomes, the deletion's job                                         | `account/purchases.json` (`access_ended`)                                                  |
| `invite_routes`         | DIRECTORY | invite token hashes routed to the owner                                                                                     | no: secret (the invites are in `account/sharing.json`)                                     |
| `tickets`               | DIRECTORY | one-time purchase hand-off ticket hashes                                                                                    | no: secret                                                                                 |
| `accounts`              | DIRECTORY | which legacy subjects were imported                                                                                         | no: not the person's (an operations marker)                                                |

## Sharing and family (SHARING_DIRECTORY, EU; sharing-api.md)

| Table               | Where             | Holds                                                                                 | In the download                                                                                                                                                                                  |
| ------------------- | ----------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cloud_profiles`    | SHARING_DIRECTORY | the name shown to people the person shares with                                       | `account/sharing.json`                                                                                                                                                                           |
| `share_edges`       | SHARING_DIRECTORY | routing hints for shares (the shares themselves are in the owner's store)             | no: derived (`account/sharing.json` has the shares from the store: mine as `GET /api/cloud/shares` shows them, and shared with me as `GET /api/cloud/shared-with-me` shows them)                 |
| `shared_hidden`     | SHARING_DIRECTORY | owners the person hid from "Shared with me"                                           | `account/sharing.json` (the hidden flag on what is shared with me)                                                                                                                               |
| `families`          | SHARING_DIRECTORY | the person's family and its organizer                                                 | `account/family.json`                                                                                                                                                                            |
| `family_names`      | SHARING_DIRECTORY | the family's name                                                                     | `account/family.json`                                                                                                                                                                            |
| `family_members`    | SHARING_DIRECTORY | role, guardian, consent age reached, joined                                           | `account/family.json` as `GET /api/cloud/family` shows it: own row, other members, and for a guardian their wards under the consent age                                                          |
| `family_invites`    | SHARING_DIRECTORY | invites the organizer sent: role, birth month and country of an invited child, status | `account/family.json` as the organizer's page shows them (id, role, created, expires); no token hash, birth month or country                                                                     |
| `minor_ages`        | SHARING_DIRECTORY | a child's birth month and country, until the age of digital consent                   | `account/family.json` of the child, and of their guardian while the child is under the consent age; nowhere else                                                                                 |
| `guardian_consents` | SHARING_DIRECTORY | consents for a child: purpose, method, evidence reference, status, dates              | `account/family.json` as the page shows them: to the guardian about their ward (with the evidence reference, a payment reference, never a card or ID); to the child only their own consent state |

## The person's Cloud store (CloudStore Durable Object, the account's region)

| Table                     | Where      | Holds                                                                                                     | In the download                                                                                      |
| ------------------------- | ---------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `blobs`                   | CloudStore | uploaded artifacts (encrypted in R2)                                                                      | `data/` (built)                                                                                      |
| `revisions`               | CloudStore | every upload of a day: app, kind, completeness                                                            | `manifest.json` (built)                                                                              |
| `connections`             | CloudStore | connected apps: device, platform, schedule, last upload, last failure                                     | `manifest.json` (built)                                                                              |
| `credentials`             | CloudStore | upload credential hashes per connection                                                                   | no: secret (counted in `manifest.json`)                                                              |
| `clinic_connections`      | CloudStore | clinic daily connections phones reported: clinic name, endpoint host, data types, send time, state        | `account/clinics.json`                                                                               |
| `insights`                | CloudStore | findings written from the person's data                                                                   | `insights/` (built)                                                                                  |
| `insight_runs`            | CloudStore | when weekly findings ran                                                                                  | `account/assistants.json`                                                                            |
| `agent_permission`        | CloudStore | the person's choice about the in-web assistant: provider, version, dates                                  | `account/assistants.json`                                                                            |
| `agent_use`               | CloudStore | questions asked per month                                                                                 | `account/assistants.json`                                                                            |
| `sharing_shares`          | CloudStore | shares the person made: audience, what, until                                                             | `account/sharing.json` (as `GET /api/cloud/shares` shows them)                                       |
| `sharing_invites`         | CloudStore | share invites the person sent, without token hash                                                         | `account/sharing.json`                                                                               |
| `sharing_access_log`      | CloudStore | who read the person's shared data, when, what categories; kept one year, then deleted (the store's alarm) | `account/sharing.json` in full; viewers as the app shows them (names and handles, never account ids) |
| `sharing_consent_gate`    | CloudStore | whether collection waits for a guardian                                                                   | no: derived (the consent state is in `account/family.json`)                                          |
| `sharing_owner`           | CloudStore | the store's account id                                                                                    | `account/account.json`                                                                               |
| `jobs`                    | CloudStore | deletes and exports the person ran                                                                        | `account/jobs.json`                                                                                  |
| `deleted_blobs`           | CloudStore | hashes of deleted uploads, so they stay deleted                                                           | `account/jobs.json` (count only)                                                                     |
| `day_notes`               | CloudStore | notes the person wrote about their days, encrypted                                                        | `notes/<year>.md`                                                                                    |
| `explorer_pins`           | CloudStore | which metrics the person pinned to Me                                                                     | `account/explorer.json`                                                                              |
| `late_use`                | CloudStore | late phone use minutes per evening (from screentime uploads)                                              | no: derived (from `data/`)                                                                           |
| `late_use_dirty`          | CloudStore | evenings to recompute                                                                                     | no: in progress                                                                                      |
| `records`                 | CloudStore | old index of records in uploads; dropped once the series backfill is done                                 | no: derived                                                                                          |
| `record_lookup`           | CloudStore | record id to series index                                                                                 | no: derived                                                                                          |
| `series`                  | CloudStore | per-series index                                                                                          | no: derived                                                                                          |
| `artifact_metrics`        | CloudStore | metrics per upload                                                                                        | no: derived                                                                                          |
| `superseded`              | CloudStore | which upload replaced which                                                                               | no: derived (in `manifest.json` revisions)                                                           |
| `meta`                    | CloudStore | region, wrapped data key                                                                                  | no: secret                                                                                           |
| `object_garbage`          | CloudStore | R2 objects waiting for removal                                                                            | no: in progress                                                                                      |
| `pending_writes`          | CloudStore | R2 copies a running delete is writing, until its commit takes them                                        | no: in progress                                                                                      |
| `delete_jobs`             | CloudStore | deletes accepted and not yet finished: selection, progress, retry reason                                  | no: in progress (each also has its `jobs` row, which is in `account/jobs.json`)                      |
| `export_state`            | CloudStore | the running export                                                                                        | no: in progress                                                                                      |
| `export_entries`          | CloudStore | the running export's file list                                                                            | no: in progress                                                                                      |
| `export_account`          | CloudStore | the running export's account files, in chunks                                                             | no: in progress                                                                                      |
| `schema_version`          | CloudStore | store schema version                                                                                      | no: not the person's                                                                                 |
| `insights_schema_version` | CloudStore | insights schema version                                                                                   | no: not the person's                                                                                 |
| `sharing_schema_version`  | CloudStore | sharing schema version                                                                                    | no: not the person's                                                                                 |

## The person's account (MyselfAccount Durable Object; the phone app before Cloud)

| Table                      | Where                         | Holds                                                              | In the download                                           |
| -------------------------- | ----------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------- |
| `exports`                  | MyselfAccount                 | files the phone uploaded to hosted storage before Cloud, encrypted | `legacy/exports/<device>/<profile>/<day>.<format>`        |
| `devices`                  | MyselfAccount                 | paired phones: name, created                                       | `account/devices.json`                                    |
| `pairings`                 | MyselfAccount                 | pairing code hashes                                                | no: secret                                                |
| `upload_keys`              | MyselfAccount                 | upload key hashes                                                  | no: secret                                                |
| `watches`                  | MyselfAccount                 | paired watches; token hash                                         | `account/devices.json` without the hash                   |
| `profile_sync`             | MyselfAccount                 | export profiles synced from the phone                              | `account/devices.json`                                    |
| `export_schedules`         | MyselfAccount                 | export schedules per device                                        | `account/devices.json`                                    |
| `export_schedule_requests` | MyselfAccount                 | schedule changes waiting for the phone                             | `account/devices.json`                                    |
| `activity`                 | MyselfAccount                 | the account's history (what ran, when), encrypted                  | `account/history.json`                                    |
| `agents`                   | MyselfAccount                 | assistants that connected over MCP, blocked or not, last seen      | `account/authorized-apps-before-cloud.json`               |
| `cloud_access`             | MyselfAccount                 | data grants to assistants: device, profile, selection              | `account/authorized-apps-before-cloud.json`               |
| `cloud_writes`             | MyselfAccount                 | receipts of assistant requests to the phone, for safe retries      | `account/history.json`                                    |
| `screen_time_experiments`  | MyselfAccount                 | screen time experiments the person set up                          | `account/experiments.json`                                |
| `screen_time_reflections`  | MyselfAccount                 | screen time reflections the person wrote                           | `account/experiments.json`                                |
| `strands_experiments`      | MyselfAccount                 | Strands experiments the person set up                              | `account/experiments.json`                                |
| `billing_purchases`        | MyselfAccount, MyselfPurchase | verified purchases (store, id); store receipt                      | `account/purchases-before-cloud.json` without the receipt |
| `billing_grants`           | MyselfAccount, MyselfPurchase | what a purchase unlocked                                           | `account/purchases-before-cloud.json`                     |
| `billing_claims`           | MyselfAccount, MyselfPurchase | purchase claim tickets                                             | no: secret                                                |
| `billing_uses`             | MyselfAccount                 | uses of a purchase                                                 | `account/purchases-before-cloud.json`                     |
| `cloud_subscriptions`      | MyselfAccount                 | hosted storage subscriptions: plan, period, status, expiry         | `account/purchases-before-cloud.json`                     |
| `cloud_lapses`             | MyselfAccount                 | storage lapse: started, deletion date                              | `account/purchases-before-cloud.json`                     |
| `cloud_notices`            | MyselfAccount                 | notices sent (lapse, deletion): kind, channel, when                | `account/purchases-before-cloud.json`                     |
| `cloud_revocations`        | MyselfAccount                 | refunds that ended storage                                         | `account/purchases-before-cloud.json`                     |
| `cloud_owners`             | MyselfPurchase                | which account owns a purchase (key hash)                           | no: secret                                                |
| `phone_queue`              | queue consumer                | phone requests in flight                                           | no: in progress                                           |
| `import_batches`           | importer                      | imported batch ids                                                 | no: not the person's                                      |

## Analytics (ANALYTICS; only with the person's consent)

| Table                   | Where     | Holds                                                    | In the download                   |
| ----------------------- | --------- | -------------------------------------------------------- | --------------------------------- |
| `analytics_preferences` | ANALYTICS | the person's analytics choice                            | `account/analytics.json`          |
| `analytics_aliases`     | ANALYTICS | anonymous ids linked to the person                       | `account/analytics.json`          |
| `analytics_events`      | ANALYTICS | usage events linked to the person or their anonymous ids | `account/analytics.json`          |
| `analytics_revocations` | ANALYTICS | anonymous ids withdrawn from analytics                   | no: not linkable after withdrawal |

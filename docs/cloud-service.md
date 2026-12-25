# Cloud service

Protocol naming migration was applied to production on 10 October 2026. The new issuer, scope, callback and client IDs, provider prerequisites, and verification steps are in [protocol migration](protocol-migration.md). The deployment history below records the original identifiers; its old URLs and client names are historical. The owner subsequently authorized deleting the old hosted storage; current account partitions use the canonical issuer and fresh Durable Object classes. Updated native binaries still require distribution.

Profiles choose one destination: local JSON/JSONL files, an HTTPS POST endpoint, or the paired cloud service. Manual and scheduled exports use the same daily writer. Local and HTTPS exports write every selected format; cloud exports upload JSONL grouped by day using the selected file policy, so choosing both formats does not double cloud storage. Local files remain in Documents; remote files stage in cache and are removed after successful delivery. Agent permissions control access to selected records in existing and future cloud exports. Phone edits apply after synchronization; owner-dashboard permission and type revocations apply immediately, while grants wait for phone confirmation. Stored files remain until deletion or replacement.

## Cloud upload and access

Saving Cloud as a profile’s export destination allows uploads. Before its first manual export or automatic-export opt-in/execution, the signed-in phone automatically creates a random, hashed, upload-only credential bound to the account, connected device and profile, with a 30-day inactivity deadline aligned to the phone login. Foreground use renews already-approved credentials automatically; delivery also reconciles them to the saved foreground deadline, without extending inactivity. An authenticated owned phone can resume an expired approval after login; rotation revokes the previous token. Hashed expired approvals are retained for this renewal, while their tokens remain unusable for uploads until renewed. It is stored in device secure storage with after-first-unlock accessibility so background work does not need the OAuth Keychain. Credential rotation revokes the previous token without changing confirmed Agent permissions or selected types. Disconnecting the device rejects further uploads. The matching profile’s confirmed Health, Screen time and Location Agent permissions are the single gate for reading stored cloud records. All-off and unsynced profiles deny reads; Logs alone grants no cloud data. Legacy sharing writes return 410 and direct owners to Agent permissions.

Uploading uses `POST /api/cloud/uploads` for profile/manifest metadata followed by `PUT /api/cloud/uploads/:id` for raw JSON or JSONL bytes, using `Authorization: Upload <credential>`. Only valid complete uploads become readable. The server keeps one file per device, profile, day and schema: a committed upload of either format replaces that day's previous file, including a JSON copy from older phones that uploaded both formats. Daily replacements keep the previous completed file until the new upload validates and commits. Older competing uploads cannot replace newer completed files. Failed schedules retain their original profile/date snapshots and retry; an interrupted HTTP delivery can have reached the recipient even when its acknowledgment was lost, so HTTP recipients should reconcile repeated daily exports.

Cloud limits are 16 MiB and 50,000 records per file and the account's cloud capacity: 100 MB (100,000,000 bytes) with verified Lifetime access, or 100 GB with an entitled Cloud subscription (see [hosted storage plans](#hosted-storage-plans)). The export-count cap is `max(128, ceil(limitBytes / 1_000_000_000) * 128)`: 128 for included storage and 12,800 for 100 GB. Stored and staged exports share this cap; admission discounts only the completed daily export being replaced, allowing at most one extra row while a replacement validates. A downgrade preserves existing files even above the new count/byte cap, but blocks new uploads until they fit. Uploads require either verified Lifetime included storage or an active/grace Cloud subscription; Cloud does not require Lifetime. Storage usage counts committed export payload bytes, excluding encryption overhead and index metadata. Completed files stay until deletion or replacement, including account deletion; the only automatic deletions are the paid-storage lapse and Lifetime refund rules below. Unfinished uploads expire after one hour during cloud operations. Upload replacement and deletion release logical quota. JSON/JSONL content and manifests are encrypted using AES-256-GCM with account/export identity as authenticated data. With R2 configured, encrypted content is stored in a private R2 bucket; manifests and index metadata (account, device, profile ID, date, format, size, creation time) remain in SQLite. Without R2, self-hosted instances retain the encrypted SQLite content backend. The service decrypts records for authorized requests; its encryption key must be backed up separately from data volumes.

### Cloud file policy

Output → When files exist applies to manual and scheduled Cloud exports as well as local files. Replace and Append target the most recently published file for the same owner/device/profile/day/schema; New file retains every run as a separate snapshot. Older snapshots are preserved. Skip leaves the latest matching file intact. Append combines records and manifest metadata, keeps partial status and can duplicate records from repeated full-day snapshots. Legacy stored JSON can be appended into JSONL without dropping records. Cloud retains its 16 MiB and 50,000-record file limits; accumulated metadata is limited to 1 MiB. Exceeding a bound or quota leaves the existing file unchanged.

Upload starts use the manifest’s reserved `billingOperationId` plus day and format as a retry identity. Repeated starts return the same staged ID or a `completed` receipt with the committed ID, final count, bytes and partial flag. Compatible phones honor a completed receipt without another PUT. A committed result remains acknowledged after later replacement/deletion, preventing retries from recreating removed data. A new export operation is required for a new effect. Receipts store scoped hashes and result metadata in `cloud_writes`; backup/migration includes them, and account erasure removes them. `exports.upload_hash` identifies incoming bytes independently of the combined content checksum. Existing databases add these fields on initialization. Regenerate migration snapshots after initialization so their column lists match the current schema.

Append publishes only if the retained base has not changed during object I/O; conflicts can retry against the latest base. Authorization and quota are rechecked in the synchronous commit transaction. Encrypted R2 candidates and superseded objects follow the existing garbage queue. Stored-export listings expose write mode; owner reads/history use final counts and bytes, while MCP reads still filter records through current source grants.

## Private R2 storage

The server uses Cloudflare's [S3-compatible API and official JavaScript SDK](https://developers.cloudflare.com/r2/examples/aws/aws-sdk-js-v3/). Set all four values in `.env.cloud`: `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY`. Create an **Object Read & Write** [R2 API token](https://developers.cloudflare.com/r2/api/tokens/) restricted to this bucket. Leave public access disabled; do not configure a public domain, `r2.dev`, CORS, or client credentials. Object names contain random IDs, and payloads retain application encryption. The Western Europe location hint is a placement preference, not a residency guarantee.

Uploads validate records before sending encrypted bytes to R2, then recheck the upload credential, connected device, billing reservation, daily replacement ordering, and current quota before committing the database reference. Network failures return a retryable error and do not complete the billing use. Identical retries remain idempotent. Mobile, dashboard and MCP keep their existing routes and identifiers; MCP sharing selections and blocked-agent status are checked again after asynchronous reads. Dashboard exploration loads one export at a time and retains its record limits.

On startup, a background task backfills up to 128 existing files per minute. Each file's encrypted R2 copy is downloaded, compared byte for byte, and authenticated before its SQLite bytes are removed. Mixed SQLite/R2 reads work during migration; failures preserve the SQLite source and retry. Pending object keys are recorded before network writes. Replacement and deletion enqueue physical deletion durably; interrupted writes become eligible for garbage collection after one hour. A failed deletion retains its queue entry. Account-owned explicit deletion waits for R2 deletion before acknowledging success; a provider failure preserves the database entry for retry.

Before enabling R2 on an existing instance, back up the encryption key separately and make a consistent database backup using the **new image** with R2 settings still absent:

```sh
# Run in the service container with its existing DATA_DIR and encryption key.
node scripts/cloud-storage.js backup /data/cloud-pre-r2.sqlite
# Then configure R2 credentials and restart with the same database and key.
node scripts/cloud-storage.js status
node scripts/cloud-storage.js migrate
```

The backup command uses SQLite's online backup API and restricts file permissions; copy the backup outside the host as part of normal backup operations. `migrate` is optional because the server resumes backfill automatically. `status` reports counts and bytes, without account identifiers or records. Run `npm run cloud:storage -- <command>` for local administration using `.env.cloud`; set `DATA_DIR` to the actual database directory. These commands are operator tools, not app/MCP capabilities.

For Fly, `npm run cloud:fly:prepare` creates `.local/fly-r2.secrets` as well as the existing secret files. Import **only the R2 file** to avoid overwriting unrelated deployed secrets, then deploy:

```sh
fly secrets import --app qr-connect-cloud-cody --stage < .local/fly-r2.secrets
npm run cloud:fly:deploy
fly ssh console --app qr-connect-cloud-cody --command 'node scripts/cloud-storage.js status'
```

Rollback requires stopping all service writers and the background migration worker. With the same database, encryption key and R2 credentials, run `node scripts/cloud-storage.js restore` in an offline maintenance container against the mounted volume. Confirm `status` reports `r2Files: 0` before removing R2 settings and restarting. Restore downloads and authenticates objects before committing SQLite bytes; it can be retried after interruption. Use the updated image for rollback because the schema includes R2 columns; deploying an older image directly is unsafe. Restoring a pre-migration backup alone would discard exports created since that backup. Do not delete the bucket while any database or backup references its objects.

SQLite retains freed disk pages after migration. After a fresh backup, stop writers and run `node scripts/cloud-storage.js compact` to reclaim database file space. This does not reduce a provisioned Fly volume or its bill: the small SQLite/identity volumes remain necessary. R2 removes growing export content from that disk; API responses still travel through Fly. Back up SQLite, the private bucket and the encryption key together; a database snapshot alone does not contain R2 files.

Run `npm run verify:r2` for signed SDK requests against a synthetic local S3 endpoint, encrypted migration/rollback, interrupted uploads, concurrent retries, quota checks, retention/deletion, and authenticated HTTP/MCP access. `R2_TEST_ENDPOINT` is accepted only for a loopback HTTP endpoint with `ALLOW_HTTP_DEV=1`; it is never a production setting. Live bucket credentials are still required to verify a production deployment.

### Hosted storage plans

myself.md Cloud is one subscription: **100 GB for $7.99/month or $79.99/year (US)**. It includes unlimited app exports and queries while subscribed, with no Lifetime purchase required. The separate $19.99 Lifetime app unlock remains available and retains its promised 100 MB included allowance.

| Plan            | Capacity | US price                   | App Store products                                              | Google Play product (base plans `monthly`, `yearly`) |
| --------------- | -------- | -------------------------- | --------------------------------------------------------------- | ---------------------------------------------------- |
| myself.md Cloud | 100 GB   | $7.99/month or $79.99/year | `myself_md_cloud_100gb_monthly`, `myself_md_cloud_100gb_yearly` | `myself_md_cloud_100gb`                              |

Only this plan is supported for checkout, restore, notifications and entitlement verification. Legacy Cloud compatibility was removed at the owner’s request. Unsupported stored plans grant no Cloud capacity or app access; historical store records are not migrated or deleted.

Release requirements: create the new products/base plans with the prices above (iOS in the existing Cloud subscription group), complete store availability/review, retire old products from new sale using store-supported controls, deploy the shared backend and pricing, then distribute the compatible app. Store product configuration, approval, production deployment and real purchases are separate from local source verification. Checkout always uses localized store prices; missing products stay unavailable rather than charging another product or displaying a fabricated checkout price.

`core/cloud-plans.js` defines the single supported subscription, prices and store product IDs; `core/cloud-allowance.js` defines entitlement, capacity, lapse and deletion rules. The Node service, Workers account runtime, phone, dashboard, public pricing and MCP all import them. Checkout uses the localized store price; regional prices follow the purchasing-power model in [Google Play regional Lifetime pricing](lifetime-unlock.md#google-play-regional-lifetime-pricing).

A verified Cloud subscription independently unlocks app use and replaces any included allowance: capacity is the tier size, not 100 MB plus the tier. Without either entitlement, capacity is zero. Subscription-only app access expires at the recorded store deadline; it is never persisted as a native Lifetime purchase. The included allowance is not a trial, has no expiration and is funded by the lifetime purchase. Upload creation checks eligibility and capacity; commit rechecks both inside the same transaction that replaces daily files and accounts for their bytes. Concurrent uploads cannot commit beyond capacity; retries do not double-count. Pending metadata does not reserve capacity because the file size is known only when its contents arrive. Failed uploads leave no committed usage; unused R2 candidates follow the existing garbage-collection path. Commercial hosted plans are distinct from an operator's self-hosted server.

Purchases happen only in the phone app at `myselfmd://cloud-storage`. The app reads `GET /api/cloud/purchase-account` for a stable UUID derived server-side from the account subject and passes it as Apple `appAccountToken` or Google `obfuscatedAccountId`. It then sends `POST /api/cloud/subscription` with `{store, proof, productId}`: the signed JWS transaction on iOS or the purchase token on Android. The server verifies with the App Store Server API or Google `purchases.subscriptionsv2`, acknowledges Android subscriptions server-side, binds ownership and returns the updated status. The call is idempotent and also restores purchases. One Apple `originalTransactionId` or Google purchase chain (including `linkedPurchaseToken` upgrades) binds to exactly one account; a token belonging to another account is rejected. Family Sharing is off.

`GET /api/cloud/status`, the dashboard's `workspace.cloudStorage` and MCP `get_cloud_storage` return the same body: plan (`none`, `included`, or `cloud_100gb`), limit, used and available bytes, `overLimit`, the verified subscription (`plan`, `period`, `store`, `status`, `expiresAt`, `autoRenew`), the account app allowance (`appAccess`, with `lifetime: false` and `accessUntil` for subscription-only access), any pending lapse (`startedAt`, `deleteAt`, `targetBytes`, `bytesToDelete`), `plans` and a `handoff` with `appLink: myselfmd://cloud-storage`, user instructions and store subscription-management URLs. The dashboard and agents cannot purchase, change or cancel a subscription; they hand off to the app or store.

Subscription status is `active`, `grace`, `billing_retry`, `expired` or `revoked`. Only `active` and `grace` grant paid capacity, so storage continues through Apple's 16-day Billing Grace Period and Google's 7-day grace period and stops during Apple billing retry or Google account hold. Store server notifications re-read authoritative state: App Store Server Notifications V2 at `POST /api/store/apple/notifications` (signed payload verified, then status re-read from Apple) and Google Real-time developer notifications through Pub/Sub push at `POST /api/store/google/notifications` (OIDC bearer verified, then `subscriptionsv2.get`). Subscription renewal, expiry or refund never removes the lifetime app unlock.

Uploads that exceed the available capacity are blocked; reads, downloads and deletion continue.

When paid capacity ends and usage exceeds the remaining allowance (100 MB with Lifetime, zero otherwise), a 30-day lapse starts with `deleteAt` 30 days after the start and that remaining allowance as its target. If usage already fits, no lapse starts. Reminders go by push and email on day 0, day 23 (7 days left) and day 29 (1 day left). On day 30 the service deletes the oldest exports in one pass, ties broken by export ID, until usage fits the remaining allowance, then sends a deletion notice. Resubscribing or reducing usage to the remaining allowance before then cancels the lapse; an existing lapse keeps its original deadline. Phone files are never affected.

A store refund or revocation of a purchased Lifetime unlock (not a change to a complimentary grant) deletes all of the account's cloud exports immediately only if no active Cloud subscription remains, and sends a push and email notice. The notice tells the user to cancel any cloud subscription in store settings themselves; the service cannot cancel store subscriptions, and a verified Cloud subscription independently grants capacity and app access.

Notice text comes from `core/cloud-notices.js`. Push notifications carry `{type: 'cloud-storage', url: 'myselfmd://cloud-storage'}`. Email is sent from `support@myself.md` through the Cloudflare Email Service `EMAIL` Worker binding to the account's sign-in email. Failed deliveries are retried and recorded rather than dropped. The Node service runs the same verification, notification and lapse logic and reuses registered Expo push tokens, but has no Cloudflare email binding; missing email delivery is reported as undelivered and remains pending until a self-hosted transport is supplied.

### Store configuration

On 16 October 2026, the store APIs applied and read back 10 GB at $2.99/month or $29.99/year and 1 TB at $24.99/month or $249.99/year (US). Apple group `22481529` has 1 TB at level 1 and 10 GB at level 2, 175 territories and 700 current regional prices with no scheduled price rows. All four current native-resolution review screenshots are `COMPLETE`; the visible QA-fixtures banner and synthetic purchase limitations are disclosed in review notes. Products are `READY_TO_SUBMIT`, not Apple-approved or submitted for review. Google has four `ACTIVE` monthly/yearly base plans across 174 regions with verified prices, 7-day grace and 30-day hold. Regional prices retain the Lifetime affordability model. Old 1 GB Apple products have zero sale territories and future-territory availability off; Google base plans are `INACTIVE`. Records/prices and existing Google subscription cohorts are preserved; no purchase, cancellation, refund or cohort migration was performed. The deployed predecessor had no paid-subscription verifier or subscription table; external purchaser counts were not enumerated. Read-backs are retained under ignored `.local/store-subscriptions/apple-cutover-20261016-*` and `google-cutover-*`.

Worker `2af1aa7f-1896-4d26-80f1-0f2794eb5ea1` deployed the cloud catalog and subscription lifecycle to `myself.md` at 100% traffic. The scoped release uses commit `741edb1` plus the cloud source changes, excluding unrelated pending documentation-sidebar presentation. Static checks, cloud HTTP/MCP, real workerd and identity fixtures passed. An identity fixture compared a retry's naturally decreasing `expires_in` to its original value; it now compares token identity and non-increasing positive lifetime instead. Live checks verified public prices, dashboard asset hashes, health/discovery/JWKS, unauthenticated denials and disabled migration access. The isolated fictional reviewer dashboard and MCP `get_cloud_storage` exposed both current tiers and the 100 MB included allowance; dashboard/agent tokens were denied phone-only cloud management. Existing bindings/secrets were preserved; the release added the email binding and Google push service-account variable. Evidence is in ignored `.local/cloud-tier-release/`. No customer purchase, production store checkout, phone binary/OTA publication or handset update delivery was exercised. Apple approval and updated phone distribution remain separate release steps.

Historical store state, read back through the store APIs on 15 October 2026 (superseded by the cutover above):

- App Store subscription group **Cloud storage** contained four 1 GB / 10 GB products, with 10 GB at a higher service level than 1 GB. Billing Grace Period 16 days; Family Sharing off. App Store Server Notifications V2 production URL `https://myself.md/api/store/apple/notifications`.
- Google Play subscriptions `myself_md_cloud_1gb` and `myself_md_cloud_10gb`, each with auto-renewing base plans `monthly` (P1M) and `yearly` (P1Y). Grace period 7 days, followed by account hold. Real-time developer notifications publish to a Pub/Sub topic whose authenticated push subscription targets `https://myself.md/api/store/google/notifications`; the server verifies the push OIDC token against `GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT` and audience `GOOGLE_PUBSUB_AUDIENCE` (default `${PUBLIC_URL}/api/store/google/notifications`).
- Historical US prices were $1.99/month or $19.99/year for 1 GB and $4.99/month or $49.99/year for 10 GB; regional prices scaled by purchasing power. Subscription terms link `https://myself.md/terms`; privacy policy `https://myself.md/privacy`.

- Apple group **Cloud storage** (`22481529`): all four products are `READY_TO_SUBMIT`, each available and priced in all 175 storefronts; 10 GB is level 1 and 1 GB level 2. Family Sharing is off. Grace is enabled for production and sandbox, 16 days, all renewals; both notification URLs use V2 at the endpoint above. All four private review screenshots report `COMPLETE` without errors or warnings. They are actual simulator UI captures with a visible QA-fixtures banner; reviewer notes explicitly disclose synthetic prices/entitlement and that no native purchase occurred.
- Google: both historical subscriptions and all four base plans exist; every plan was `ACTIVE`, with 174 regional prices/availability matching Lifetime, 7-day grace and 30-day account hold. US prices matched the historical prices above; regional read-backs are saved in ignored `.local/store-subscriptions/regional-prices-readback.csv` (700 Apple and 696 Google records).
- Pub/Sub topic `projects/crested-drive-492000-u7/topics/play-rtdn` and authenticated push subscription `play-rtdn-push` exist and the subscription is `ACTIVE`. End-to-end RTDN is **not verified**: current credentials cannot read/set the topic publisher IAM policy, and Play Console's RTDN topic selection is still owner-required. Run the ignored `.local/store-subscriptions/owner-rtdn-iam.sh` with owner authentication, verify the Google Play publisher grant and Pub/Sub token-creator grant, then configure that topic in Play Console → Monetization setup → Real-time developer notifications. Only after the endpoint is deployed/configured by its owner, send a test notification and verify authenticated delivery. No deployment, App Review submission or publication was performed for this setup.

### Cloud MCP access and phone management

The synchronized data selection decides what agents read from stored cloud exports; there is no separate sharing switch (see “Paired-phone agent access” in [mcp-parity.md](mcp-parity.md)). A profile the authenticated phone has not synchronized, or one deleted on the phone, denies every read. Removing a type from the selection on the phone removes its records from existing exports for agents; a read already in progress fails instead of returning them. The last confirmed selection persists while the phone is offline. The `agentAccess` and `agentPermissions` fields that older phones send are kept for compatibility and grant or deny nothing. Owner downloads and stored file bytes stay unchanged. Data already sent to a connector is subject to that provider's storage policies.

Phone OAuth management endpoints:

- `POST /api/cloud/credential`: `{deviceId, profile}`; return a scoped upload credential.
- `POST /api/cloud/credential/renew`: `{deviceId, profileId, token, expiresAt}`; renew an upload credential's authorization.
- `POST /api/cloud/access`: `{deviceId, profile}`; read cloud grant state.
- `PUT /api/cloud/access`: `{deviceId, profile, shared}`; replace the grant and its selection.

Old exports (uploaded before Cloud) stay stored until ingest imports them into Cloud. Since 25 December 2026 there is no route to list, read or delete them from the phone or the web; agents still read them through `list_cloud_exports` and `read_cloud_export` within their grants. The server checks token issuer, audience and `qr-connect` scope, and restricts management to the `qr-phone` OAuth client. Upload credentials cannot read records, create pairing tickets, change grants or invoke MCP. Tenant identity always comes from verified authentication.

## HTTP destination

Enter an HTTPS endpoint and optionally save a bearer credential on the profile card. Credentials stay in secure storage and are bound to that exact URL; profile links contain only destination configuration. Each format sends a POST with the selected raw JSON or JSONL body, Content-Type, X-Export-Profile and X-Export-Day. Redirects are rejected and requests time out after 60 seconds. JSON includes its manifest; JSONL is records only. For capture/warning manifests with JSONL, use local files or cloud storage. An HTTP 2xx acknowledges delivery. Recipient authentication, storage, permissions and repeated-upload handling belong to that endpoint.

## Deployment

For a new instance on your own infrastructure, follow the platform-neutral [self-hosting guide](self-hosting.md), including social sign-in provisioning, backups, and billing requirements. The provider-specific notes below describe the project's existing hosted deployment.

The service is a single Node instance with a persistent SQLite volume; live phone requests remain transient and must return to that instance. Cloud content and pairing metadata survive restarts. This configuration supports one replica; horizontal replication requires migrating persistence and transient phone queues to shared services.

1. Run `npm run cloud:setup -- exports.your-domain.example` on the deployment host. This creates ignored `.env.cloud` secrets and a production realm without development users; it does not overwrite existing configuration. Back up the encryption key, realm and volumes. Existing local accounts are separate from this new production realm.
2. Point that domain at the host and make ports 80/443 reachable. Install Docker Engine and the Compose plugin.
3. Run `npm run cloud:start`. `compose.cloud.yaml` starts the service, production Keycloak with PostgreSQL, and Caddy with automatic HTTPS. Only Caddy exposes host ports. Password sign-in and local registration are disabled; [configure GitHub sign-in](self-hosting.md#4-configure-github-sign-in) before users can authenticate. Apple requires an additional provider adapter and credentials.
4. Check `https://<domain>/health`, `/config`, the protected-resource metadata URL, and OAuth discovery at `/auth/realms/qr-connect/.well-known/openid-configuration`.
5. Pair the phone with the hosted account, review a cloud profile, authorize uploads, export, then enable cloud MCP access.

Keycloak administrative paths are not exposed through the app proxy. Administer it through the private container network/CLI. Realm imports initialize a new identity database; changes to a running realm require administration rather than editing the import file. Changing PUBLIC_URL requires matching OAuth audience/issuer configuration. In production do not set ALLOW_HTTP_DEV or EXPO_PUBLIC_ALLOW_HTTP. DATA_DIR defaults to `.local` in development and `/data` in the container. CLOUD_ENCRYPTION_KEY is required outside HTTP development mode and must be 32 bytes represented as 64 hex characters. Losing/changing it makes existing encrypted data unreadable.

## Camera pairing links

The existing `/pair#ticket` QR is an iOS Universal Link on the hosted Fly domain. The app handles initial-launch and running-app links using the same parser as its in-app scanner. If the phone is already connected, it offers an explicit connection switch. Sign-in and confirmation are still required; a QR never enables access itself. Safari has an **Open in myself.md** custom-scheme fallback. MCP pairing results also include a `deepLink`.

The public `/.well-known/apple-app-site-association` endpoint maps only `/pair` to `IOS_APP_ID` (Apple team ID plus bundle ID). `app.json` declares the hosted associated domain; changing domains requires matching that configuration and rebuilding the app. Compose reads `IOS_APP_ID` from `.env.cloud`; Fly sets it in `deploy/fly/service.toml`. Apple caches associations, so direct opening may be delayed after deployment or affected by the user’s preference to open links in Safari. The fallback remains available. [Expo Universal Links documentation](https://docs.expo.dev/linking/ios-universal-links/).

## Hosted Cloudflare service

The hosted endpoint is **https://myself.md/mcp**, with health at /health. Workers serve the API, dashboard, MCP and OAuth provider. D1 stores identity and credential routing; account and purchase Durable Objects preserve ownership and shared billing; the private R2 bucket stores encrypted export files. The former Fly services are retired after identity cutover. The checked-in Fly configuration remains recovery/reference material for the Node/Keycloak deployment.

All seven existing exports (9,536,054 plaintext bytes) were authenticated through the live R2 binding during the API cutover. The identity migration preserves existing user IDs, social-provider account links, the public issuer and immutable data partition namespace. Existing Keycloak refresh tokens require a new sign-in; current mobile source redirects saved hosted transport and upload URLs to myself.md without reassigning local records. Older installed builds still pointing at fly.dev require an update.

Use npm run worker:deploy for deployment and follow [Cloudflare migration and recovery](cloudflare-migration.md). Keep the data encryption key, identity signing/encryption secret and private recovery backups outside source control. Apple/GitHub callbacks retain their existing public URLs. Provider purchases still require their independent native-store configuration and testing.

Pair the phone using the same account as connectors. Review each cloud profile, authorize its uploads and explicitly enable stored-cloud MCP sharing.

## Connectors

### Shared phone and connector sign-in

The phone discovers the OAuth issuer from the paired server's `/config`. Hosted phone sessions and MCP connectors therefore use the same cloud realm and GitHub sign-in. Development accounts belong to a separate realm; provider email addresses do not automatically merge accounts or transfer data ownership.

Configure GitHub on the running cloud identity service, rather than only in the development realm. Add the hosted callback to the existing myself.md GitHub OAuth app (or register a separate production OAuth app): `https://myself.md/auth/realms/qr-connect/broker/github/endpoint` Put its `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET` in ignored `.env.cloud`. Keep the existing development callback registered; do not enable wildcard matching. GitHub validates callback hosts against the OAuth app registration. [GitHub callback rules](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps).

```sh
# Leave the private tunnel running in one terminal.
fly proxy 18080:8080 --app qr-connect-cloud-cody-auth
# Run in another terminal, then close the tunnel.
KEYCLOAK_ADMIN_URL=http://127.0.0.1:18080/auth npm run cloud:auth:social
```

This updates the existing cloud realm through its private admin API with consistent HTTPS forwarding headers. It preserves users and clients. Production provider secrets remain in the identity database and are excluded from the realm seed copied into the Docker image. Missing provider credentials leave existing providers unchanged. The cloud script does not provision GitHub's callback registration. The production identity image includes Apple adapter 1.17.0, verified against its pinned SHA-256 during the image build. Apple sign-in uses Services ID `com.myself.md.login`, associated with primary App ID `com.myself.md`. Configure the exact hosted and development `/auth/realms/qr-connect/broker/apple/endpoint` return URLs in Apple Developer. Put `APPLE_SERVICE_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and `APPLE_PRIVATE_KEY_PATH` in the ignored environment file and run the same social provisioning command; keep the downloaded `.p8` key in `.local/apple/` with restricted permissions.

Use `https://<domain>/mcp` as the Streamable HTTP endpoint. Authentication is OAuth with protected-resource discovery, resource audience validation, PKCE and user consent via Keycloak. Approve the exact callback hosts required by each connector in the realm registration policy, or register a dedicated OAuth client with exact redirect URIs. Refresh tokens and provider consent policy must be configured for durable connections.

- ChatGPT: add a custom MCP app using the hosted URL and OAuth where developer mode/workspace policy permits. [Official setup](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt).
- Claude: add a remote custom connector with the hosted URL and authenticate to the same account as the phone. [Official setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
- xAI/Grok API: remote MCP supports a server URL and an authorization token. Send an audience-correct user access token with the supported `authorization` field and restrict allowed tools as appropriate. This has been documented for xAI's API; consumer Grok connector availability has not been verified. [Official remote MCP documentation](https://docs.x.ai/developers/tools/remote-mcp).

`list_cloud_exports` lists only explicitly shared completed files. `read_cloud_export` accepts exportId, cursor and limit (1–50), returns preserved native records plus a bounded cursor, and works with the phone offline. Pages cap record payloads at 200 KB; an oversized record must be exported locally. `delete_cloud_export` deletes an account-owned export and advertises destructive behavior. Existing phone pairing, generated profile links, catalog and live-query tools remain available.

## Verification

`npm run verify:cloud` tests encrypted persistent storage and a real synthetic HTTP/OAuth/MCP exchange using the installed SDK client. It checks tenant isolation, upload-only authority, sharing, selection revocation, incomplete uploads, restart persistence, deletion and retention. The network fixture requires local loopback listening permission. `npm run verify:exports` covers schedule/calendar and encoding behavior. Run `npm run format`, `npm run check` and `npm run bundle` after edits. The current Fly deployment was also checked over public HTTPS with a temporary synthetic account: real Keycloak login with PKCE, authenticated SDK MCP discovery, pairing, upload, denial before sharing, successful shared reads and sharing revocation. The temporary export, device and account were removed. Actual ChatGPT/Claude/Grok account linking remains to be verified in each provider.

## Account dashboard

Open `https://myself.md/dashboard` and sign in with the same cloud account used in myself.md. The dashboard uses a dedicated public Keycloak client, `qr-dashboard`, in the existing `qr-connect` realm. Account ownership uses a stable realm namespace plus user subject, exactly as on the phone; no email-based account matching or second data store is involved.

Old exports stay stored, but the dashboard no longer lists, opens or deletes them (see below); ingest will import them into Cloud. Files stay until replacement, except under the paid-storage lapse and Lifetime refund rules in [hosted storage plans](#hosted-storage-plans).

The signed-out dashboard offers only Apple and GitHub OAuth. Each button starts a fresh authorization request with PKCE and the matching provider hint. There is no credential form or password relay. Social provisioning also disables password authentication, direct password grants, password reset and local registration in the user realm; unhinted MCP requests go to GitHub. Apply this to existing realms with `npm run cloud:auth:social`. Link password-only accounts to Apple or GitHub before applying it to preserve access to their existing data. New social accounts are created without automatically merging matching email addresses; link a second provider through the account console while signed in.

Browser sign-in uses authorization code with PKCE S256 and a ten-minute, single-use state/verifier stored only for the redirect. Access and refresh tokens stay in page memory, so reloading the page requires signing in again (the existing Keycloak SSO session can complete it). Sign out uses Keycloak’s logout endpoint. Dashboard APIs accept only audience-validated, `qr-connect`-scoped tokens from `qr-dashboard`; phone and MCP clients cannot use these owner management endpoints. CSP prohibits inline scripts, framing and unrelated network origins; record values are rendered as React text. Style attributes support shadcn/Radix positioning and Recharts. A per-response style nonce is registered with the scroll-lock stylesheet injector.

Fresh `cloud:setup` includes the dashboard client. For an existing deployment, provision it once through the private identity tunnel, preserving users and other OAuth clients:

```sh
fly proxy 18081:8080 --app qr-connect-cloud-cody-auth
# In a separate terminal, with .env.cloud already configured:
KEYCLOAK_ADMIN_URL=http://127.0.0.1:18081/auth npm run dashboard:auth
# Close the proxy after provisioning, then deploy the service:
npm run cloud:fly:deploy
```

For local development, use `KEYCLOAK_ADMIN_URL=http://127.0.0.1:8080/auth node --env-file=.env scripts/setup-dashboard.js` (omit `/auth` when using a realm without the auth proxy). The script upserts only the dashboard client, using exact service-origin callback and web origins and mandatory PKCE. It also retains that client in the ignored realm seed. See [Keycloak’s authorization and token endpoints](https://www.keycloak.org/securing-apps/oidc-layers) for the underlying browser sign-in flow.

`npm run check` includes a separate DOM-enabled strict JavaScript check for `dashboard/`, plus formatting, lint and unused-code coverage. `npm run verify:cloud` verifies owner/client isolation, that old exports stay stored, sharing revocation and restoration, restart persistence, and cancellation of pending agent requests. Browser QA uses synthetic data and a mock identity provider; real account sign-in needs the deployed Keycloak client.

The dashboard frontend is based on shadcn’s `dashboard-01` block, with the neutral inset sidebar, four summary cards, an interactive area chart and a sortable, searchable, paginated data table. On `/dashboard`, all figures come from the signed-in account’s stored exports and permissions. At `/`, the same controls use a browser-local fictional workspace with a join CTA pointing to `/login`. The chart counts files still in storage by export date, rather than claiming to be a historical activity log. To rebuild local assets, run `npm run dashboard:build`; Docker runs the same build during deployment. `dashboard/components/ui/` contains the retained generated shadcn primitives with JSDoc contracts; unused demo components, sample data, drag reordering, and pretend editing controls are omitted.

The old dashboard's files, history, explorer, profile editor and agent blocking were removed on 25 December 2026, with their routes (`/api/dashboard/history`, `/api/dashboard/history/entry`, `/api/dashboard/explore`, `/api/dashboard/record`, `/api/dashboard/exports/:id`, `/api/dashboard/profiles`, `/api/dashboard/permissions`, `/api/dashboard/agents`). `GET /api/dashboard` stays for the `/claim` page. Stored exports, history and profiles are not deleted.

## myself.md domain cutover

`myself.md` is the primary domain for the app. DNS is hosted on Cloudflare; nic.md is the registrar and cannot edit the zone while the Cloudflare nameservers are selected. Keep those nameservers. The domain is already registered and active through 14 August 2027.

The production cutover completed on 9 October 2026. The root domain serves this app, replacing the previous Worker homepage. The previous `myself-md` Worker remains intact; its root custom-domain mapping was detached. The reminder Worker domains are unchanged. Cloudflare uses Full (strict) encryption and proxies both service address records. Fly issued valid RSA and ECDSA certificates for `myself.md`.

| Type  | Name              | Value                          | Proxy    |
| ----- | ----------------- | ------------------------------ | -------- |
| A     | @                 | `66.241.124.216`               | Proxied  |
| AAAA  | @                 | `2a09:8280:1::1ac:e3fa:0`      | Proxied  |
| CNAME | `_acme-challenge` | `myself.md.6kylo2n.flydns.net` | DNS only |
| TXT   | `_fly-ownership`  | `app-6kylo2n`                  | DNS only |

The deployed service and ignored `.env.cloud` use `PUBLIC_URL=https://myself.md` and `PUBLIC_URL_ALIASES=https://qr-connect-cloud-cody.fly.dev`. Both exact MCP audiences are accepted; request metadata advertises the matching allowed origin. The homepage serves an interactive dashboard with fictional sample data; `/login` is the entry point for account sign-in. `app.json` includes both domains for Universal Links.

Authentication migrated to `OAUTH_ISSUER=https://myself.md/auth/realms/qr-connect` on 9 October 2026. Keycloak’s canonical hostname is `https://myself.md/auth`; the realm, users, signing keys, scopes, client IDs and provider credentials are retained. GitHub and Apple registrations now include the exact `https://myself.md/auth/realms/qr-connect/broker/<provider>/endpoint` callback. The GitHub application is named myself.md and its homepage is `https://myself.md`. Existing development and Fly broker registrations remain available for recovery. Browser sign-in and sign-out use the new domain.

The existing service sets `ACCOUNT_NAMESPACE=https://qr-connect-cloud-cody.fly.dev/auth/realms/qr-connect`. This is a persistent internal storage key, independent of the accepted OAuth issuer; it keeps existing exports, encrypted history, devices, sharing settings and phone-local ownership intact. It does not accept tokens issued by the previous URL. New deployments default the account namespace to their initial issuer; keep that namespace unchanged when moving the same realm to another hostname. The dashboard client retains the exact `/dashboard/callback` URL, web origin and `/dashboard` logout URL on both service origins, with PKCE unchanged. The existing `.env.cloud` now uses `SERVICE_DOMAIN=myself.md`, the new `OAUTH_ISSUER`, and the preserved `ACCOUNT_NAMESPACE`.

Existing phone and agent sessions may need to sign in again or pair using a new QR because old-issuer tokens are rejected. The verified server subject remains stable, preserving local records when the phone pairs with the same account. No stored data or identity users were wiped.

`npm run cloud:domain:setup` adds missing MCP audiences and dashboard origins to the existing realm through the private identity tunnel. It retains existing mappings and saves the original identity configuration in ignored `.local/domain-cutover/identity-before.json`. The detached Worker mapping is saved in `.local/domain-cutover/cloudflare-domain-before.json`. To inspect the configuration without applying changes:

```sh
fly proxy 18081:8080 --app qr-connect-cloud-cody-auth
# In another terminal; close the tunnel after inspection:
KEYCLOAK_ADMIN_URL=http://127.0.0.1:18081/auth npm run cloud:domain:setup -- --dry-run
```

HTTPS, `/health`, `/config`, `/dashboard`, OAuth resource discovery, the protected `/mcp` response and the Apple association file were verified through Cloudflare. A real GitHub browser sign-in returned to the new dashboard and retained access to existing account exports. Apple callback registration includes myself.md; a fresh Apple sign-in requires separate verification. `npm run verify:cloud` covers both audiences, allowed-host metadata, rejection of unrelated audiences and stable namespace-based ownership and rejection of previous-issuer tokens.

`.env.cloud.example` uses `SERVICE_DOMAIN=myself.md` for a new deployment. Keep the existing deployment’s identity and encryption settings when maintaining this service.

## Hosted Cloudflare cutover

The production API, MCP transport, dashboard and account data moved to Workers, Durable Objects, D1 and R2 on 9 October 2026. Existing OAuth remains on Fly during the identity transition. See [Cloudflare migration](cloudflare-migration.md) for deployment, shared quota/claim coordination, verification, encrypted recovery and the retained legacy URL bridge.

### Cloud price rationale

The current offer is 100 GB at $7.99/month or $79.99/year (US), selected on 20 October 2026. It replaces storage tiers for new checkout and includes app access without a separate Lifetime purchase. Historical store configuration and releases above retain their original dates and prices.

At the R2 Standard rate of $0.015 per GB-month, fully occupied 100 GB costs about $1.50/month for storage alone. Annual revenue averages about $6.67/month before store fees, taxes/refunds, request/compute/database costs and support. With an illustrative 30% store fee, that leaves roughly $4.67/month before infrastructure and other costs. The cap bounds stored bytes; it does not cap request/compute expense. Existing per-file and object-count safeguards remain; measure real usage and costs before changing the allowance.

Per-account upload/write/read request budgets across UI, REST and MCP, with clear retryable rate-limit outcomes, are not implemented. Storage, object-count and upload-size limits and subscription capacity are enforced. Set Worker CPU limits and monitor actual variable cost per tier. The included 100 MB allowance has no trial expiration and is funded by the lifetime purchase, not recurring revenue; complimentary grants receive the same allowance.

### Single Cloud subscription deployment — 20 October 2026

The single offer is live on public pricing, dashboard and MCP. The scoped Cloud Worker version `2fb3f35f-22e8-48d5-a4b7-7284c79fb352` was deployed at 100% traffic; the subsequent All Time Health release preserves it. The exact candidate passed real workerd HTTP/MCP checks. Live browser pricing contains one Cloud row with 100 GB, $7.99/month and $79.99/year; the connected fictional-reviewer MCP returns the same offered plan and the no-Lifetime handoff. Existing bindings, secrets, runtime settings and unrelated web assets were preserved.

Apple products `myself_md_cloud_100gb_monthly` (`6825031558`) and `myself_md_cloud_100gb_yearly` (`6825031309`) have verified regional prices in 175 territories, availability, localized descriptions and complete private review screenshots. Both are `READY_TO_SUBMIT`, which does not mean public App Store approval. Google product `myself_md_cloud_100gb` has active `monthly` and `yearly` base plans, with verified prices in 174 regions. The US anchors are $7.99/$79.99; existing regional purchasing-power pricing is retained. Old 10 GB/1 TB products are closed to new sales; records and existing subscriber pricing/terms remain preserved.

The review screenshots are actual simulator captures with a visible QA fixture banner and synthetic prices, explicitly disclosed to Apple. They establish UI presentation only. Native checkout verification uses separately deployed isolated billing services with sandbox receipts enabled; production continues rejecting test receipts. Private manifests, exact-byte deployment verification, store readbacks and screenshots are under ignored `.local/cloud-single-20261020/`.

Apple native checkout was observed on the normal installed iPhone build 19 for both $7.99/month and $79.99/year. Both system sheets identified Cloud Storage 100 GB and explicitly stated no test charge. Neither purchase was confirmed; monthly cancellation and a final cold restart left no active Cloud subscription. This establishes native product discovery/checkout presentation, not receipt delivery, restore or Cloud-only entitlement activation.

Android canonical-main beta build 19, job `961495a8-afa8-4ab3-a8b2-3f980ae1a243`, passed the standard AAB checks and contains the 100 GB SKU/no-Lifetime UI. Google accepted its 95,285,173-byte upload with SHA-256 `d15b6ff101cb37b92edb177f2b022d5340ae137a9832d2f45c6535c78ec55ce5`, but validation and commit return 403: “You must let us know whether your app includes any health features.” The existing Health declaration was clarified for permission-based full-history exports, saved and is now in review. Internal build 18 remains published; Android 19 is not committed and native 100 GB checkout is unverified. No other track or testing audience changed.

### Removal of legacy Cloud compatibility — 20 October 2026

At the owner’s request, only the 100 GB Cloud product remains supported. Old product mappings and native restore/event matching were removed. Stored unsupported subscription rows are excluded from billing status and cannot unlock app access or cloud capacity. The existing Lifetime product and its included allowance remain independent. This does not migrate or delete store records. Historical release notes above describe the earlier compatibility decision.

The scoped Worker/dashboard release `55568bc2-2af1-4f53-8e9e-7666595300d1` is live at 100% traffic. Exact deployed code/assets and preserved production settings were verified; 53 static assets were checked. The dashboard no longer contains old Cloud plan identifiers. Runtime coverage passed rejection of unsupported stored plans, 100 GB capacity and 12,800-file bounds, Cloud-only app access, renewal/expiry/refund lifecycle, and real Node/workerd HTTP/MCP authorization. Browser cloud checks explicitly choose anonymous analytics opt-out before account-menu inspection; analytics has its own integration suite. Private deployment evidence is under `.local/cloud-no-legacy-20261020/`. Native store purchase/restore completion and the Google declaration review remain separate from this backend update.

## Complimentary premium Cloud

An owner-authorized operator may give one account the existing 100 GB capacity using a `billing_grants` row with source `operator:cloud` and a unique auditable reference, through the secret-authenticated migration-mode `grant_cloud` operation. This is independent of store purchases, has no subscription/renewal/expiry, and is exposed as `complimentaryCloud: true` in the shared storage status. Ordinary complimentary Lifetime grants still receive 100 MB. Active premium grants suppress paid-storage lapse deletion; removing the grant restores the remaining verified entitlement without deleting files. Authentication, selected source grants, file/upload limits and ownership checks still apply. Migration mode must be disabled immediately after an operator change.

The owner-requested Work-account grant was applied on 22 October 2026 and verified through production MCP: `complimentaryCloud: true`, `cloud_100gb`, 100,000,000,000 bytes, null subscription/lapse and unchanged existing usage and app access. Worker `65a2ec34-f660-4b87-8227-a796c683d10b` preserves the prior live code outside five scoped entitlement/operator functions, along with assets, runtime and bindings. The private operator route is disabled. The exact candidate passed isolated workerd status/isolation/restart tests; shared cloud fixtures cover uploads beyond both 100 MB and 128 daily files. Private receipts are in `.local/premium-cloud-grant/`.

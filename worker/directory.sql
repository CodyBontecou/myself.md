CREATE TABLE IF NOT EXISTS tickets(hash TEXT PRIMARY KEY, subject TEXT, purchase TEXT, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS tickets_expiry ON tickets(expires);
CREATE TABLE IF NOT EXISTS accounts(subject TEXT PRIMARY KEY, imported INTEGER NOT NULL);
-- myself.md Cloud (docs/cloud/app-api.md). No health data: account routing and credential lookup only.
CREATE TABLE IF NOT EXISTS cloud_accounts(account_id TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, region TEXT NOT NULL CHECK (region IN ('us', 'eu')), created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_credentials(hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, connection_id TEXT NOT NULL, app TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS cloud_credentials_account ON cloud_credentials(account_id);
-- myself.md Cloud sharing (worker/migrations/cloud-sharing.sql). No health data.
CREATE TABLE IF NOT EXISTS families(family_id TEXT PRIMARY KEY, organizer TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS family_members(account_id TEXT PRIMARY KEY, family_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('organizer', 'member')), guardian TEXT, consent_age_reached INTEGER NOT NULL CHECK (consent_age_reached IN (0, 1)), joined INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS family_members_family ON family_members(family_id);
CREATE TABLE IF NOT EXISTS family_invites(invite_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, family_id TEXT NOT NULL, created_by TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('member', 'child')), birth_month TEXT, country TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS family_names(family_id TEXT PRIMARY KEY, name TEXT NOT NULL);
-- Kept only while the child is under the age of digital consent (core/consent-age.js).
CREATE TABLE IF NOT EXISTS minor_ages(account_id TEXT PRIMARY KEY, birth_month TEXT NOT NULL, country TEXT NOT NULL);
-- Guardian consent for a child's data (docs/cloud/child-data-law.md). A row counts only when
-- status is 'verified', set by the server after a completed verification, never by a request.
CREATE TABLE IF NOT EXISTS guardian_consents(consent_id TEXT PRIMARY KEY, child TEXT NOT NULL, guardian TEXT NOT NULL, purpose TEXT NOT NULL CHECK (purpose IN ('collection', 'disclosure')), notice_version TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'withdrawn')), method TEXT, evidence TEXT, requested INTEGER NOT NULL, verified INTEGER);
CREATE INDEX IF NOT EXISTS guardian_consents_child ON guardian_consents(child, purpose, status);
CREATE TABLE IF NOT EXISTS share_edges(owner TEXT NOT NULL, audience_type TEXT NOT NULL CHECK (audience_type IN ('person', 'family')), audience_id TEXT NOT NULL, share_id TEXT NOT NULL, revision INTEGER NOT NULL, expires INTEGER, apps TEXT NOT NULL, PRIMARY KEY (owner, audience_type, audience_id));
CREATE INDEX IF NOT EXISTS share_edges_audience ON share_edges(audience_type, audience_id);

-- A verified purchase binds to the first account that proves it. expires_at is null for lifetime purchases.
CREATE TABLE IF NOT EXISTS cloud_purchases(store TEXT NOT NULL, reference TEXT NOT NULL, account_id TEXT NOT NULL, app TEXT NOT NULL, product_id TEXT, kind TEXT NOT NULL, expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0, verified_at INTEGER NOT NULL, PRIMARY KEY(store, reference));
CREATE INDEX IF NOT EXISTS cloud_purchases_account ON cloud_purchases(account_id, app);
CREATE TABLE IF NOT EXISTS invite_routes(token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('share', 'family')), owner TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_profiles(account_id TEXT PRIMARY KEY, name TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS shared_hidden(viewer TEXT NOT NULL, owner TEXT NOT NULL, PRIMARY KEY(viewer, owner));
-- Routing only: this account's store holds a consent gate copy, so uploads ask the store (worker/cloud/consent-gate.js). Set for every family member, not only children.
CREATE TABLE IF NOT EXISTS consent_gates(account_id TEXT PRIMARY KEY);
-- The family beta allowlist (worker/cloud/beta.js): accounts the owner added with scripts/beta-allow.js. Members of their families are on it too.
CREATE TABLE IF NOT EXISTS beta_accounts(account_id TEXT PRIMARY KEY, added INTEGER NOT NULL);
-- Accounts whose paid access ended (worker/cloud/access-ended.js): read-only until delete_at, then their uploads are deleted. notice/reminder: each email's outcome (sent, nothing_stored, no_address, failed:<code>); deleted_at/delete_job: the deletion started. Ids and times only.
-- Re-checks of store purchases (worker/cloud/purchase-recheck.js): when each was last asked and the answer; for Google, the purchase token sealed with CLOUD_MASTER_KEY.
CREATE TABLE IF NOT EXISTS cloud_purchase_checks(store TEXT NOT NULL, reference TEXT NOT NULL, account_id TEXT NOT NULL, token TEXT, checked_at INTEGER, outcome TEXT, PRIMARY KEY(store, reference));
CREATE INDEX IF NOT EXISTS cloud_purchase_checks_account ON cloud_purchase_checks(account_id);
CREATE TABLE IF NOT EXISTS cloud_access_ended(account_id TEXT PRIMARY KEY, ended_at INTEGER NOT NULL, delete_at INTEGER NOT NULL, notice TEXT, notice_at INTEGER, reminder TEXT, reminder_at INTEGER, deleted_at INTEGER, delete_job TEXT);
-- The host each sign-in subject last signed in on (worker/cloud/sign-in-hosts.js): the brand of emails sent without a request. Subject, brand and time only.
CREATE TABLE IF NOT EXISTS sign_in_hosts(subject TEXT PRIMARY KEY, brand TEXT NOT NULL, at INTEGER NOT NULL);

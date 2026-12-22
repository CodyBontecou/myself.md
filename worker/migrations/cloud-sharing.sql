-- myself.md Cloud sharing (docs/cloud/read-api.md). Apply to the directory database
-- (myself-md-directory) with cloud-directory.sql. No health data: who is in which family, and
-- who shares with whom. Authority over what a share allows stays in the owner's CloudStore.
CREATE TABLE IF NOT EXISTS families(family_id TEXT PRIMARY KEY, organizer TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS family_members(account_id TEXT PRIMARY KEY, family_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('organizer', 'member')), guardian TEXT, consent_age_reached INTEGER NOT NULL CHECK (consent_age_reached IN (0, 1)), joined INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS family_members_family ON family_members(family_id);
CREATE TABLE IF NOT EXISTS family_invites(invite_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, family_id TEXT NOT NULL, created_by TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('member', 'child')), birth_month TEXT, country TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS family_names(family_id TEXT PRIMARY KEY, name TEXT NOT NULL);
-- Kept only while the child is under the age of digital consent (core/consent-age.js).
CREATE TABLE IF NOT EXISTS minor_ages(account_id TEXT PRIMARY KEY, birth_month TEXT NOT NULL, country TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS guardian_consents(child TEXT NOT NULL, guardian TEXT NOT NULL, method TEXT NOT NULL, notice_version TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (child, at));
CREATE TABLE IF NOT EXISTS share_edges(owner TEXT NOT NULL, audience_type TEXT NOT NULL CHECK (audience_type IN ('person', 'family')), audience_id TEXT NOT NULL, share_id TEXT NOT NULL, revision INTEGER NOT NULL, expires INTEGER, apps TEXT NOT NULL, PRIMARY KEY (owner, audience_type, audience_id));
CREATE INDEX IF NOT EXISTS share_edges_audience ON share_edges(audience_type, audience_id);
CREATE TABLE IF NOT EXISTS invite_routes(token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('share', 'family')), owner TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_profiles(account_id TEXT PRIMARY KEY, name TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS shared_hidden(viewer TEXT NOT NULL, owner TEXT NOT NULL, PRIMARY KEY(viewer, owner));

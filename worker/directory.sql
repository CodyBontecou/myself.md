CREATE TABLE IF NOT EXISTS tickets(hash TEXT PRIMARY KEY, subject TEXT, purchase TEXT, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS tickets_expiry ON tickets(expires);
CREATE TABLE IF NOT EXISTS accounts(subject TEXT PRIMARY KEY, imported INTEGER NOT NULL);
-- myself.md Cloud (docs/cloud/app-api.md). No health data: account routing and credential lookup only.
CREATE TABLE IF NOT EXISTS cloud_accounts(account_id TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, region TEXT NOT NULL CHECK (region IN ('us', 'eu')), created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_credentials(hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, connection_id TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS cloud_credentials_account ON cloud_credentials(account_id);

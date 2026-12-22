-- Apply to the directory database (myself-md-directory) before deploying the cloud branch.
CREATE TABLE IF NOT EXISTS cloud_accounts(account_id TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, region TEXT NOT NULL CHECK (region IN ('us', 'eu')), created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_credentials(hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, connection_id TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS cloud_credentials_account ON cloud_credentials(account_id);

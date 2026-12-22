-- Apply to the directory database (myself-md-directory) before deploying the cloud branch.
CREATE TABLE IF NOT EXISTS cloud_accounts(account_id TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, region TEXT NOT NULL CHECK (region IN ('us', 'eu')), created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_credentials(hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, connection_id TEXT NOT NULL, app TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS cloud_credentials_account ON cloud_credentials(account_id);
-- A verified purchase binds to the first account that proves it. expires_at is null for lifetime purchases.
CREATE TABLE IF NOT EXISTS cloud_purchases(store TEXT NOT NULL, reference TEXT NOT NULL, account_id TEXT NOT NULL, app TEXT NOT NULL, product_id TEXT, kind TEXT NOT NULL, expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0, verified_at INTEGER NOT NULL, PRIMARY KEY(store, reference));
CREATE INDEX IF NOT EXISTS cloud_purchases_account ON cloud_purchases(account_id, app);

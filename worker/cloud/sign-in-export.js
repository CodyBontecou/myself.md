// "Download all my data": the sign-in parts (account/sign-in.json, account/authorized-apps.json;
// docs/cloud/data-inventory.md). No token, token hash or password hash is read.

/** @param {unknown} value */
const iso = (value) =>
  value === null || value === undefined
    ? null
    : new Date(typeof value === 'number' ? value : String(value)).toISOString();

/** Name, email, linked sign-in providers and sign-ins, from the people database (EU).
 * @param {any} db the people database (D1) @param {string} userId */
export async function signInFile(db, userId) {
  const [user, accounts, sessions] = await db.batch([
    db
      .prepare('SELECT id, name, email, emailVerified, image, createdAt FROM user WHERE id=?')
      .bind(userId),
    db
      .prepare(
        'SELECT providerId, accountId, scope, createdAt FROM account WHERE userId=? ORDER BY createdAt',
      )
      .bind(userId),
    db
      .prepare(
        'SELECT createdAt, updatedAt, expiresAt, ipAddress, userAgent FROM session WHERE userId=? ORDER BY createdAt',
      )
      .bind(userId),
  ]);
  const person = /** @type {Record<string, unknown>|undefined} */ (user?.results[0]);
  return {
    user: person
      ? {
          id: person.id,
          name: person.name,
          email: person.email,
          email_verified: Boolean(person.emailVerified),
          image: person.image ?? null,
          created_at: iso(person.createdAt),
        }
      : null,
    sign_in_accounts: /** @type {Record<string, any>[]} */ (accounts?.results ?? []).map((row) => ({
      provider: row.providerId,
      provider_account_id: row.accountId,
      scope: row.scope ?? null,
      linked_at: iso(row.createdAt),
    })),
    sessions: /** @type {Record<string, any>[]} */ (sessions?.results ?? []).map((row) => ({
      started_at: iso(row.createdAt),
      updated_at: iso(row.updatedAt),
      expires_at: iso(row.expiresAt),
      ip_address: row.ipAddress ?? null,
      browser: row.userAgent ?? null,
    })),
  };
}

/** Apps and assistants the person allowed, with how many of their sign-ins are still active.
 * @param {any} db the global sign-in database (D1) @param {string} userId */
export async function authorizedApps(db, userId) {
  const [consents, tokens] = await db.batch([
    db
      .prepare(
        `SELECT c.clientId, k.name, c.scopes, c.createdAt, c.updatedAt
         FROM oauthConsent c LEFT JOIN oauthClient k ON k.clientId = c.clientId
         WHERE c.userId=? ORDER BY c.createdAt`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT clientId, expiresAt, createdAt FROM oauthRefreshToken
         WHERE userId=? AND revoked IS NULL AND rotatedAt IS NULL`,
      )
      .bind(userId),
  ]);
  // Dates are stored as Better Auth writes them; compare them as times.
  const now = Date.now();
  /** @type {Map<unknown, {active:number, last_issued:unknown}>} */
  const active = new Map();
  for (const row of /** @type {Record<string, any>[]} */ (tokens?.results ?? [])) {
    if (new Date(/** @type {any} */ (row.expiresAt)).getTime() <= now) continue;
    const held = active.get(row.clientId) ?? { active: 0, last_issued: null };
    held.active += 1;
    if (
      held.last_issued === null ||
      new Date(/** @type {any} */ (row.createdAt)) > new Date(/** @type {any} */ (held.last_issued))
    )
      held.last_issued = row.createdAt;
    active.set(row.clientId, held);
  }
  return {
    consents: /** @type {Record<string, any>[]} */ (consents?.results ?? []).map((row) => ({
      client_id: row.clientId,
      client_name: row.name ?? null,
      scopes: String(row.scopes ?? '')
        .split(' ')
        .filter(Boolean),
      allowed_at: iso(row.createdAt),
      updated_at: iso(row.updatedAt),
      active_sign_ins: Number(active.get(row.clientId)?.active ?? 0),
      last_sign_in_issued_at: iso(active.get(row.clientId)?.last_issued),
    })),
  };
}

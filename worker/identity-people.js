/** The database holding names, emails, sign-in accounts and sessions: the EU one (`IDENTITY_EU`)
 * when it is bound, else the sign-in database itself (docs/cloud/identity-eu-plan.md).
 * @param {Env} env @returns {D1Database} */
export function peopleDatabase(env) {
  return /** @type {{IDENTITY_EU?: D1Database}} */ (env).IDENTITY_EU ?? env.IDENTITY;
}

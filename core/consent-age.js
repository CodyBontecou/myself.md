// The age of digital consent: from this age a child controls their own data and sharing
// (design decision: "teens control their own data from the age of digital consent").
//
// GDPR Art. 8 lets each EU/EEA country set it between 13 and 16; the UK and the US (COPPA) use
// 13. Any other or unknown country uses 16, the most protective. Only a birth month is known,
// so the age counts as reached on the first day of the month after the birthday month: never
// early.

/** @type {Readonly<Record<string, number>>} */
const ages = {
  AT: 14,
  BE: 13,
  BG: 14,
  CY: 14,
  CZ: 15,
  DE: 16,
  DK: 13,
  EE: 13,
  ES: 14,
  FI: 13,
  FR: 15,
  GB: 13,
  GR: 15,
  HR: 16,
  HU: 16,
  IE: 16,
  IS: 13,
  IT: 14,
  LI: 16,
  LT: 14,
  LU: 16,
  LV: 13,
  MT: 13,
  NL: 16,
  NO: 13,
  PL: 16,
  PT: 13,
  RO: 16,
  SE: 13,
  SI: 15,
  SK: 16,
  US: 13,
};
const fallbackAge = 16;

/** @param {string} country ISO 3166-1 alpha-2 */
export function consentAge(country) {
  return ages[country.toUpperCase()] ?? fallbackAge;
}

/** @param {unknown} value @returns {value is string} */
export function isBirthMonth(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return false;
  const month = Number(match[2]);
  return Number(match[1]) >= 1900 && month >= 1 && month <= 12;
}

/** @param {unknown} value @returns {value is string} */
export function isCountry(value) {
  return typeof value === 'string' && /^[A-Za-z]{2}$/.test(value);
}

/**
 * When a child born in `birthMonth` reaches the age of digital consent in `country`, in ms since
 * the epoch (UTC): the first day of the month after their birthday month in that year.
 * @param {string} birthMonth `YYYY-MM` @param {string} country
 */
export function consentAgeFrom(birthMonth, country) {
  const [year, month] = birthMonth.split('-').map(Number);
  return Date.UTC(Number(year) + consentAge(country), Number(month), 1);
}

/** @param {string} birthMonth @param {string} country @param {number} nowMs */
export function consentAgeReached(birthMonth, country, nowMs) {
  return nowMs >= consentAgeFrom(birthMonth, country);
}

// ---------------------------------------------------------------- guardian consent the law requires
// docs/cloud/child-data-law.md. Not legal advice: a lawyer must confirm these rules.

/** EU/EEA countries, where GDPR Art. 8 (applied conservatively to Art. 9 health data) sets the age. */
const gdprCountries = new Set([
  'AT',
  'BE',
  'BG',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GR',
  'HR',
  'HU',
  'IE',
  'IS',
  'IT',
  'LI',
  'LT',
  'LU',
  'LV',
  'MT',
  'NL',
  'NO',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
]);
/** @param {string} country ISO 3166-1 alpha-2 @returns {boolean} in the EU/EEA (GDPR applies) */
export function gdprCountry(country) {
  return gdprCountries.has(country.toUpperCase());
}
/** COPPA's age, which applies to a known child anywhere (the operator is US-based). */
const coppaAge = 13;

/**
 * Below this age, a guardian's verified consent is required before the child's data is collected
 * or shared: the national age in the EU/EEA, otherwise COPPA's 13 (also the UK's age). This is
 * narrower than `consentAge`, which decides who *manages* a child's sharing (a product rule).
 * @param {string} country ISO 3166-1 alpha-2
 */
function guardianConsentAge(country) {
  const code = country.toUpperCase();
  return gdprCountries.has(code) ? consentAge(code) : coppaAge;
}

/** The instant a guardian's consent stops being required.
 * @param {string} birthMonth `YYYY-MM` @param {string} country */
export function guardianConsentRequiredUntil(birthMonth, country) {
  const [year, month] = birthMonth.split('-').map(Number);
  return Date.UTC(Number(year) + guardianConsentAge(country), Number(month), 1);
}

/** @param {string} birthMonth `YYYY-MM` @param {string} country @param {number} nowMs */
export function guardianConsentRequired(birthMonth, country, nowMs) {
  return nowMs < guardianConsentRequiredUntil(birthMonth, country);
}

/**
 * Verification methods (16 CFR 312.5(b)(2)). A consent counts only once one of these has been
 * completed and recorded by the server, never on the guardian's word.
 */
export const consentMethods = /** @type {const} */ ([
  'signed_form',
  'payment_transaction',
  'toll_free_call',
  'video_call',
  'government_id',
  'knowledge_based',
  'face_match_id',
  'email_plus',
  'text_plus',
]);
/** Methods COPPA allows only when the child's data is never disclosed: not for sharing. */
export const collectionOnlyMethods = new Set(['email_plus', 'text_plus']);

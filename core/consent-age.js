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

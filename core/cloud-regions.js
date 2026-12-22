// Where a myself.md Cloud account's data is stored. EU accounts are stored in the EU from launch.

/** @typedef {'us'|'eu'} Region */

/** EU and EEA countries. Accounts created from these are stored in the EU from the start.
 * @type {ReadonlySet<string>} */
const euCountries = new Set(
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO'.split(
    ' ',
  ),
);

/** @param {string|null|undefined} country ISO 3166-1 alpha-2 from request.cf.country @returns {Region} */
export function regionForCountry(country) {
  return country && euCountries.has(country.toUpperCase()) ? 'eu' : 'us';
}

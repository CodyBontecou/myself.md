// Runtime checks for the CloudStore skeleton pieces that run outside workerd.
import assert from 'node:assert/strict';
import { regionForCountry } from '../core/cloud-regions.js';

// EU and EEA accounts are stored in the EU; everything else in the US. Unknown country: US.
for (const country of ['DE', 'fr', 'IE', 'NO', 'IS', 'LI'])
  assert.equal(regionForCountry(country), 'eu');
for (const country of ['US', 'GB', 'CH', 'CA', 'XX', '', null, undefined])
  assert.equal(regionForCountry(country), 'us');

console.log('cloud region checks passed');

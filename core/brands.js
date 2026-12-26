// The name a host shows (server/hosts.js `brand`; docs/cloud/hosts.md, "Brand per host"). One
// account, one service: only the words, links and mail sender change. myself.md keeps its own.
// Health.md's legal pages stay on healthmd.app (owner, 2026-12-25); its mail comes from
// support@healthmd.app (owner, 2026-12-26).

/**
 * @typedef {{
 *   key: 'myselfmd'|'healthmd',
 *   name: string,
 *   cloud: string,
 *   service: string,
 *   site: string,
 *   home: string,
 *   privacy: string,
 *   terms: string,
 *   support: string,
 *   icon: string,
 *   sender: {email:string, name:string},
 *   accountNote: string,
 * }} Brand
 */

/** @type {Record<Brand['key'], Brand>} */
const brands = {
  myselfmd: {
    key: 'myselfmd',
    name: 'myself.md',
    cloud: 'myself.md Cloud',
    // What the web app calls the service in running text ("stays in …", "… Plus").
    service: 'myself.md',
    site: 'https://myself.md',
    // Where "Back to …" goes: this host's own front page, or the product's site.
    home: '/',
    privacy: 'https://myself.md/privacy',
    terms: 'https://myself.md/terms',
    support: 'https://myself.md/contact',
    icon: 'https://myself.md/dashboard/favicon.png',
    sender: { email: 'support@myself.md', name: 'myself.md' },
    accountNote:
      'Use the same account as the myself.md app to keep your exports and purchases together.',
  },
  healthmd: {
    key: 'healthmd',
    name: 'Health.md',
    cloud: 'Health.md Cloud',
    service: 'Health.md Cloud',
    site: 'https://healthmd.app',
    home: 'https://healthmd.app',
    privacy: 'https://healthmd.app/privacy-policy.html',
    terms: 'https://healthmd.app/terms-of-service.html',
    support: 'mailto:support@healthmd.app',
    icon: 'https://healthmd.app/assets/app-icon/icon_192x192.png',
    sender: { email: 'support@healthmd.app', name: 'Health.md' },
    accountNote:
      'Use the same account as in the Health.md app, so your data and purchases stay together.',
  },
};

/** A brand by key; myself.md for anything else. @param {string|null|undefined} key */
export function brandOf(key) {
  return key === 'healthmd' ? brands.healthmd : brands.myselfmd;
}

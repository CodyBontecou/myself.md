/** The myself.md mark: three strands, one per app. This is its only definition; the web app, public
 * pages, icons and social image all draw from it. Colors match `apps` in dashboard/cloud/ui.js. */
export const brandStrands = /** @type {const} */ ([
  { path: 'M3 15c3-6 6-6 8 0s5 6 8 0', color: '#FF7A45' },
  { path: 'M3 11c3-6 6-6 8 0s5 6 8 0', color: '#C8E36A' },
  { path: 'M3 7c3-6 6-6 8 0s5 6 8 0', color: '#7B93FF' },
]);

const strands = brandStrands
  .map(
    ({ path, color }) =>
      `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round"/>`,
  )
  .join('');

/** Inline decorative mark; the adjacent text names it. @param {number} [size] */
export function brandMark(size = 22) {
  return `<svg class="brand-mark" width="${size}" height="${size}" viewBox="0 0 22 22" aria-hidden="true">${strands}</svg>`;
}

/** Health.md's mark (its app's heart, as on healthmd.app), bundled with the Worker
 * (dashboard/healthmd-icons, served at this path on every host). */
export const healthmdMarkPath = '/dashboard/healthmd-mark.png';

/** A brand's inline mark: myself.md's strands, or Health.md's heart. @param {string} [key] */
function brandMarkOf(key = 'myselfmd', size = 22) {
  return key === 'healthmd'
    ? `<img class="brand-mark" src="${healthmdMarkPath}" width="${size}" height="${size}" alt="">`
    : brandMark(size);
}

/** Mark and a name, as in the web app's side menu (core/brands.js gives the name per host).
 * @param {string} [name] plain text @param {string} [key] the brand's key */
export function brandLockupOf(name = 'myself.md', key = 'myselfmd') {
  const text = name.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  return `${brandMarkOf(key)}<span class="brand-name">${text}</span>`;
}

/** Mark and name, as in the web app's side menu. */
export const brandLockup = brandLockupOf();

/** Standalone icon: the mark on the web app's background, readable on light and dark browser chrome.
 * @param {{padding:number,radius:number,background?:string}} shape Units of the 22-unit mark. */
export function brandIcon({ padding, radius, background = '#080808' }) {
  const side = 22 + padding * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-padding} ${-padding} ${side} ${side}"><rect x="${-padding}" y="${-padding}" width="${side}" height="${side}" rx="${radius}" fill="${background}"/>${strands}</svg>`;
}

/** One-colour mark for Android themed icons, which use only the shape. @param {{padding:number}} shape */
export function brandMonochrome({ padding }) {
  return brandIcon({ padding, radius: 0, background: 'none' }).replace(
    /stroke="#[0-9A-F]{6}"/g,
    'stroke="#ffffff"',
  );
}

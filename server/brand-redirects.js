// On a host with another brand (docs/cloud/hosts.md), myself.md's public site doesn't show: its
// front page goes to the web app, its privacy and terms to the brand's own, and every other
// marketing page to the brand's site. The web app, sign-in, API and discovery are unaffected.
import { publicPages } from '../core/public-site.js';

/** Marketing sections served under a prefix. */
const sections = ['/blog', '/datasets', '/docs', '/zh-hans', '/apps/chatgpt'];
/** Other public files of the myself.md site. */
const files = new Set(['/support', '/llms.txt', '/llms-full.txt', '/sitemap.xml']);

/** Where a myself.md public page goes on a branded host, or null when the path isn't one.
 * @param {{key:string, site:string, privacy:string, terms:string}} brand @param {string} pathname */
export function brandPublicRedirect(brand, pathname) {
  if (brand.key === 'myselfmd') return null;
  const trimmed = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  const path = trimmed.endsWith('.md') ? trimmed.slice(0, -3) : trimmed;
  if (path === '/' || path === '') return '/dashboard';
  if (path === '/privacy') return brand.privacy;
  if (path === '/terms') return brand.terms;
  if (
    publicPages.has(path) ||
    files.has(trimmed) ||
    sections.some((section) => path === section || path.startsWith(`${section}/`))
  )
    return `${brand.site}/`;
  return null;
}

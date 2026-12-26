// Every `https://myself.md` literal in core/, server/, dashboard/ and worker/, sorted for the second
// host (docs/cloud/hosts.md). `count` is lines with the literal (git grep -c); verify:hosts fails
// when a file gains or loses one, so a new literal is sorted before it lands.
//
//   stays     myself.md's own: its public site, SEO, the myself.md app, wire or schema ids, the
//             address Apple and Google post to. Health.md users never reach it.
//   per host  shown to a Cloud user or an assistant connected to Cloud; B5 (brand per host) makes it
//             follow the host.

/** @typedef {{count:number, keep:'stays'|'per host', why:string}} Literal */

/** @type {Record<string, Literal>} */
export const literalFiles = {
  'core/brand-theme.js': { count: 1, keep: 'stays', why: 'myself.md social card image' },
  'core/chatgpt-catalog.js': { count: 1, keep: 'stays', why: 'myself.md ChatGPT catalog page' },
  'core/cloud-notices.js': {
    count: 2,
    keep: 'stays',
    why: 'myself.md app storage-lapse notices (myselfmd:// link, com.myself.md)',
  },
  'core/dataset-workflows.js': { count: 2, keep: 'stays', why: 'public dataset guides' },
  'core/export-schemas.js': { count: 1, keep: 'stays', why: 'schema documentation id' },
  'core/health-guides.js': { count: 27, keep: 'stays', why: 'public guides on myself.md' },
  'core/hosting.js': {
    count: 1,
    keep: 'stays',
    why: 'retired fly.dev transport maps to myself.md',
  },
  'core/privacy.js': {
    count: 2,
    keep: 'stays',
    why: 'myself.md privacy policy; Health.md links healthmd.app/privacy-policy (owner, 2026-12-25), B5',
  },
  'core/profiles.js': { count: 1, keep: 'stays', why: 'myself.md app profile share link' },
  'core/project-identity.js': { count: 8, keep: 'stays', why: 'schema.org ids of myself.md' },
  'core/public-site.js': { count: 47, keep: 'stays', why: 'myself.md marketing pages' },
  'core/terms.js': { count: 1, keep: 'stays', why: 'myself.md terms; Health.md terms are B5' },
  'dashboard/chatgpt-catalog-map.js': { count: 1, keep: 'stays', why: 'catalog map tiles' },
  'dashboard/cloud/synthetic-family.js': {
    count: 1,
    keep: 'per host',
    why: 'sample invite link in the signed-out Cloud preview (B5)',
  },
  'dashboard/cloud/synthetic-sharing.js': {
    count: 1,
    keep: 'per host',
    why: 'sample invite link in the signed-out Cloud preview (B5)',
  },
  'dashboard/index.html': { count: 7, keep: 'stays', why: 'myself.md home page canonical and SEO' },
  'dashboard/public-client.js': { count: 1, keep: 'stays', why: 'public API client default' },
  'server/application.js': {
    count: 2,
    keep: 'per host',
    why: 'MCP server website and icon (B5: MCP name, icon and website per host)',
  },
  'server/blog-content.js': { count: 1, keep: 'stays', why: 'myself.md blog' },
  'server/blog.js': { count: 2, keep: 'stays', why: 'myself.md blog' },
  'server/chatgpt-catalog-client.js': { count: 1, keep: 'stays', why: 'catalog map tiles' },
  'server/chatgpt-catalog-tiles.js': { count: 2, keep: 'stays', why: 'tile server user agent' },
  'server/chatgpt-catalog.js': { count: 3, keep: 'stays', why: 'myself.md ChatGPT catalog page' },
  'server/chatgpt-tools.js': {
    count: 5,
    keep: 'per host',
    why: 'ChatGPT connection instructions name the MCP URL, privacy, terms (B5)',
  },
  'server/chinese-homepage.js': { count: 8, keep: 'stays', why: 'myself.md Chinese home page' },
  'server/cloud-app-clients.js': {
    count: 2,
    keep: 'per host',
    why: 'app clients SQL for one origin; B3 adds the second host’s resources',
  },
  'server/dashboard-assets.js': { count: 1, keep: 'stays', why: 'a comment' },
  'server/data-service.js': { count: 1, keep: 'stays', why: 'myself.md app profile review link' },
  'server/dataset-pages.js': { count: 4, keep: 'stays', why: 'public dataset pages' },
  'server/heart-rate-context-client.js': { count: 1, keep: 'stays', why: 'ChatGPT widget tiles' },
  'server/heart-rate-context.js': { count: 2, keep: 'stays', why: 'ChatGPT widget CSP' },
  'server/location-review-client.js': { count: 1, keep: 'stays', why: 'ChatGPT widget tiles' },
  'server/location-review.js': { count: 2, keep: 'stays', why: 'ChatGPT widget CSP' },
  'server/pricing-page.js': { count: 1, keep: 'stays', why: 'myself.md pricing page' },
  'server/public-discovery.js': { count: 2, keep: 'stays', why: 'myself.md MCP registry entry' },
  'server/public-site.js': { count: 9, keep: 'stays', why: 'myself.md marketing pages' },
  'worker/migrations/cloud-app-clients.sql': {
    count: 5,
    keep: 'per host',
    why: 'generated from server/cloud-app-clients.js; B3 adds the second host',
  },
};

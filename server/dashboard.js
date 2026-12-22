import { publicHTML, publicPages } from '../core/public-site.js';
import { datasetDocument } from './dataset-pages.js';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createDashboardService } from './dashboard-service.js';
import { refreshEntitlement } from './billing.js';
import { cloud, history, cloudSubscriptions } from './cloud.js';
import { devices } from './store.js';
import { cancelAgent, revokeQueries } from './data.js';
import { assets, dashboardPolicy } from './dashboard-assets.js';
/** @param {string} path @param {import('node:http').ServerResponse} res @param {string} issuer */
export function dashboardAsset(path, res, issuer) {
  const asset = assets.get(path);
  if (!asset) return false;
  const nonce = randomBytes(18).toString('base64');
  res.writeHead(200, {
    'Content-Type': `${asset[1]}; charset=utf-8`,
    'Cache-Control': 'no-store',
    Vary: 'Accept',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': dashboardPolicy(nonce, new URL(issuer).origin),
  });
  const content = readFileSync(new URL(`../dashboard/dist/${asset[0]}`, import.meta.url));
  res.end(
    asset[1] === 'text/html'
      ? datasetDocument(content.toString('utf8'), path)
          .replace('__STYLE_NONCE__', nonce)
          .replace(
            '__PUBLIC_CONTENT__',
            publicHTML(
              publicPages.get(path.replace(/\/$/, '') || '/') ?? publicPages.get('/') ?? '',
            ),
          )
      : content,
  );
  return true;
}
export const { dashboardApi } = createDashboardService({
  cloud,
  history,
  devices,
  cancelAgent,
  revokeQueries,
  refreshEntitlement,
  cloudSubscriptions,
});

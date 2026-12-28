/* The browser entry for every page the Worker serves from this bundle. The web app lives at
   /dashboard (dashboard/cloud); /cloud redirects there (server/dashboard-assets.js movedPage). */
import { AnalyticsReport } from './analytics-report.js';
import { initializeWebAnalytics } from './analytics.js';
import { createMyselfClient } from './public-client.js';
import { registerPublicTools } from './webmcp.js';
import { brand } from './cloud/brand.js';
import { CloudApp } from './cloud/app.js';
import { LoginPage } from './login.js';
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { setNonce } from 'get-nonce';
import { subscribeRoute } from './navigation.js';
import { AccountDeletion } from './account-deletion.js';
import { MigrationClaim } from './migration-claim.js';
import { DatasetDocumentation } from './dataset-documentation.js';
import { Landing } from './landing.js';

const nonce = document.querySelector('meta[name="style-nonce"]')?.getAttribute('content');
if (nonce) setNonce(nonce);
const root = document.getElementById('root');
if (!root) throw new Error('Dashboard root is missing.');
function pageSnapshot() {
  return location.pathname;
}
function Page() {
  const pathname = useSyncExternalStore(subscribeRoute, pageSnapshot);
  const datasetRoute = pathname.match(/^\/datasets(?:\/(health|screen-time|location|all))?\/?$/);
  const dataset = datasetRoute ? (datasetRoute[1] ?? 'all') : null;
  return pathname === '/' ? (
    <Landing />
  ) : pathname === '/login' || pathname === '/login/' ? (
    <LoginPage />
  ) : pathname === '/operator/analytics' ? (
    <AnalyticsReport />
  ) : pathname === '/delete-account' ||
    (pathname === '/dashboard/callback' && sessionStorage.getItem('myself-delete-account')) ? (
    <AccountDeletion />
  ) : pathname === '/claim' ||
    (['/dashboard', '/dashboard/callback'].includes(pathname) &&
      sessionStorage.getItem('myself-migration-ticket')) ? (
    <MigrationClaim />
  ) : dataset ? (
    <DatasetDocumentation key={pathname} dataset={dataset} />
  ) : (
    <CloudApp pathname={pathname} />
  );
}
createRoot(root).render(<Page />);
initializeWebAnalytics();

const browserContext =
  /** @type {Document & {modelContext?:import('./webmcp.js').ModelContext}} */ (document)
    .modelContext ??
  /** @type {Navigator & {modelContext?:import('./webmcp.js').ModelContext}} */ (navigator)
    .modelContext;
// They read myself.md's public documentation, so Health.md's pages don't offer them.
if (brand.key === 'myselfmd')
  void registerPublicTools(browserContext, createMyselfClient({ origin: location.origin })).catch(
    () => {
      console.warn('Public browser tools could not be registered. Use /mcp or /docs.');
    },
  );

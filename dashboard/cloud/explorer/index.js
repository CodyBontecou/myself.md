// The health explorer's pages (docs/cloud/explorer.md), in the Health.md build only: app.js loads
// this module behind HEALTHMD_WEB, so myself.md's bundle has none of it.
import { useMemo, useSyncExternalStore } from 'react';
import { explorerOf } from './data.js';
import { DayPage } from './day.js';
import { DaysPage } from './days.js';
import { ExplorerMe } from './me.js';
import { MetricPage } from './metric.js';
import { MetricsPage } from './metrics.js';
import { PatternsPage } from './patterns.js';
import { ReviewPage } from './review.js';

/** @type {Record<string, (props:import('./parts.js').PageProps)=>import('react').ReactNode>} */
const pages = {
  '/dashboard': ExplorerMe,
  '/dashboard/metrics': MetricsPage,
  '/dashboard/metric': MetricPage,
  '/dashboard/days': DaysPage,
  '/dashboard/day': DayPage,
  '/dashboard/patterns': PatternsPage,
  '/dashboard/review': ReviewPage,
};

/** @param {()=>void} changed */
const onAddress = (changed) => {
  addEventListener('popstate', changed);
  return () => removeEventListener('popstate', changed);
};

/** @param {{path:string, source:import('../source.js').CloudSource}} props */
export default function Explorer({ path, source }) {
  const explorer = useMemo(() => explorerOf(source), [source]);
  // From one day, metric or review to another only the query changes, which app.js doesn't follow.
  const query = useSyncExternalStore(onAddress, () => location.search);
  const Page = pages[path];
  return Page ? <Page key={query} source={source} explorer={explorer} /> : null;
}

// Insight visibility across owners (docs/cloud/read-api.md). A stored finding cites records from
// one or more owners; it is shown to a viewer only if every owner's store says the viewer may
// read every cited record now (core/data-share.js insightVisible). For the agents/insights
// backend: call this before showing or returning any stored insight.
import { parseInsight } from '../../core/data-share.js';
import { regionOf, storeIn } from './accounts.js';

/**
 * @param {Env} env
 * @param {import('./read.js').Viewer} viewer who is looking, and through which client
 * @param {unknown} insight `{insight_id, inputs:[{owner, record_ids}]}`, as stored
 */
export async function insightVisibleTo(env, viewer, insight) {
  const { inputs } = parseInsight(insight);
  const answers = await Promise.all(
    inputs.map(async ({ owner, recordIds }) => {
      const region = await regionOf(env, owner);
      if (!region) return false;
      return storeIn(env, owner, region).citedVisible(viewer, { owner, recordIds });
    }),
  );
  return answers.every(Boolean);
}

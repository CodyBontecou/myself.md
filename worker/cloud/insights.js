// Insight visibility across owners (docs/cloud/read-api.md). A stored finding cites records from
// one or more owners; it is shown to a viewer only if every owner's store says the viewer may
// read every cited record now (core/data-share.js insightVisible). For the agents/insights
// backend: call this before showing or returning any stored insight.
import { z } from 'zod';
import { parseInsight } from '../../core/data-share.js';
import { regionOf, storeIn } from './accounts.js';
import { readDirectory } from './sharing-store.js';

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

/** The viewer a person's weekly insight job reads as. @param {string} account
 * @returns {import('./read.js').Viewer} */
export function scheduledViewer(account) {
  return {
    account,
    principal: 'agent',
    client: { kind: 'scheduled', id: 'weekly-insights', name: 'Weekly insights' },
  };
}

/** Agents and insights are off below the age of digital consent (owner decision, 23 December 2026).
 * @param {Env} env @param {string} account */
export async function agentsAllowed(env, account) {
  const directory = await readDirectory(env.DIRECTORY, account, []);
  return directory.get(account)?.consentAgeReached === true;
}

/** Names never go into stored text: another person is `{{person:1}}`, the first cited owner who
 * isn't the viewer, and is named when shown. */
const personToken = /\{\{person:(\d+)\}\}/g;

const findingInput = z
  .object({
    text: z.string().trim().min(1).max(600),
    apps: z
      .array(z.enum(['health_md', 'whereday', 'screentime_md']))
      .min(1)
      .max(3),
    basis: z
      .object({
        count: z.number().int().min(1),
        of: z.number().int().min(1).nullable(),
        unit: z.enum(['days', 'nights']),
      })
      .strict(),
    inputs: z
      .array(
        z.object({ owner: z.string(), record_ids: z.array(z.string()).min(1).max(512) }).strict(),
      )
      .min(1)
      .max(7),
  })
  .strict();

/** @param {{owner:string}[]} inputs @param {string} account */
const othersIn = (inputs, account) =>
  inputs.map((input) => input.owner).filter((owner) => owner !== account);

/**
 * Store findings for `account`, in the order given. A finding is dropped unless it is well formed
 * and the account's scheduled agent may read every record it cites now.
 * @param {Env} env @param {string} account @param {readonly unknown[]} findings @param {number} now
 * @returns {Promise<number>} how many were stored
 */
export async function storeInsights(env, account, findings, now) {
  const region = await regionOf(env, account);
  if (!region || !(await agentsAllowed(env, account))) return 0;
  const viewer = scheduledViewer(account);
  const checked = await Promise.all(
    findings.map(async (value) => {
      const parsed = findingInput.safeParse(value);
      if (!parsed.success) return null;
      const { inputs, ...finding } = parsed.data;
      const others = othersIn(inputs, account).length;
      for (const [, index] of finding.text.matchAll(personToken))
        if (Number(index) < 1 || Number(index) > others) return null;
      const insight = { insight_id: `ins_${crypto.randomUUID()}`, inputs };
      return (await insightVisibleTo(env, viewer, insight)) ? { ...insight, finding } : null;
    }),
  );
  const kept = checked.filter((insight) => insight !== null);
  await storeIn(env, account, region).saveInsights(account, kept, now);
  return kept.length;
}

/** This account's stored findings, without the ones that cite someone the viewer hid. Not checked yet.
 * @param {Env} env @param {string} account @param {'us'|'eu'} region
 * @returns {Promise<import('./insights-schema.js').StoredInsight[]>} */
async function candidatesFor(env, account, region) {
  if (!(await agentsAllowed(env, account))) return [];
  const stored = /** @type {import('./insights-schema.js').StoredInsight[]} */ (
    await storeIn(env, account, region).storedInsights(account)
  );
  const hidden = new Set(
    (
      await env.DIRECTORY.prepare('SELECT owner FROM shared_hidden WHERE viewer=?')
        .bind(account)
        .all()
    ).results.map((row) => String(row.owner)),
  );
  return stored.filter((insight) => !insight.inputs.some((input) => hidden.has(input.owner)));
}

/** @param {import('./insights-schema.js').StoredInsight} insight @param {string} account */
const shown = (insight, account) => ({
  id: insight.insight_id,
  created: insight.created,
  apps: insight.finding.apps,
  others: othersIn(insight.inputs, account),
  /** @param {readonly string[]} names the others' names, in the same order */
  text: (names) =>
    insight.finding.text.replace(personToken, (_, index) => names[Number(index) - 1] ?? 'Someone'),
  /** @param {readonly string[]} names */
  basis: (names) => basisText(insight, names),
});

/**
 * The newest insights this viewer may see now: each citation is checked again on every call, and
 * one that is gone or no longer shared hides its whole finding. Hidden findings aren't counted or
 * mentioned.
 * @param {Env} env @param {import('./read.js').Viewer} viewer @param {'us'|'eu'} region
 * @param {number} limit
 */
export async function visibleInsights(env, viewer, region, limit) {
  const candidates = await candidatesFor(env, viewer.account, region);
  /** @type {typeof candidates} */
  const kept = [];
  for (let at = 0; at < candidates.length && kept.length < limit; at += limit) {
    const batch = candidates.slice(at, at + limit);
    // oxlint-disable-next-line eslint/no-await-in-loop -- later batches only when some were hidden
    const visible = await Promise.all(
      batch.map(({ insight_id, inputs }) => insightVisibleTo(env, viewer, { insight_id, inputs })),
    );
    kept.push(...batch.filter((_, index) => visible[index]));
  }
  return kept.slice(0, limit).map((insight) => shown(insight, viewer.account));
}

/**
 * One insight with what it was made from, under the same rule as the list: null for an unknown id
 * and for one this viewer may not see now, without a difference.
 * @param {Env} env @param {import('./read.js').Viewer} viewer @param {'us'|'eu'} region @param {string} id
 */
export async function visibleInsight(env, viewer, region, id) {
  const insight = (await candidatesFor(env, viewer.account, region)).find(
    (candidate) => candidate.insight_id === id,
  );
  if (!insight) return null;
  // Everyone cited first: reading the sources is logged for each relative, so only when it is shown.
  if (!(await insightVisibleTo(env, viewer, { insight_id: id, inputs: insight.inputs })))
    return null;
  const cited = await Promise.all(
    parseInsight({ insight_id: id, inputs: insight.inputs }).inputs.map(
      async ({ owner, recordIds }) => {
        const where = await regionOf(env, owner);
        const sources = where
          ? await storeIn(env, owner, where).citedSources(viewer, { owner, recordIds })
          : null;
        return sources && { owner: owner === viewer.account ? null : owner, sources };
      },
    ),
  );
  if (cited.some((one) => one === null)) return null;
  return { ...shown(insight, viewer.account), cited: cited.filter((one) => one !== null) };
}

/** @param {import('./insights-schema.js').StoredInsight} insight @param {readonly string[]} names */
function basisText({ finding, inputs }, names) {
  const { count, of, unit } = finding.basis;
  const span = of === null ? `${count} ${unit}` : `${count} of the last ${of} ${unit}`;
  const records = inputs.reduce((sum, input) => sum + input.record_ids.length, 0);
  const parts = [`Based on ${span}`, `${records} ${records === 1 ? 'record' : 'records'} cited`];
  if (names.length) {
    const list =
      names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    parts.push(`Uses data shared by ${list}`, 'hidden if they stop sharing');
  }
  return parts.join(' · ');
}

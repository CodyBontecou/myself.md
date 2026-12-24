// The weekly insight run for one person (docs/cloud/agents.md, "The weekly job"). It reads as
// that person's scheduled agent through the Read API only, finds patterns in code
// (core/insight-patterns.js), and asks a model to pick and word a few. The model gets averages
// and differences: no daily values, dates, names, account ids or record ids.
import { z } from 'zod';
import {
  dailySeries,
  findPatterns,
  ownMetricIds,
  patternDays,
  screenMetricIds,
  sharedMetricIds,
  wordingProblem,
} from '../../core/insight-patterns.js';
import { shiftDate } from '../../core/daily-names.js';
import { planOf, regionOf, storeIn } from './accounts.js';
import { peopleSharing, readRange } from './agent-reads.js';
import { agentsAllowed, scheduledViewer, storeInsights, visibleInsights } from './insights.js';
import { agentEnabled, modelFor, permitted, regionsTaken } from './model.js';

/** @typedef {import('../../core/insight-patterns.js').Pattern} Pattern */
/** Counts only, for the log. @typedef {{outcome:'done'|'off'|'no_account'|'child'|'no_plan'|'no_region'|'no_model'|'no_permission'|'no_patterns'|'model_failed'|'running'|'already_ran', people:number, records:number, patterns:number, refused:number, stored:number, model:string|null, input_tokens:number, output_tokens:number, ms:number}} RunReport */

const maxPatterns = 12;
const maxPerMeasure = 3;
const maxFindings = 5;

const system = `You write the weekly insights in myself.md, an app where a person sees their own health, places and screen time data together.

You get patterns that were already found and checked in the person's last ${patternDays} days. Pick the 3 to 5 that are most useful and most different from each other, and write one or two short sentences for each. Pick fewer if fewer are worth reading. Skip what "already_told" says, unless the numbers changed clearly.

Rules:
- Speak to the person as "you", in plain and calm words. No praise, no alarm.
- Use only the facts of that pattern. Copy amounts exactly as written and add no other numbers. Keep the direction (more or less) as given.
- These are things that happened together. Never say or suggest that one caused the other.
- Never name a condition, a treatment or a medicine, and never say what is healthy or normal.
- You may end with one small, optional thing to try, such as "You could try…".
- {{person:1}} stands for someone who shares data with this person. When a pattern has it, use it exactly as written, and don't judge or guess about them.`;

const answer = z.object({ findings: z.array(z.object({ pattern: z.string(), text: z.string() })) });
const answerSchema = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: { pattern: { type: 'string' }, text: { type: 'string' } },
        required: ['pattern', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['findings'],
  additionalProperties: false,
};

/**
 * Write this week's insights for one person, and log counts (never values, text or ids).
 * `week` names the run: each is done once per account, however often it is asked for.
 * @param {Env} env @param {string} account @param {number} now @param {string} week @returns {Promise<RunReport>}
 */
export async function runWeeklyInsights(env, account, now, week) {
  const started = Date.now();
  /** @type {RunReport} */
  const report = {
    outcome: 'done',
    people: 0,
    records: 0,
    patterns: 0,
    refused: 0,
    stored: 0,
    model: null,
    input_tokens: 0,
    output_tokens: 0,
    ms: 0,
  };
  report.outcome = await run(env, account, now, week, report);
  report.ms = Date.now() - started;
  console.log(JSON.stringify({ insight_run: report }));
  return report;
}

/** @param {Env} env @param {string} account @param {number} now @param {string} week @param {RunReport} report @returns {Promise<RunReport['outcome']>} */
async function run(env, account, now, week, report) {
  if (!agentEnabled(env)) return 'off';
  const region = await regionOf(env, account);
  if (!region) return 'no_account';
  // Decided before anything is read.
  if (!(await agentsAllowed(env, account))) return 'child';
  if (!(await planOf(env, account, now)).active) return 'no_plan';
  if (!regionsTaken(region).length) return 'no_region';
  const model = await modelFor(env, { accountId: account, region });
  if (!model) return 'no_model';
  if (!(await permitted(env, { accountId: account, region }, model.provider)))
    return 'no_permission';

  const own = storeIn(env, account, region);
  const claim = await own.claimInsightRun(account, week, now);
  if (claim !== 'claimed') return claim === 'finished' ? 'already_ran' : 'running';
  let finished = false;
  try {
    const outcome = await write(env, { accountId: account, region }, now, model, report);
    finished = outcome !== 'model_failed';
    return outcome;
  } finally {
    await own.endInsightRun(account, week, finished, now);
  }
}

/** @param {Env} env @param {{accountId:string, region:'us'|'eu'}} me @param {number} now @param {import('./model.js').Model} model @param {RunReport} report @returns {Promise<RunReport['outcome']>} */
async function write(env, { accountId: account, region }, now, model, report) {
  const own = storeIn(env, account, region);

  const viewer = scheduledViewer(account);
  // Yesterday at the latest: today isn't over.
  const end = shiftDate(new Date(now).toISOString().slice(0, 10), -1);
  const start = shiftDate(end, 1 - patternDays);
  // One day more, for nights filed under the day they end.
  const range = /** @type {const} */ ([start, shiftDate(end, 1)]);
  const usable = async () =>
    (await peopleSharing(env, { accountId: account, region }, model.provider)).filter(
      ({ used }) => used,
    );
  const others = await usable();
  const weeks = Array.from({ length: patternDays / 7 }, (_, index) => shiftDate(start, index * 7));
  const reads = await Promise.all([
    readRange(own, viewer, account, ownMetricIds, ...range),
    ...others.map((other) =>
      readRange(
        storeIn(env, other.owner, other.region),
        viewer,
        other.owner,
        sharedMetricIds,
        ...range,
      ),
    ),
  ]);
  const ownItems = [...(reads[0] ?? [])];
  for (const week of weeks)
    ownItems.push(
      // oxlint-disable-next-line eslint/no-await-in-loop -- weeks in turn, to keep the load on the store low
      ...(await readRange(own, viewer, account, screenMetricIds, week, shiftDate(week, 6))),
    );
  const shared = others.map(({ owner }, index) => ({ owner, items: reads[index + 1] ?? [] }));
  report.people = shared.filter((other) => other.items.length > 0).length;
  report.records = ownItems.length + shared.reduce((sum, other) => sum + other.items.length, 0);

  const patterns = varied(
    findPatterns(
      account,
      [
        ...dailySeries(account, ownItems),
        ...shared.flatMap(({ owner, items }) => dailySeries(owner, items)),
      ],
      end,
    ),
  );
  report.patterns = patterns.length;
  if (!patterns.length) return 'no_patterns';

  const byId = new Map(patterns.map((pattern, index) => [`p${index + 1}`, pattern]));
  // An earlier finding holds numbers too: only those about people whose data may be sent.
  const told = (await visibleInsights(env, viewer, region, 10)).filter((insight) =>
    insight.others.every((owner) => others.some((other) => other.owner === owner)),
  );
  const citedOwners = new Set([
    ...patterns.flatMap(({ inputs }) => inputs.map(({ owner }) => owner)),
    ...told.flatMap((insight) => insight.others),
  ]);
  /** @type {z.infer<typeof answer>['findings']} */
  let findings;
  try {
    const { output, usage } = await model.ask({
      about: others
        .filter(({ owner }) => citedOwners.has(owner))
        .map((other) => ({ accountId: other.owner, region: other.region })),
      system,
      input: JSON.stringify({
        patterns: [...byId].map(([id, { kind, facts, plain }]) => ({ id, kind, facts, plain })),
        already_told: told.map((insight) => insight.text([])),
      }),
      schema: answerSchema,
      maxOutputTokens: 4000,
    });
    report.model = usage.model;
    report.input_tokens = usage.input_tokens;
    report.output_tokens = usage.output_tokens;
    findings = answer.parse(output).findings;
  } catch {
    // The error isn't logged: a provider's message can quote the request.
    return 'model_failed';
  }

  // Someone may have turned theirs off while the model wrote: nothing about them is stored.
  const still = new Set([account, ...(await usable()).map(({ owner }) => owner)]);
  /** @type {unknown[]} */
  const kept = [];
  for (const { pattern: id, text } of findings) {
    const pattern = byId.get(id);
    // Each pattern once.
    byId.delete(id);
    if (!pattern || wordingProblem(text, pattern)) report.refused += 1;
    else if (kept.length < maxFindings && pattern.inputs.every(({ owner }) => still.has(owner)))
      kept.push({ text, apps: pattern.apps, basis: pattern.basis, inputs: pattern.inputs });
  }
  // Checks every citation again: a share may have stopped since it was read.
  report.stored = await storeInsights(env, account, kept, now);
  return 'done';
}

/** The strongest patterns, at most a few about the same measure. @param {readonly Pattern[]} patterns */
function varied(patterns) {
  /** @type {Map<string, number>} */
  const seen = new Map();
  return patterns
    .filter(({ facts }) => {
      const count = (seen.get(facts.what ?? '') ?? 0) + 1;
      seen.set(facts.what ?? '', count);
      return count <= maxPerMeasure;
    })
    .slice(0, maxPatterns);
}

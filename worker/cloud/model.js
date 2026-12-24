// The one place myself.md Cloud asks a language model (docs/cloud/agents.md, "The model"). Callers
// know only this interface, so the provider, the model and whose key pays can change here without
// touching them. myself.md pays, on its own Claude key (owner decision, 23 December 2026).
import { permissionVersion } from '../../core/agent-permission.js';
import { storeIn } from './accounts.js';

/** @typedef {import('../../core/cloud-regions.js').Region} Region */

/**
 * `input` is JSON text the caller built. `schema` is the JSON Schema `output` must match; callers
 * still validate it. `output` is null when the model gave no usable answer; its tokens are billed
 * all the same.
 * @typedef {{system:string, input:string, schema:Record<string, unknown>, maxOutputTokens:number}} ProviderRequest
 * What callers send: `about` is everyone else whose data `input` holds. Each must have agreed too,
 * and it never reaches the provider.
 * @typedef {ProviderRequest & {about:readonly import('./sharing-routes.js').Account[]}} ModelRequest
 * @typedef {{output:unknown, usage:{model:string, input_tokens:number, output_tokens:number}}} ModelAnswer
 * `provider` is the company the data goes to, as people are told; null for the stand-in.
 * @typedef {{provider:string|null, paidBy:'myself.md'|'person', ask:(request:ModelRequest)=>Promise<ModelAnswer>}} Model
 * @typedef {Omit<Model, 'ask'> & {ask:(request:ProviderRequest)=>Promise<ModelAnswer>}} Provider
 */

/**
 * The route for each region's accounts: whose data its model may be given, by the region the data
 * is stored in. Null: no model yet. Claude's own API can't be kept inside the EU, so EU data goes to
 * no model until there is one that can (owner decision, 23 December 2026). Adding it is a line here
 * and a provider in `modelFor`. The stand-in follows the same routes, so tests see the real rules.
 * @type {Readonly<Record<Region, {takes:readonly Region[]}|null>>}
 */
const routes = { us: { takes: ['us'] }, eu: null };

/** Regions whose data may go to the model that answers for an account in `region`. Empty: no model.
 * @param {Region} region @returns {readonly Region[]} */
export function regionsTaken(region) {
  return routes[region]?.takes ?? [];
}

/** Everything that uses a model, weekly insights and Ask your data, is for a later release (owner
 * decision, 24 December 2026): off unless this is set. @param {Env} env */
export const agentEnabled = (env) =>
  /** @type {{IN_APP_AGENT_ENABLED?:string}} */ (env).IN_APP_AGENT_ENABLED === '1';

/** Whether this person agreed to send data to this provider, in today's words, and hasn't taken it
 * back. @param {Env} env @param {import('./sharing-routes.js').Account} me @param {string|null} provider */
export async function permitted(env, { accountId, region }, provider) {
  const given = await storeIn(env, accountId, region).agentPermission(accountId);
  return (
    given !== null &&
    given.ended === null &&
    given.provider === (provider ?? '') &&
    given.version === permissionVersion(agentEnabled(env))
  );
}

/** The model that answers for this account, or null when there is none. It sends nothing without the
 * permission of the person and of everyone in `about` (owner decision, 24 December 2026), checked
 * before every request, so turning it off stops a run half way too.
 * @param {Env} env @param {import('./sharing-routes.js').Account} me @returns {Promise<Model|null>} */
export async function modelFor(env, me) {
  const model = await providerFor(env, me);
  return (
    model && {
      ...model,
      ask: async ({ about, ...request }) => {
        const agreed = await Promise.all(
          [me, ...about].map((one) => permitted(env, one, model.provider)),
        );
        if (!agreed.every(Boolean)) throw new Error('No permission.');
        return model.ask(request);
      },
    }
  );
}

/** @param {Env} env @param {{region:Region}} me @returns {Promise<Provider|null>} */
async function providerFor(env, me) {
  // Synthetic accounts only until the isolation tests pass with the real model. Turning it on for
  // people is a change here, not a setting.
  if (!agentEnabled(env) || isMyself(env) || !routes[me.region]) return null;
  const { ANTHROPIC_API_KEY: key, MODEL_STAND_IN: standIn } =
    /** @type {{ANTHROPIC_API_KEY?:string, MODEL_STAND_IN?:string}} */ (env);
  // Before the key, so staging can hold a key without using it.
  if (standIn === '1') return standInModel;
  // Loaded on first use: the SDK would add about 90 ms to every cold start, uploads included.
  if (key) return (await import('./claude.js')).claudeModel(key);
  return null;
}

/** @param {Env} env */
function isMyself(env) {
  const origins = [env.PUBLIC_URL, ...(env.PUBLIC_URL_ALIASES ?? '').split(',')].filter(Boolean);
  return origins.some((origin) => new URL(origin).hostname === 'myself.md');
}

/** One branch per caller: insights-job.js, and the two steps of ask.js.
 * @param {{patterns?:Array<{id:string, plain:string}>, topics?:Array<{id:string, label:string}>, people?:string[], question?:string, facts?:Array<{plain:string}>}} input */
function standInOutput({ patterns, topics, people = [], question = '', facts = [] }) {
  if (patterns)
    return {
      findings: patterns.slice(0, 5).map(({ id, plain }) => ({ pattern: id, text: plain })),
    };
  if (!topics) return { paragraphs: [], items: facts.map(({ plain }) => plain) };
  const asked = question.toLowerCase();
  return {
    topics: topics.filter(({ label }) => asked.includes(label.toLowerCase())).map(({ id }) => id),
    people: ['you', ...people.filter((person) => question.includes(person))],
    days: Number(/last (\d+) (?:days|nights)/.exec(asked)?.[1] ?? 28),
  };
}

/** Answers without a model: the first patterns, or every fact, in their fixed words. It says nothing about the
 * quality or cost of a real one. Exported for the tests, which swap its `ask`.
 * @public @type {Provider} */
export const standInModel = {
  provider: null,
  paidBy: 'myself.md',
  ask: async ({ input }) => {
    return {
      output: standInOutput(JSON.parse(input)),
      usage: { model: 'stand-in', input_tokens: 0, output_tokens: 0 },
    };
  },
};

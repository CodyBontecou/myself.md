// The one place myself.md Cloud asks a language model (docs/cloud/agents.md, "The model"). Callers
// know only this interface, so the provider, the model and whose key pays can change here without
// touching them. No provider is connected yet: the owner is deciding whether people may bring
// their own model account.

/**
 * `input` is JSON text the caller built. `schema` is the JSON Schema `output` must match; callers
 * still validate it.
 * @typedef {{system:string, input:string, schema:Record<string, unknown>, maxOutputTokens:number}} ModelRequest
 * @typedef {{output:unknown, usage:{model:string, input_tokens:number, output_tokens:number}}} ModelAnswer
 * @typedef {{paidBy:'myself.md'|'person', ask:(request:ModelRequest)=>Promise<ModelAnswer>}} Model
 */

/** The model that answers for this account, or null when there is none.
 * @param {Env} env @param {string} _account whose settings or key decide, once there is a choice
 * @returns {Promise<Model|null>} */
export async function modelFor(env, _account) {
  return standInAllowed(env) ? standInModel : null;
}

/** Local fixtures and synthetic staging only; refused on myself.md whatever the flag says.
 * @param {Env} env */
function standInAllowed(env) {
  const origins = [env.PUBLIC_URL, ...(env.PUBLIC_URL_ALIASES ?? '').split(',')].filter(Boolean);
  if (origins.some((origin) => new URL(origin).hostname === 'myself.md')) return false;
  return /** @type {{MODEL_STAND_IN?:string}} */ (env).MODEL_STAND_IN === '1';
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
 * quality or cost of a real one. @type {Model} */
const standInModel = {
  paidBy: 'myself.md',
  ask: async ({ input }) => {
    return {
      output: standInOutput(JSON.parse(input)),
      usage: { model: 'stand-in', input_tokens: 0, output_tokens: 0 },
    };
  },
};

// Claude behind the interface in model.js (docs/cloud/agents.md, "The model"). One question, one
// JSON answer: no tools, no conversation, and nothing that says whose data it is.
import Anthropic from '@anthropic-ai/sdk';

const model = 'claude-opus-5-6';

/** @param {string} apiKey @returns {import('./model.js').Provider} */
export function claudeModel(apiKey) {
  // The SDK's own logging is off: it can print the request.
  const client = new Anthropic({ apiKey, timeout: 60_000, maxRetries: 1, logLevel: 'off' });
  return {
    provider: 'Anthropic',
    paidBy: 'myself.md',
    ask: async ({ system, input, schema, maxOutputTokens }) => {
      const message = await client.beta.messages.create({
        model,
        // Includes thinking, which this model always does.
        max_tokens: maxOutputTokens,
        system,
        messages: [{ role: 'user', content: input }],
        output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
        // A safety refusal is tried once more on the model Anthropic picks for it.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });
      return { output: outputOf(message), usage: usageOf(message) };
    },
  };
}

/** Null unless the answer is complete: a refusal or a cut-off answer is billed but unusable.
 * @param {Anthropic.Beta.BetaMessage} message @returns {unknown} */
function outputOf({ stop_reason: stopped, content }) {
  if (stopped !== 'end_turn') return null;
  const text = content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).at(-1);
  try {
    return JSON.parse(text ?? 'null');
  } catch {
    return null;
  }
}

/** All tokens billed, a refused first try included.
 * @param {Anthropic.Beta.BetaMessage} message */
function usageOf({ model: answered, usage }) {
  const tries = usage.iterations?.length ? usage.iterations : [usage];
  return {
    model: answered,
    input_tokens: tries.reduce((sum, one) => sum + one.input_tokens, 0),
    output_tokens: tries.reduce((sum, one) => sum + one.output_tokens, 0),
  };
}

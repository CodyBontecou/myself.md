/** In-app Claude features. All of them are deferred to a later release (owner, 2026-12-24): weekly
 * insights and Ask your data show only when the server turns them on, in
 * `GET /api/cloud/agent/permission`. Missing means off. Assistants connected over MCP are not
 * affected. */

/** @typedef {{ask:boolean,insights:boolean}} ClaudeFeatures */

/** @type {ClaudeFeatures} */
export const claudeOff = Object.freeze({ ask: false, insights: false });

/** @param {import('./synthetic-agents.js').AgentPermission|null|undefined} permission
 * @returns {ClaudeFeatures} */
export const featuresOf = (permission) => ({
  ask: permission?.ask_enabled === true,
  insights: permission?.insights_enabled === true,
});

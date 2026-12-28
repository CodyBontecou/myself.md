// The assistant (MCP) tools a host offers (docs/cloud/hosts.md, "Assistant tools per host").
// myself.md offers every tool. A Health.md host follows the owner's standing guardrail
// (2026-11-14): assistants are read-only on health data, may change app settings such as export
// profiles, and never touch destinations, endpoints, tokens, connections or purchases. So it
// offers no tool that deletes, disconnects, pairs a phone, changes the analytics choice or starts
// a download of everything stored (owner, 2026-12-27). Calling one there answers as for any
// unknown tool. The profile tools stay, without destination changes (`fixedDestinations` in
// server/data-service.js).

import { brandOf } from '../core/brands.js';

/** Tools a Health.md host doesn't offer. */
export const healthmdWithheldTools = /** @type {const} */ ([
  'delete_account',
  'delete_cloud_export',
  'disconnect_phone',
  // Same as disconnect_phone, for a watch: revokes its connection at once.
  'disconnect_watch',
  'create_phone_pairing',
  'set_usage_analytics_preference',
  // A zip of everything stored, with download links that work without a sign-in for a while.
  'export_cloud_data',
  // Only sends the person to the myself.md app's watch settings, which Health.md doesn't have.
  'setup_watch',
]);

/** Whether a host of this brand (core/brands.js) keeps export destinations out of assistants' reach.
 * @param {string} brand */
export const fixedDestinations = (brand) => brand !== 'myselfmd';

/** A tool's title or description in this host's words. Only the service is renamed: "myself.md" on
 * its own (as in "open myself.md on the phone") is the myself.md app, which keeps its name, and
 * tool names never change, so connected assistants keep working.
 * @param {string} text @param {string} brand */
export const hostToolText = (text, brand) =>
  brand === 'myselfmd'
    ? text
    : text.replace(
        /\bmyself\.md(?= (?:Cloud|cloud|account|data|family|website)\b)/g,
        brandOf(brand).name,
      );

/** Leave the withheld tools out of this server: each is registered as usual (so the code that
 * registers it doesn't change) and removed at once, so it isn't listed and a call to it is
 * refused as an unknown tool. The others are described in the host's words. Apply after any other registerTool wrapper (ChatGPT's).
 * @param {import('@modelcontextprotocol/server').McpServer} mcp @param {string} brand */
export function restrictHostTools(mcp, brand) {
  if (brand === 'myselfmd') return;
  const withheld = new Set(/** @type {readonly string[]} */ (healthmdWithheldTools));
  const register = mcp.registerTool.bind(mcp);
  /** @param {Parameters<typeof mcp.registerTool>[0]} name
   * @param {Parameters<typeof mcp.registerTool>[1]} configuration
   * @param {Parameters<typeof mcp.registerTool>[2]} callback */
  const guarded = (name, configuration, callback) => {
    const { title, description, annotations } = configuration;
    const registration = register(
      name,
      {
        ...configuration,
        ...(title ? { title: hostToolText(title, brand) } : {}),
        ...(description ? { description: hostToolText(description, brand) } : {}),
        ...(annotations?.title
          ? { annotations: { ...annotations, title: hostToolText(annotations.title, brand) } }
          : {}),
      },
      callback,
    );
    if (withheld.has(name)) registration.remove();
    return registration;
  };
  mcp.registerTool = guarded;
}

// The assistant (MCP) tools a host offers (docs/cloud/hosts.md, "Assistant tools per host").
// myself.md offers every tool. A Health.md host follows the owner's standing guardrail
// (2026-11-14): assistants are read-only on health data, may change app settings such as export
// profiles, and never touch destinations, endpoints, tokens, connections or purchases. So it
// offers no tool that deletes, disconnects, pairs a phone, changes the analytics choice or starts
// a download of everything stored (owner, 2026-12-27), and none that works only with the myself.md
// app: its paired phones and watches, the files it uploaded before Cloud, and the goals and notes
// saved about them (owner, 2026-12-27). Nor does it offer operator tools (owner, 2026-12-28).
// Health.md's data is read with the myselfmd_* tools. Calling a withheld tool there answers as for
// any unknown tool.

import { brandOf } from '../core/brands.js';

/** Tools that read the files the myself.md app uploaded before Cloud (`exports` in
 * server/cloud-store.js). Nothing Health.md sends is in there. */
const uploadedFileTools = /** @type {const} */ ([
  'list_cloud_exports',
  'read_cloud_export',
  'check_screen_time_readiness',
  'compare_screen_time_experiment_hours',
  'compare_sleep_screen_time',
  'inspect_screen_time_chart',
  'review_activity_sleep',
  'review_heart_rate_context',
  'review_monthly_attention',
  'review_recorded_locations',
  'review_screen_time_experiment',
  'review_strands_day',
  'review_strands_experiment',
  'review_strands_patterns',
  'review_weekly_screen_time',
  'save_screen_time_experiment',
  'suggest_screen_time_experiments',
]);

/** Tools for phones and watches paired with the myself.md app. */
const pairedDeviceTools = /** @type {const} */ ([
  'cancel_watch_export',
  'create_phone_export_profile',
  'diagnose_phone_export',
  'export_phone_data',
  'forget_phone_request',
  'get_pairing_status',
  'get_phone_data_catalog',
  'get_phone_debug_logs',
  'get_phone_export_schedules',
  'get_phone_profile_delivery',
  'get_phone_request',
  'get_watch_state',
  'list_connected_phones',
  'list_connected_watches',
  'list_phone_export_history',
  'list_phone_logs',
  'manage_phone_profiles',
  'manage_phone_whoop',
  'preview_phone_profile_import',
  'query_phone_data',
  'request_phone_debug_access',
  'request_phone_location_capture',
  'request_phone_profile_agent_access',
  'request_phone_profile_permissions',
  'request_watch_export',
  'set_phone_export_schedule_enabled',
  'setup_watch',
]);

/** Saved goals, phone-down experiments and reflections about the myself.md app's data. Without the
 * tools above they can't be set up or reviewed. */
const savedPlanTools = /** @type {const} */ ([
  'save_strands_experiment',
  'list_strands_experiments',
  'cancel_strands_experiment',
  'list_screen_time_experiments',
  'cancel_screen_time_experiment',
  'save_screen_time_reflection',
  'list_screen_time_reflections',
]);

/** Tools about the myself.md app's own plan, purchases, file format, site and analytics. */
const appInformationTools = /** @type {const} */ ([
  'get_cloud_storage',
  'get_lifetime_access',
  'get_public_dataset_catalog',
  'get_public_visualization_catalog',
  'list_export_schemas',
  'read_public_blog',
  // A Health.md host records no usage analytics.
  'get_usage_analytics_preference',
]);

/** Tools for whoever runs the service, registered only for operator accounts. A Health.md host is for
 * its users alone, so an operator is offered the same tools there as anyone (owner, 2026-12-28). */
const operatorTools = /** @type {const} */ (['get_product_analytics_report']);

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
  // Follows an export or delete, neither of which an assistant can start there (owner, 2026-12-28);
  // get_cloud_apps still shows deletes that are running.
  'get_cloud_job',
  ...uploadedFileTools,
  ...pairedDeviceTools,
  ...savedPlanTools,
  ...appInformationTools,
  ...operatorTools,
]);

/** Tools only a Health.md host offers: the health explorer (worker/cloud/explorer-mcp.js), read-only. */
export const explorerToolNames = /** @type {const} */ ([
  'myselfmd_daily_metrics',
  'myselfmd_day_timeline',
  'myselfmd_notes',
  'myselfmd_patterns',
  'myselfmd_review',
]);

/** Also withheld there, but not on ChatGPT, whose setup text is in Health.md's words
 * (chatgptDocumentation): elsewhere it answers with myself.md's documentation. */
export const healthmdDocumentationTool = 'get_public_documentation';

/** Whether a host of this brand (core/brands.js) keeps export destinations out of assistants' reach.
 * A second guard: a Health.md host doesn't offer the profile tools at all (`pairedDeviceTools`).
 * @param {string} brand */
export const fixedDestinations = (brand) => brand !== 'myselfmd';

const toolPrefix = /\bmyselfmd_(?=[a-z])/g;

/** A tool's name on this host: the Cloud tools are `healthmd_*` on a Health.md host and
 * `myselfmd_*` on myself.md (owner, 2026-12-28). @param {string} name @param {string} brand */
export const hostToolName = (name, brand) =>
  brand === 'myselfmd' ? name : name.replace(toolPrefix, `${brand}_`);

/** A schema whose published descriptions are in this host's words; it validates as before.
 * @template T @param {T} schema @param {string} brand @returns {T} */
function hostToolSchema(schema, brand) {
  const standard = /** @type {any} */ (schema)?.['~standard'];
  if (!standard?.jsonSchema) return schema;
  /** @param {'input'|'output'} io */
  const published = (io) => (/** @type {unknown} */ options) =>
    JSON.parse(hostToolText(JSON.stringify(standard.jsonSchema[io](options)), brand));
  return /** @type {T} */ ({
    '~standard': {
      ...standard,
      jsonSchema: { input: published('input'), output: published('output') },
    },
  });
}

/** A tool's title or description in this host's words. Only the service is renamed: "myself.md" on
 * its own (as in "open myself.md on the phone") is the myself.md app, which keeps its name.
 * @param {string} text @param {string} brand */
const hostToolText = (text, brand) =>
  brand === 'myselfmd'
    ? text
    : text
        // Which apps send data is in the answer; a Health.md host doesn't name the others.
        .replace(' (Health.md, Whereday, screentime.md)', '')
        .replace(
          /\bmyself\.md(?= (?:Cloud|cloud|account|data|family|website)\b)/g,
          brandOf(brand).name,
        )
        .replace(toolPrefix, `${brand}_`);

/** Leave the withheld tools out of this server: each is registered as usual (so the code that
 * registers it doesn't change) and removed at once, so it isn't listed and a call to it is
 * refused as an unknown tool. The others are named and described in the host's words. Apply before ChatGPT's wrapper, which knows
 * the tools by their registered names.
 * @param {import('@modelcontextprotocol/server').McpServer} mcp @param {string} brand
 * @param {boolean} [chatgpt] the ChatGPT connection */
export function restrictHostTools(mcp, brand, chatgpt = false) {
  if (brand === 'myselfmd') return;
  const withheld = new Set(/** @type {readonly string[]} */ (healthmdWithheldTools));
  if (!chatgpt) withheld.add(healthmdDocumentationTool);
  const register = mcp.registerTool.bind(mcp);
  /** @param {Parameters<typeof mcp.registerTool>[0]} name
   * @param {Parameters<typeof mcp.registerTool>[1]} configuration
   * @param {Parameters<typeof mcp.registerTool>[2]} callback */
  const guarded = (name, configuration, callback) => {
    const { title, description, annotations, inputSchema, outputSchema } = configuration;
    const registration = register(
      hostToolName(name, brand),
      {
        ...configuration,
        ...(inputSchema ? { inputSchema: hostToolSchema(inputSchema, brand) } : {}),
        ...(outputSchema ? { outputSchema: hostToolSchema(outputSchema, brand) } : {}),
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

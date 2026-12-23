// MCP for sharing (docs/cloud/sharing-api.md, step 3). Every tool calls the same routes the web
// pages use (sharing-routes.js) as an agent caller, so validation, per-viewer handles, the
// access log and the "agents can't change sharing" rule are one code path. Changes to sharing,
// invites and family are owner-only: the read tools return `manage_url` for the person.
import { z } from 'zod';
import { cloudSharingRequest } from './sharing-routes.js';

const handle = z
  .string()
  .regex(/^[A-Za-z0-9_-]{22}$/)
  .describe(
    'A person id from myselfmd_shared_with_me or myselfmd_get_family (ids differ per viewer).',
  );
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/** @param {Record<string, string|number|undefined|null>} params */
const query = (params) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== null) search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};

/**
 * @param {Env} env @param {import('@modelcontextprotocol/server').McpServer} mcp
 * @param {string} subject @param {string|null} client the OAuth client, shown in the access log
 */
export function registerCloudSharingTools(env, mcp, subject, client) {
  /** @param {string} method @param {string} path @param {unknown} [body] */
  const route = async (method, path, body) => {
    const response = await cloudSharingRequest(
      new Request(`${env.PUBLIC_URL}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
      // Never the web client: an MCP caller is always an agent, whatever it claims.
      { subject, client: client === 'myselfmd-dashboard' ? 'mcp' : (client ?? 'mcp') },
    );
    const text = response ? await response.text() : '{"error":"not_found"}';
    const result = /** @type {Record<string, unknown>} */ (JSON.parse(text));
    const status = response?.status ?? 404;
    const structured = status < 400 ? result : Object.assign({ status }, result);
    return {
      content: [{ type: /** @type {const} */ ('text'), text: JSON.stringify(structured) }],
      structuredContent: structured,
      ...(status < 400 ? {} : { isError: true }),
    };
  };
  const manage = `${env.PUBLIC_URL}/cloud/sharing`;

  mcp.registerTool(
    'myselfmd_shared_with_me',
    {
      title: 'See who shares myself.md data with you',
      description:
        'List the people whose myself.md Cloud data you can read: their chosen name, a person id for this viewer, the categories they share, until when, whether via a person or family share, and whether you hid them from your view. Read their data with myselfmd_read_shared_data or myselfmd_daily_series using that id.',
      inputSchema: z.object({}).strict(),
      annotations: Object.assign({ title: 'See who shares myself.md data with you' }, readOnly),
    },
    () => route('GET', '/api/cloud/shared-with-me'),
  );

  mcp.registerTool(
    'myselfmd_set_shared_hidden',
    {
      title: 'Hide or show someone in Shared with me',
      description:
        'Hide or show a person in your own "Shared with me" view. It changes only what you see; their sharing and your access stay as they are.',
      inputSchema: z.object({ person: handle, hidden: z.boolean() }).strict(),
      annotations: {
        title: 'Hide or show someone in Shared with me',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ person, hidden }) => route('PUT', `/api/cloud/shared-with-me/${person}/hidden`, { hidden }),
  );

  mcp.registerTool(
    'myselfmd_read_shared_data',
    {
      title: 'Read myself.md Cloud data (yours or shared with you)',
      description:
        'Run an Agent Data v1 query (schema "healthmd.agent_data_query") against your own myself.md Cloud data, or, with `person`, against what that person shares with you. Operations: catalog, records, record_read, artifacts, artifact_read. You see exactly what the share allows (categories, dates, detail); anything else reads as absent. Each read appears in the owner\'s "Who looked at my data".',
      inputSchema: z
        .object({
          person: handle.optional().describe('Whose data; omit for your own.'),
          query: z
            .record(z.string(), z.unknown())
            .describe(
              'The Agent Data v1 query object, including schema, operation and its fields.',
            ),
        })
        .strict(),
      annotations: Object.assign({ title: 'Read myself.md Cloud data' }, readOnly),
    },
    ({ person, query: q }) => route('POST', '/api/cloud/read', { owner: person ?? null, query: q }),
  );

  mcp.registerTool(
    'myselfmd_daily_series',
    {
      title: 'Compare a daily metric across people',
      description:
        'Daily values of one metric (for example a metric id from the catalog) for you and up to five people who share it with you, from start to end (inclusive, YYYY-MM-DD). Days without data are absent, never zero. Same data as the Compare page. screentime.late_phone_minutes (phone minutes from 23:00 to 04:00, per evening) is derived: a day marked provisional may still change while the next morning’s screen time arrives.',
      inputSchema: z
        .object({
          metric: z.string().min(1).max(200),
          start: day,
          end: day,
          people: z
            .array(z.union([handle, z.literal('me')]))
            .min(1)
            .max(6)
            .describe('Person ids, or "me" for yourself.'),
        })
        .strict(),
      annotations: Object.assign({ title: 'Compare a daily metric across people' }, readOnly),
    },
    ({ metric, start, end, people }) => {
      const search = new URLSearchParams({ metric, start, end });
      for (const person of people) search.append('owner', person === 'me' ? '' : person);
      return route('GET', `/api/cloud/series?${search}`);
    },
  );

  mcp.registerTool(
    'myselfmd_get_sharing',
    {
      title: 'See what you share in myself.md Cloud',
      description: `Read your sharing name (how others see you) and your shares (who, which categories, sensitive categories, dates, detail, bulk download), open invite links and the share categories. A guardian's assistant can read a child's sharing too: pass owner, the child's id from myselfmd_get_family. Creating, changing or stopping a share, and invites, need you on the web: ${manage}. Not available to the assistant of a child under the age of digital consent.`,
      inputSchema: z
        .object({
          owner: z
            .string()
            .regex(/^[A-Za-z0-9_-]{22}$/)
            .optional()
            .describe('A child you are the guardian of (their id from myselfmd_get_family).'),
        })
        .strict(),
      annotations: Object.assign({ title: 'See what you share in myself.md Cloud' }, readOnly),
    },
    async ({ owner }) => {
      const result = await route(
        'GET',
        owner === undefined ? '/api/cloud/shares' : `/api/cloud/shares?owner=${owner}`,
      );
      const page = owner === undefined ? manage : `${manage}?owner=${owner}`;
      if (!result.isError)
        Object.assign(result.structuredContent, {
          manage_url: page,
          // The person's own sharing name, as others see it (null until they choose one).
          your_name: (await route('GET', '/api/cloud/profile')).structuredContent.name ?? null,
        });
      result.content[0] = { type: 'text', text: JSON.stringify(result.structuredContent) };
      return result;
    },
  );

  mcp.registerTool(
    'myselfmd_get_family',
    {
      title: 'See your myself.md family',
      description: `Read your family: members by chosen name, roles, guardians and who is under the age of digital consent, plus open invites for the organizer and the parental consent notice. Creating a family, invites, leaving, removing members, guardian consent and its withdrawal, and deleting a child's data need the person on the web: ${env.PUBLIC_URL}/cloud/family.`,
      inputSchema: z.object({}).strict(),
      annotations: Object.assign({ title: 'See your myself.md family' }, readOnly),
    },
    async () => {
      const result = await route('GET', '/api/cloud/family');
      if (!result.isError)
        Object.assign(result.structuredContent, {
          manage_url: `${env.PUBLIC_URL}/cloud/family`,
          // The parental consent notice a guardian is shown (draft, pending legal review).
          consent_notice: (await route('GET', '/api/cloud/family/consent-notice'))
            .structuredContent,
        });
      result.content[0] = { type: 'text', text: JSON.stringify(result.structuredContent) };
      return result;
    },
  );

  mcp.registerTool(
    'myselfmd_access_log',
    {
      title: 'See who looked at your myself.md data',
      description:
        'Read "Who looked at my data": each read of your myself.md Cloud data by a person or assistant, with when, the categories, dates and counts (never values). Filter by a person id; page with `before` from next_before.',
      inputSchema: z
        .object({
          person: handle.optional(),
          limit: z.number().int().min(1).max(200).optional(),
          before: z.number().int().positive().optional(),
        })
        .strict(),
      annotations: Object.assign({ title: 'See who looked at your myself.md data' }, readOnly),
    },
    ({ person, limit, before }) =>
      route('GET', `/api/cloud/access-log${query({ viewer: person, limit, before })}`),
  );
}

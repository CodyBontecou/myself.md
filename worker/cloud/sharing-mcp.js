// MCP for sharing (docs/cloud/sharing-api.md, step 3). Every tool calls the same routes the web
// pages use (sharing-routes.js) as an agent caller, so validation, per-viewer handles, the
// access log and the rule that an assistant only shares less are one code path. The store decides
// what is less (sharing-store.js). Sharing more, invites and family are the person's own: those
// answers carry `manage_url`.
import { hostFor, linkOrigin } from '../../server/hosts.js';
import { z } from 'zod';
import { sensitiveClasses } from '../../core/data-share.js';
import { shareCategories } from '../../core/metric-registry.js';
import { cloudSharingRequest } from './sharing-routes.js';
import { registerExplorerTools } from './explorer-mcp.js';

const handle = z
  .string()
  .regex(/^[A-Za-z0-9_-]{22}$/)
  .describe(
    'A person id from myselfmd_shared_with_me or myselfmd_get_family (ids differ per viewer).',
  );
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('A calendar day, YYYY-MM-DD, included.');
/** Everything, or a stated part. Left out means everything the person may read.
 * @template {z.ZodObject} Part @param {Part} part */
const allOr = (part) =>
  z
    .discriminatedUnion('type', [
      z
        .object({
          type: z.literal('all_available').describe('Everything the person may read.'),
        })
        .strict(),
      part,
    ])
    .default({ type: 'all_available' });
const idText = z.string().min(1).max(512);
const instant = z.string().max(40).describe('RFC 3339 with an offset, e.g. 2026-12-01T00:00:00Z.');
// The Agent Data v1 query (docs/cloud/read-api.md), spelled out so an assistant can write one, with
// defaults for what is the same in most queries. Unknown fields are refused, never ignored: a
// misspelled filter would otherwise read more than was meant.
const agentQuery = z
  .object({
    schema: z
      .literal('healthmd.agent_data_query')
      .default('healthmd.agent_data_query')
      .describe('Always "healthmd.agent_data_query"; may be omitted.'),
    schema_version: z.literal(1).default(1).describe('Always 1; may be omitted.'),
    operation: z
      .discriminatedUnion('type', [
        z
          .object({ type: z.literal('catalog').describe('Operation: the catalog.') })
          .strict()
          .describe('Which metrics there are, with their ids, counts and dates. Start here.'),
        z
          .object({
            type: z.literal('records').describe('Operation: records.'),
            metrics: allOr(
              z
                .object({
                  type: z.literal('explicit').describe('Only the metrics listed.'),
                  metric_ids: z.array(idText).min(1).describe('Metric ids from the catalog.'),
                })
                .strict(),
            ).describe('Metric ids exactly as the catalog gives them.'),
            sources: allOr(
              z
                .object({
                  type: z.literal('explicit').describe('Only the sources listed.'),
                  source_ids: z.array(idText).min(1).describe('Source ids from earlier records.'),
                })
                .strict(),
            ).describe('Which devices or apps the records come from; omit for all.'),
            dates: allOr(
              z
                .object({
                  type: z.literal('exact').describe('Only these days.'),
                  start_date: day,
                  end_date: day,
                })
                .strict(),
            ).describe('The owner’s own calendar days, both included.'),
            times: allOr(
              z
                .object({
                  type: z.literal('exact').describe('Only this span of time.'),
                  start_inclusive: instant,
                  end_exclusive: instant,
                })
                .strict(),
            ).describe('A span of time, start included, end not; omit for all.'),
            detail_level: z
              .enum(['common', 'lossless'])
              .default('common')
              .describe('common: values as most apps read them; lossless: everything stored.'),
          })
          .strict()
          .describe('The records themselves, with their values.'),
        z
          .object({
            type: z.literal('record_read').describe('Operation: read one record.'),
            record_id: idText.describe('The record_id from a records answer.'),
          })
          .strict()
          .describe('One large record, in base64url chunks.'),
        z
          .object({ type: z.literal('artifacts').describe('Operation: list the files.') })
          .strict()
          .describe('The uploaded files, where bulk download is allowed.'),
        z
          .object({
            type: z.literal('artifact_read').describe('Operation: read one file.'),
            artifact_id: idText.describe('The artifact_id from an artifacts answer.'),
          })
          .strict()
          .describe('One uploaded file, in base64url chunks.'),
      ])
      .describe('What to read: catalog, records, record_read, artifacts or artifact_read.'),
    page: z
      .object({
        max_items: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .default(100)
          .describe('The most items in one answer.'),
        max_bytes: z
          .number()
          .int()
          .min(1)
          .max(1_048_576)
          .default(100_000)
          .describe('The most bytes in one answer.'),
        cursor: z
          .string()
          .max(4096)
          .nullable()
          .default(null)
          .describe(
            'next_cursor from the last answer, with everything else in the query the same.',
          ),
      })
      .strict()
      .prefault({})
      .describe('Page size and the cursor; omit for the first page.'),
  })
  .strict();
const listed = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
/** A share's whole new choice. Every field is required: one left out must not read as a default. */
const narrowed = z
  .object({
    audience: z
      .discriminatedUnion('type', [
        z
          .object({
            type: z.literal('person').describe('A share with one person.'),
            person: handle,
          })
          .strict(),
        z.object({ type: z.literal('family').describe('The share with the family.') }).strict(),
      ])
      .describe('Whose share to narrow. They must have one already.'),
    what: z
      .discriminatedUnion('type', [
        z.object({ type: z.literal('all').describe('Every category.') }).strict(),
        z
          .object({
            type: z.literal('some').describe('Only these categories and metrics.'),
            categories: z
              .array(z.enum(shareCategories.filter((c) => !c.sensitive).map((c) => c.id)))
              .describe('Category ids. Sensitive ones go in `sensitive`.'),
            metric_ids: z.array(idText).describe('Single metrics, by id.'),
          })
          .strict(),
      ])
      .describe('What stays shared.'),
    sensitive: z
      .array(z.enum([...sensitiveClasses]))
      .describe('Sensitive classes that stay shared; [] for none.'),
    from: z.union([day, z.null()]).describe('First day shared, YYYY-MM-DD; null for all history.'),
    until: z.union([instant, z.null()]).describe('When the share ends; null for no end.'),
    detail: z.enum(['summary', 'full']).describe('"summary", or "full" for every sample.'),
    bulk_download: z.boolean().describe('Whether they may download whole files.'),
  })
  .strict();
/** Sharing less: the assistant can't undo it, because sharing again is the person's.
 * @param {string} title */
const lessSharing = (title) => ({
  title,
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
});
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
      new Request(`${linkOrigin(env)}${path}`, {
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
  const manage = `${linkOrigin(env)}/dashboard/sharing`;
  // The explorer's pages are the Health.md host's (docs/cloud/explorer.md), and so are its tools.
  if (hostFor(env, linkOrigin(env))?.brand === 'healthmd') registerExplorerTools(mcp, route);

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
      inputSchema: z
        .object({
          person: handle,
          hidden: z
            .boolean()
            .describe('true hides the person from your list; false shows them again.'),
        })
        .strict(),
      annotations: {
        title: 'Hide or show someone in Shared with me',
        readOnlyHint: false,
        // It overwrites a stored preference (scripts/mcp-review-metadata.js: a write is never
        // non-destructive). Nothing is deleted, and calling it again with the other value undoes it.
        destructiveHint: true,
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
        'Run an Agent Data v1 query (schema "healthmd.agent_data_query") against your own myself.md Cloud data, or, with `person`, against what that person shares with you. Start with operation catalog to learn the metric ids, then records with those ids and dates. Follow next_cursor until it is null. A record with read_with "healthmd_data_record_read" is too large to include: read it with operation record_read, its record_id and the same person. For one number per day, myselfmd_daily_series is shorter. You see exactly what the share allows (categories, dates, detail); anything else reads as absent. Each read appears in the owner\'s "Who looked at my data".',
      inputSchema: z
        .object({
          person: handle.optional().describe('Whose data; omit for your own.'),
          query: agentQuery.describe(
            'An Agent Data v1 query, e.g. {"operation":{"type":"catalog"}}. Only operation is required.',
          ),
        })
        .strict(),
      annotations: Object.assign(
        { title: 'Read myself.md Cloud data (yours or shared with you)' },
        readOnly,
      ),
    },
    ({ person, query: q }) => route('POST', '/api/cloud/read', { owner: person ?? null, query: q }),
  );

  mcp.registerTool(
    'myselfmd_daily_series',
    {
      title: 'Compare a daily metric across people',
      description:
        'Daily values of one metric (its id from operation catalog of myselfmd_read_shared_data) for you and up to five people who share it with you, from start to end (inclusive, YYYY-MM-DD). Days without data are absent, never zero. unit says what the numbers are (s, min, h, count, kcal, bpm, ms); null means unknown, so say so instead of guessing. Same data as the Compare page. screentime.late_phone_minutes (phone minutes from 23:00 to 04:00, per evening) is derived: a day marked provisional may still change while the next morning’s screen time arrives.',
      inputSchema: z
        .object({
          metric: z
            .string()
            .min(1)
            .max(200)
            .describe(
              'A metric id from operation catalog, or a daily name: health.sleep_minutes, health.steps, screentime.late_phone_minutes.',
            ),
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
      description: `Read your sharing name (how others see you) and your shares (who, which categories, sensitive categories, dates, detail, bulk download), open invite links and the share categories. A guardian's assistant can read a child's sharing too: pass owner, the child's id from myselfmd_get_family. Sharing more, new shares and new invites need you on the web: ${manage}. Not available to the assistant of a child under the age of digital consent.`,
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

  /** @param {{isError?:boolean, content:{type:'text', text:string}[], structuredContent:Record<string, unknown>}} result */
  const withPage = (result) => {
    if (!result.isError) Object.assign(result.structuredContent, { manage_url: manage });
    result.content[0] = { type: 'text', text: JSON.stringify(result.structuredContent) };
    return result;
  };
  const undo = `You can't undo this: only the person can share again, at ${manage}. Ask them first.`;

  mcp.registerTool(
    'myselfmd_stop_share',
    {
      title: 'Stop one of your shares',
      description: `End one of the person's own shares: whoever it was with can no longer read what only that share gave them. Another share, such as one with the family, still counts. ${undo} Returns what is still shared; an unknown id changes nothing. Never a child's shares.`,
      inputSchema: z
        .object({ share_id: listed.describe('share_id from myselfmd_get_sharing.') })
        .strict(),
      annotations: lessSharing('Stop one of your shares'),
    },
    async ({ share_id: id }) => withPage(await route('DELETE', `/api/cloud/shares/${id}`)),
  );

  mcp.registerTool(
    'myselfmd_narrow_share',
    {
      title: 'Share less with someone',
      description: `Reduce one of the person's own shares. Read it with myselfmd_get_sharing, copy its whole intent, take away what should no longer be shared, and send every field. Anything wider than today in any field, or a share that doesn't exist, is refused with handoff_required and changes nothing. Choosing nothing ends the share. ${undo} Never a child's shares.`,
      inputSchema: narrowed,
      annotations: lessSharing('Share less with someone'),
    },
    async (intent) => withPage(await route('PUT', '/api/cloud/shares', { intent })),
  );

  mcp.registerTool(
    'myselfmd_withdraw_invite',
    {
      title: 'Withdraw a sharing invite',
      description: `Make one of the person's own open sharing invite links stop working. A share someone already accepted stays: end it with myselfmd_stop_share. ${undo} Returns what is still shared; an unknown id changes nothing. Family invites are managed on the website.`,
      inputSchema: z
        .object({ invite_id: listed.describe('invite_id from myselfmd_get_sharing.') })
        .strict(),
      annotations: lessSharing('Withdraw a sharing invite'),
    },
    async ({ invite_id: id }) => withPage(await route('DELETE', `/api/cloud/shares/invites/${id}`)),
  );

  mcp.registerTool(
    'myselfmd_stop_all_sharing',
    {
      title: 'Stop all your sharing',
      description: `End every one of the person's own shares, the family's included, and withdraw every open sharing invite. ${undo} It doesn't change what others share with them, their family, or a child's shares.`,
      inputSchema: z
        .object({
          confirm: z.literal('stop').describe('"stop", once the person has said yes.'),
        })
        .strict(),
      annotations: lessSharing('Stop all your sharing'),
    },
    async ({ confirm }) => withPage(await route('POST', '/api/cloud/shares/stop-all', { confirm })),
  );

  mcp.registerTool(
    'myselfmd_list_contacts',
    {
      title: 'See who you can share myself.md data with',
      description: `List the people the owner can choose when sharing on the website: their family, people they share with and people who share with them, with each person's chosen name (null until they choose one), whether they are family and who shares with whom. Sharing itself needs the person on the web: ${manage}/new. Empty for the assistant of a child under the age of digital consent.`,
      inputSchema: z.object({}).strict(),
      annotations: Object.assign({ title: 'See who you can share myself.md data with' }, readOnly),
    },
    () => route('GET', '/api/cloud/contacts'),
  );

  mcp.registerTool(
    'myselfmd_get_family',
    {
      title: 'See your myself.md family',
      description: `Read your family: members by chosen name, roles, guardians and who is under the age of digital consent, plus open invites for the organizer and the parental consent notice. Creating a family, invites, leaving, removing members, guardian consent and its withdrawal, and deleting a child's data need the person on the web: ${linkOrigin(env)}/dashboard/family.`,
      inputSchema: z.object({}).strict(),
      annotations: Object.assign({ title: 'See your myself.md family' }, readOnly),
    },
    async () => {
      const result = await route('GET', '/api/cloud/family');
      if (!result.isError)
        Object.assign(result.structuredContent, {
          manage_url: `${linkOrigin(env)}/dashboard/family`,
          // The parental consent notice a guardian is shown, in this host's words.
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
        'Read "Who looked at my data": each read of your myself.md Cloud data by a person or assistant, with when, the categories, dates and counts (never values). Filter by a person id, or to assistants only; page with `before` from next_before.',
      inputSchema: z
        .object({
          person: handle.optional(),
          assistants_only: z
            .boolean()
            .optional()
            .describe('Only reads by assistants, not by people themselves.'),
          limit: z
            .number()
            .int()
            .min(1)
            .max(200)
            .optional()
            .describe('The most entries to return, 1 to 200.'),
          before: z
            .number()
            .int()
            .positive()
            .optional()
            .describe('next_before from the last answer, for the next page.'),
        })
        .strict(),
      annotations: Object.assign({ title: 'See who looked at your myself.md data' }, readOnly),
    },
    ({ person, assistants_only: only, limit, before }) =>
      route(
        'GET',
        `/api/cloud/access-log${query({ viewer: person, assistants_only: only ? 1 : null, limit, before })}`,
      ),
  );
}

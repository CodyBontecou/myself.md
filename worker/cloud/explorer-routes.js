// The health explorer's routes (docs/cloud/explorer.md), for the pages and, through
// explorer-mcp.js, for the person's assistants. Each answers about the caller's own data only.
// cloudSharingRequest calls this after its rule for children's assistants; the store checks that
// rule, and who may write, again.
import { linkOrigin } from '../../server/hosts.js';
import { z } from 'zod';
import { shiftDate } from '../../core/daily-names.js';
import {
  findPatterns,
  historyOf,
  patternDays,
  patternMetrics,
  plainText,
} from '../../core/explore.js';
import { formatMetric } from '../../core/explorer-metrics.js';
import { periodOf, reviewMarkdown, reviewMetrics, reviewOf } from '../../core/explore-review.js';
import { refusalThrown } from './sharing-store.js';

/** @typedef {{accountId:string, region:'us'|'eu'}} Account */
/** @typedef {{metrics:Array<{metric_id:string, name:string, group:string, unit:string, days:Array<{date:string, value:number}>}>, pending_days:number}} Daily */

/** @param {unknown} body @param {number} [status] */
const json = (body, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
/** @param {string} message */
const invalid = (message) => json({ error: 'invalid_request', message }, 400);
const noteBody = z.object({ text: z.string().max(20_000) }).strict();
const pinsBody = z.object({ pins: z.array(z.string().max(80)).max(200) }).strict();

const notePath = /^\/api\/cloud\/notes\/([^/]+)$/;

/** Paths answered here. @param {string} path */
export const explorerPath = (path) =>
  path === '/api/cloud/daily' ||
  path === '/api/cloud/day' ||
  path === '/api/cloud/patterns' ||
  path === '/api/cloud/review' ||
  path === '/api/cloud/notes' ||
  path === '/api/cloud/pins' ||
  notePath.test(path);

/** An account before its first upload. @param {string} path @param {URLSearchParams} query */
function empty(path, query) {
  const start = query.get('start');
  const end = query.get('end');
  if (path === '/api/cloud/daily')
    return json({
      start,
      end,
      metrics: [],
      pending_days: 0,
      pins: [],
      first_date: null,
      sent_by: [],
    });
  if (path === '/api/cloud/notes') return json({ notes: [] });
  return json({ error: 'not_found', message: 'Nothing has been sent yet.' }, 404);
}

/** Today, as the page's clock has it; UTC for an assistant that doesn't say. @param {URLSearchParams} query */
const todayOf = (query) => {
  const asked = query.get('today') ?? '';
  const now = Date.now();
  // Never further ahead than the clocks of the world are.
  return /^\d{4}-\d{2}-\d{2}$/.test(asked) &&
    !Number.isNaN(Date.parse(asked)) &&
    asked <= shiftDate(new Date(now).toISOString().slice(0, 10), 1)
    ? asked
    : new Date(now).toISOString().slice(0, 10);
};

/**
 * @param {Request} request @param {Env} env @param {boolean} isPerson
 * @param {import('./read.js').Viewer|null} viewer the caller, null before their first upload
 * @param {(account?:string)=>any} store their store
 * @param {()=>Promise<{viewer:import('./read.js').Viewer, store:any}>} ensure creates the account
 */
export async function explorerRequest(request, env, isPerson, viewer, store, ensure) {
  const url = new URL(request.url);
  const path = url.pathname;
  const query = url.searchParams;
  const { method } = request;

  if (path === '/api/cloud/pins' || notePath.test(path)) {
    const note = path !== '/api/cloud/pins';
    if (method !== 'PUT' && !(note && method === 'DELETE'))
      return json({ error: note ? 'Use PUT or DELETE.' : 'Use PUT.' }, 405);
    if (!isPerson)
      return json(
        {
          error: 'handoff_required',
          message: note
            ? 'Notes are written by the person, on the web.'
            : 'Pins are chosen by the person, on the web.',
          manage_url: `${linkOrigin(env)}${note ? '/dashboard/days' : '/dashboard/metrics'}`,
        },
        403,
      );
    /** @type {Record<string, unknown>} */
    let input = {};
    if (method === 'PUT') {
      const text = await request.text();
      const parsed = (note ? noteBody : pinsBody).safeParse(
        text.length < 100_000 ? parsedJson(text) : null,
      );
      if (!parsed.success)
        return invalid(note ? 'Give the note’s text.' : 'Give the pinned metrics.');
      input = parsed.data;
    }
    const mine = await ensure();
    return json(
      refusalThrown(
        note
          ? await mine.store.explorer('set_note', mine.viewer, {
              date: decodeURIComponent(notePath.exec(path)?.[1] ?? ''),
              text: input.text ?? '',
            })
          : await mine.store.explorer('set_pins', mine.viewer, input),
      ),
    );
  }

  if (method !== 'GET') return json({ error: 'Use GET.' }, 405);
  if (!viewer) return empty(path, query);
  /** @param {string} action @param {Record<string, unknown>} input */
  const ask = async (action, input) =>
    /** @type {any} */ (refusalThrown(await store().explorer(action, viewer, input)));
  const range = { start: query.get('start') ?? undefined, end: query.get('end') ?? undefined };
  if (path === '/api/cloud/daily') {
    const metrics = query.getAll('metric');
    return json(await ask('daily', { ...range, ...(metrics.length ? { metrics } : {}) }));
  }
  if (path === '/api/cloud/day')
    return json(
      await ask('day', { date: query.get('date'), timezone: query.get('timezone') ?? undefined }),
    );
  if (path === '/api/cloud/notes') return json(await ask('notes', range));

  const today = todayOf(query);
  if (path === '/api/cloud/patterns') {
    const end = shiftDate(today, -1);
    const daily = /** @type {Daily} */ (
      await ask('daily', { start: shiftDate(end, 1 - patternDays), end, metrics: patternMetrics })
    );
    const { patterns, unclear } = findPatterns(historyOf(daily.metrics), end);
    return json({
      end,
      days: patternDays,
      pending_days: daily.pending_days,
      patterns: patterns.map(({ kind, metric, with: other, sides, text, basis }) => ({
        kind,
        metric_id: metric.id,
        with_metric_id: other?.id,
        text: plainText(text),
        basis,
        sides: sides.map(({ name, values, average }) => ({
          name,
          days: values.length,
          average: formatMetric(metric, average),
        })),
      })),
      nothing_clear: unclear.map((pair) => ({
        metric_id: pair.metric.id,
        with_metric_id: pair.with.id,
        days: pair.days,
      })),
      note: 'Plain arithmetic on the person’s own days. A pattern says two things went together, not that one caused the other. Not medical advice.',
    });
  }
  // /api/cloud/review
  const period = periodOf(query.get('period') ?? '');
  if (!period || period.start >= today)
    return invalid('Give a period: a week as 2026-W51, a month as 2026-12 or a year as 2026.');
  const [daily, { notes }] = await Promise.all([
    /** @type {Promise<Daily>} */ (
      ask('daily', { start: period.before.start, end: period.end, metrics: reviewMetrics })
    ),
    ask('notes', { start: period.start, end: period.end }),
  ]);
  const review = reviewOf(historyOf(daily.metrics), notes, period, today);
  return json({
    period: period.id,
    start: period.start,
    end: period.end,
    so_far: review.ongoing,
    days_with_data: review.daysWithData,
    pending_days: daily.pending_days,
    markdown: reviewMarkdown(review),
  });
}

/** @param {string} text @returns {unknown} */
function parsedJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

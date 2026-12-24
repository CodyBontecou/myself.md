// When weekly insights run (docs/cloud/agents.md, "The schedule"): on Mondays the daily cron
// queues one message per account with a paid app, and the queue runs them one at a time each.
// A message holds an opaque account id and the week, nothing else.
import { purchaseCountsSql } from './beta.js';
import { z } from 'zod';
import { runWeeklyInsights } from './insights-job.js';
import { agentEnabled } from './model.js';

const message = z.object({ account: z.string(), week: z.string() }).strict();
/** The queue, or null where none is set up. Production has none until the owner agrees to it.
 * @param {Env} env @returns {Queue|null} */
function queueOf(env) {
  return /** @type {{INSIGHTS_QUEUE?:Queue}} */ (env).INSIGHTS_QUEUE ?? null;
}
/** Queues take up to 100 messages at once. */
const pageSize = 100;

/** Queue this week's runs, on Mondays (UTC). Who really gets one is decided by the run.
 * @param {Env} env @param {number} now @returns {Promise<number>} how many were queued */
export async function queueWeeklyInsights(env, now) {
  const queue = queueOf(env);
  const today = new Date(now);
  if (!agentEnabled(env) || !queue || today.getUTCDay() !== 1) return 0;
  const week = today.toISOString().slice(0, 10);
  let queued = 0;
  let after = '';
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each page starts after the last
    const { results } = await env.DIRECTORY.prepare(
      `SELECT DISTINCT account_id FROM cloud_purchases p
       WHERE revoked=0 AND ${purchaseCountsSql('p')} AND (expires_at IS NULL OR expires_at>?) AND account_id>? ORDER BY account_id LIMIT ?`,
    )
      .bind(now, after, pageSize)
      .all();
    const accounts = results.map((row) => String(row.account_id));
    if (accounts.length)
      // oxlint-disable-next-line eslint/no-await-in-loop -- as above
      await queue.sendBatch(accounts.map((account) => ({ body: { account, week } })));
    queued += accounts.length;
    after = accounts.at(-1) ?? '';
    if (accounts.length < pageSize) return queued;
  }
}

/** Queue one run by hand, for a synthetic account on staging. Returns whether there is a queue.
 * @param {Env} env @param {string} account */
export async function queueInsightRun(env, account) {
  const queue = queueOf(env);
  await queue?.send({ account, week: `request-${crypto.randomUUID()}` });
  return queue !== null;
}

/** Run each message's account. A failed model, or a run still going, is tried again later.
 * @param {Env} env @param {MessageBatch} batch */
export async function runQueuedInsights(env, batch) {
  for (const item of batch.messages) {
    const parsed = message.safeParse(item.body);
    if (!parsed.success) {
      item.ack();
      continue;
    }
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- batches hold one message
      const { outcome } = await runWeeklyInsights(
        env,
        parsed.data.account,
        Date.now(),
        parsed.data.week,
      );
      if (outcome === 'model_failed') item.retry();
      else if (outcome === 'running') item.retry({ delaySeconds: 1800 });
      else item.ack();
    } catch (error) {
      // The error's name only: a message may hold ids.
      console.error(
        JSON.stringify({ insight_run_error: error instanceof Error ? error.name : 'unknown' }),
      );
      item.retry();
    }
  }
}

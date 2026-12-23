// The three Stripe calls the guardian card check makes, for local runs only: no key, no network.
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

/** A server answering as api.stripe.com, and `pay`, which completes a checkout like a card would. */
export function fakeStripe() {
  /** @type {Map<string, Record<string, unknown>>} */
  const sessions = new Map();
  const server = createServer(async (request, response) => {
    /** @type {Buffer[]} */
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    const path = String(request.url);
    /** @type {unknown} */
    let body = null;
    if (request.method === 'POST' && path === '/v1/checkout/sessions') {
      const id = `cs_test_${randomBytes(12).toString('hex')}`;
      const metadata = Object.fromEntries(
        [...form].flatMap(([key, value]) => {
          const name = /^metadata\[(\w+)\]$/.exec(key)?.[1];
          return name ? [[name, value]] : [];
        }),
      );
      body = {
        id,
        url: `https://checkout.stripe.com/c/pay/${id}`,
        livemode: false,
        status: 'open',
        payment_status: 'unpaid',
        amount_total: Number(form.get('line_items[0][price_data][unit_amount]')),
        payment_intent: null,
        expires_at: Number(form.get('expires_at')),
        metadata,
      };
      sessions.set(id, /** @type {Record<string, unknown>} */ (body));
    } else if (request.method === 'GET') {
      body = sessions.get(path.replace('/v1/checkout/sessions/', '')) ?? null;
    } else if (path === '/v1/refunds') {
      body = { id: 're_fake', status: 'succeeded' };
    }
    response.statusCode = body ? 200 : 404;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(body ?? { error: {} }));
  });
  /** @param {string} id @param {'good'|'declined'} card */
  const pay = async (id, card) => {
    const session = sessions.get(id);
    if (!session) throw new Error('No such checkout.');
    if (card === 'declined') return;
    Object.assign(session, {
      status: 'complete',
      payment_status: 'paid',
      payment_intent: `pi_${id.slice(8)}`,
    });
  };
  return { server, pay };
}

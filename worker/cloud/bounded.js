// Small concurrency and retry helpers for the store's storage-bound steps (deletes, exports).

/**
 * Run `work` over `items` in order, at most `limits.count` at once and, together, at most
 * `limits.bytes` of input in flight (by `sizeOf`); an item larger than the budget runs alone.
 * After a failure nothing new starts, and the call waits for every started item to settle, so
 * the caller can clean up what finished. Returns the finished results and the first error.
 * @template T, R
 * @param {readonly T[]} items @param {(item: T) => number} sizeOf
 * @param {{count:number, bytes:number}} limits @param {(item: T) => Promise<R>} work
 * @returns {Promise<{results: {item: T, result: R}[], error: unknown, failed: boolean}>}
 */
export function boundedPool(items, sizeOf, limits, work) {
  /** @type {{item: T, result: R}[]} */
  const results = [];
  const state = { error: /** @type {unknown} */ (undefined), failed: false };
  let next = 0;
  let running = 0;
  let bytes = 0;
  return new Promise((resolve) => {
    /** @param {T} item @param {number} size */
    const start = async (item, size) => {
      try {
        results.push({ item, result: await work(item) });
      } catch (reason) {
        if (!state.failed) state.error = reason;
        state.failed = true;
      }
      running -= 1;
      bytes -= size;
      pump();
    };
    const pump = () => {
      while (!state.failed && next < items.length) {
        const item = /** @type {T} */ (items[next]);
        const size = Math.max(0, sizeOf(item));
        if (running > 0 && (running >= limits.count || bytes + size > limits.bytes)) break;
        next += 1;
        running += 1;
        bytes += size;
        void start(item, size);
      }
      if (running === 0 && (state.failed || next >= items.length))
        resolve({ results, error: state.error, failed: state.failed });
    };
    pump();
  });
}

/** A storage call tried up to three times, waiting 1 s and then 2 s, before the step fails.
 * @template T @param {() => Promise<T>} call @param {number} [waitMs] first wait (tests pass 0)
 * @returns {Promise<T>} */
export async function withRetries(call, waitMs = 1000) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another
      return await call();
    } catch (error) {
      if (attempt >= 2) throw error;
      // oxlint-disable-next-line no-await-in-loop -- as above
      await new Promise((done) => setTimeout(done, waitMs * (attempt + 1)));
    }
  }
}

// Poll-based waiting for the suite.
//
// S8 rules restated as helper behaviour (04-02-build-and-environment.md "Waiting"):
// every wait is a poll with a deadline. There is no fixed sleep anywhere in the
// suite — the interval below is the pause between poll attempts, not a wait for
// something to finish. No test asserts how long anything took; a deadline is a
// timeout, not an expectation.

/**
 * Retries tryFn until it resolves truthy or the deadline passes.
 *
 * An error thrown (or a promise rejected) by tryFn is recorded as the last
 * error and the attempt is retried — unless the error carries the property
 * `retryable === false`: such an error is a named, non-retryable failure (a
 * container that stopped during boot, for example) and is rethrown at once, so
 * the test fails immediately with the named reason instead of polling until
 * the deadline. When the deadline passes, the thrown deadline error carries
 * the last error (as `cause` and in its message), so a failure names the
 * reason the condition never became true.
 *
 * @param {() => (boolean | Promise<boolean>)} tryFn - one poll attempt
 * @param {{ deadlineMs: number, intervalMs?: number }} options
 * @returns {Promise<true>} resolves truthy when an attempt returned truthy
 * @throws {Error} when the deadline passes before the condition became true
 */
export async function pollUntil(tryFn, { deadlineMs, intervalMs = 1000 }) {
  if (typeof tryFn !== 'function') throw new TypeError('pollUntil: tryFn must be a function');
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    throw new TypeError('pollUntil: deadlineMs must be a positive number of milliseconds');
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new TypeError('pollUntil: intervalMs must be a positive number of milliseconds');
  }
  const deadline = Date.now() + deadlineMs;
  let lastError;
  for (;;) {
    let value = false;
    try {
      value = await tryFn();
    } catch (error) {
      // A named non-retryable failure (retryable === false) is rethrown at
      // once; every other error is recorded and retried, as before.
      if (error?.retryable === false) throw error;
      lastError = error;
    }
    if (value) return true;
    if (Date.now() >= deadline) {
      const base = `pollUntil: the deadline of ${deadlineMs}ms passed before the condition became true`;
      const error = new Error(lastError ? `${base}; last error: ${describe(lastError)}` : base);
      if (lastError) error.cause = lastError;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

function describe(error) {
  const message = error instanceof Error ? error.message : String(error);
  const trimmed = message.trim();
  return trimmed.length > 0 ? trimmed : error.constructor?.name ?? 'unknown error';
}

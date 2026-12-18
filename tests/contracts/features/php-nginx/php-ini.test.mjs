// Builds: php-nginx
// Spec: docs/php-nginx.md › "A word on `PHP_PROD_DEBUG`"
// Spec: docs/php-nginx.md › "Configuration via Environment Variables"
// Tests: a production boot keeps the locked-down php.ini production settings
// Tests: PHP_PROD_DEBUG=true relaxes the production php.ini settings

// Feature contract for the php-nginx production php.ini and its PHP_PROD_DEBUG
// override (area 3.2). docs/php-nginx.md › "A word on `PHP_PROD_DEBUG`":
// - "By default, the x.php.prod.ini configuration is optimized for security and
//   performance, which means error display is turned off and opcache is locked
//   down."
// - "if you set `PHP_PROD_DEBUG=true`, the entrypoint script will relax several
//   of these settings ... When you enable it, it modifies the php.ini:
//   `display_errors=On` ..., `display_startup_errors=On` ...,
//   `error_reporting=E_ALL & ~E_DEPRECATED` ...,
//   `opcache.validate_timestamps=1` ..."
// - "The changes will be reflected in the corresponding `PHP_PROD_*`
//   environment variables."
// The PHP_PROD_* defaults come from the variable table (docs/php-nginx.md ›
// "Configuration via Environment Variables"): PHP_PROD_DISPLAY_ERRORS `Off`,
// PHP_PROD_DISPLAY_STARTUP_ERRORS `Off`, PHP_PROD_ERROR_REPORTING
// `E_ALL & ~E_DEPRECATED & ~E_STRICT`, PHP_PROD_OPCACHE_VALIDATE_TIMESTAMPS
// `0`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

// Boot readiness values are per contract and generous (04-02, "Waiting").
const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

/** Readiness: every supervisord program RUNNING and the HTTP probe answering. */
async function waitUntilReady(c) {
  let lastStatus = null;
  await pollUntil(async () => {
    const status = await exec(c, ['supervisorctl', 'status']);
    if (/is not running/i.test(status.stderr)) {
      const stopped = `the container ${c.name} stopped during boot: ${status.stderr.trim()}`;
      throw Object.assign(
        new Error(lastStatus === null ? stopped : `${stopped}\nlast supervisord status table:\n${lastStatus}`),
        { retryable: false },
      );
    }
    const table = status.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
    if (table.length === 0) return false; // supervisord is not answering yet; keep polling
    if (!table.every((line) => /\bRUNNING\b/.test(line))) {
      lastStatus = table.join('\n');
      const error = new Error(`a supervisord program is not RUNNING on boot; supervisord status table:\n${lastStatus}`);
      if (table.some((line) => /\b(FATAL|EXITED|STOPPED)\b/.test(line))) error.retryable = false;
      throw error;
    }
    lastStatus = table.join('\n');
    const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    return http.exitCode === 0 && /^\d{3}$/.test(http.stdout.trim());
  }, { deadlineMs: BOOT_DEADLINE_MS, intervalMs: BOOT_INTERVAL_MS });
}

async function printEnv(c, name) {
  const out = await exec(c, ['bash', '-c', `printenv ${name} || true`]);
  return out.stdout.trim();
}

test('a production boot keeps the locked-down php.ini production settings', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  // The defaults the PHP_PROD_DEBUG=true boot below relaxes away, each one
  // documented in the variable table ("Overrides ... in production mode").
  const c = await startDetached({ image, name: 'php-ini-production' });
  try {
    await waitUntilReady(c);
    const expectations = [
      { name: 'PHP_PROD_DISPLAY_ERRORS', expected: 'Off', doc: 'docs/php-nginx.md › "Configuration via Environment Variables" › row PHP_PROD_DISPLAY_ERRORS' },
      { name: 'PHP_PROD_DISPLAY_STARTUP_ERRORS', expected: 'Off', doc: 'docs/php-nginx.md › "Configuration via Environment Variables" › row PHP_PROD_DISPLAY_STARTUP_ERRORS' },
      { name: 'PHP_PROD_ERROR_REPORTING', expected: 'E_ALL & ~E_DEPRECATED & ~E_STRICT', doc: 'docs/php-nginx.md › "Configuration via Environment Variables" › row PHP_PROD_ERROR_REPORTING' },
      { name: 'PHP_PROD_OPCACHE_VALIDATE_TIMESTAMPS', expected: '0', doc: 'docs/php-nginx.md › "Configuration via Environment Variables" › row PHP_PROD_OPCACHE_VALIDATE_TIMESTAMPS' },
    ];
    for (const expectation of expectations) {
      const value = await printEnv(c, expectation.name);
      assert.equal(
        value,
        expectation.expected,
        expectation.doc + ': the locked-down production default holds on a production boot; expected '
          + JSON.stringify(expectation.expected) + ', got:\n' + JSON.stringify(value),
      );
    }
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('PHP_PROD_DEBUG=true relaxes the production php.ini settings', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  // The four documented relaxations, each reflected in its PHP_PROD_* variable
  // ("The changes will be reflected in the corresponding PHP_PROD_*
  // environment variables").
  const c = await startDetached({ image, name: 'php-ini-proddebug', env: { PHP_PROD_DEBUG: 'true' } });
  try {
    await waitUntilReady(c);
    const expectations = [
      { name: 'PHP_PROD_DISPLAY_ERRORS', expected: 'On', doc: 'display_errors=On' },
      { name: 'PHP_PROD_DISPLAY_STARTUP_ERRORS', expected: 'On', doc: 'display_startup_errors=On' },
      { name: 'PHP_PROD_ERROR_REPORTING', expected: 'E_ALL & ~E_DEPRECATED', doc: 'error_reporting=E_ALL & ~E_DEPRECATED' },
      { name: 'PHP_PROD_OPCACHE_VALIDATE_TIMESTAMPS', expected: '1', doc: 'opcache.validate_timestamps=1' },
    ];
    for (const expectation of expectations) {
      const value = await printEnv(c, expectation.name);
      assert.equal(
        value,
        expectation.expected,
        'docs/php-nginx.md › "A word on `PHP_PROD_DEBUG`": PHP_PROD_DEBUG=true relaxes the production php.ini setting ('
          + expectation.doc + ', reflected in ' + expectation.name + '); expected '
          + JSON.stringify(expectation.expected) + ', got:\n' + JSON.stringify(value),
      );
    }
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

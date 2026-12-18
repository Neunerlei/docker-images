// Builds: php-nginx
// Spec: docs/common.md › "Health check opt-out (php-nginx)"
// Tests: the fpm-ping and fpm-status locations answer without credentials under global basic auth
// Tests: the fpm-ping and fpm-status locations render the documented access rule and auth opt-out

// Feature contract for the php-nginx health check opt-out.
//
// Documentation promises (docs/common.md › "Health check opt-out
// (php-nginx)"):
// - The `/fpm-ping` and `/fpm-status` locations carry an unconditional
//   `auth_basic off;` **plus `allow 127.0.0.1; deny all;`** — the opt-out
//   exists so health checks from INSIDE the container keep working under a
//   global auth they cannot send credentials for.
// - The access rule is evaluated before authentication, so only in-container
//   probes succeed; an outside probe is answered 403 by the `deny all;`
//   regardless of any credentials.
//
// Accepted limitation (07-open-questions.md): the outside-probe 403 promise
// is not testable from inside the container. This contract asserts the
// in-container success and the rendered access rule instead.
//
// The global auth (`NGINX_BASIC_AUTH`) is set so the opt-out has something to
// opt out of: the rest of the server challenges, while the two health
// locations answer from inside the container without credentials. The access
// rule is asserted on the rendered configuration that `nginx -T` dumps; the
// location block name is a literal the documentation does not state (read
// from the source, as the rules allow).
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

// Boot readiness values are per contract and generous (04-02, "Waiting"):
// the deadline is a timeout, not an expectation; no test asserts durations.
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

/** HTTP status probe inside the container (curl -w %{http_code}). */
function httpStatus(c, url) {
  return exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', url]);
}

/** The full running nginx configuration, one string (nginx -T, merged output). */
function renderedNginxConfig(c) {
  return exec(c, ['bash', '-c', 'nginx -T 2>&1']);
}

const FPM_LOCATION_HEADER = 'location ~ ^/(fpm-status|fpm-ping)$ {';

test('the fpm-ping and fpm-status locations answer without credentials under global basic auth', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  // The global auth protects the whole server; the two health locations opt
  // out of it for in-container probes (docs/common.md › "Health check opt-out
  // (php-nginx)").
  const c = await startDetached({
    image,
    name: 'fpm-ping-opt-out',
    env: { NGINX_BASIC_AUTH: 'probe-user probe-pass' },
  });
  try {
    await waitUntilReady(c);

    const ping = await httpStatus(c, 'http://127.0.0.1/fpm-ping');
    assert.equal(
      ping.stdout.trim(),
      '200',
      'docs/common.md › "Health check opt-out (php-nginx)": /fpm-ping answers from inside the container without '
        + `credentials under a global basic auth; expected HTTP 200, got ${JSON.stringify(ping.stdout.trim())} (curl exit code ${ping.exitCode}${ping.stderr.trim() === '' ? '' : `, stderr: ${ping.stderr.trim()}`})`,
    );
    const status = await httpStatus(c, 'http://127.0.0.1/fpm-status');
    assert.equal(
      status.stdout.trim(),
      '200',
      'docs/common.md › "Health check opt-out (php-nginx)": /fpm-status answers from inside the container without '
        + `credentials under a global basic auth; expected HTTP 200, got ${JSON.stringify(status.stdout.trim())} (curl exit code ${status.exitCode}${status.stderr.trim() === '' ? '' : `, stderr: ${status.stderr.trim()}`})`,
    );

    // The opt-out is an opt-out: the rest of the server still challenges.
    const root = await httpStatus(c, 'http://127.0.0.1/');
    assert.equal(
      root.stdout.trim(),
      '401',
      'docs/common.md › "Health check opt-out (php-nginx)": the opt-out exists so in-container health checks keep '
        + `working — the global auth still protects everything else; expected HTTP 401 on / without credentials, got ${JSON.stringify(root.stdout.trim())}`,
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('the fpm-ping and fpm-status locations render the documented access rule and auth opt-out', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const c = await startDetached({
    image,
    name: 'fpm-ping-access-rule',
    env: { NGINX_BASIC_AUTH: 'probe-user probe-pass' },
  });
  try {
    await waitUntilReady(c);

    const config = await renderedNginxConfig(c);
    assert.equal(
      config.exitCode,
      0,
      'docs/common.md › "Health check opt-out (php-nginx)": the rendered nginx configuration loads (nginx -T); expected exit code 0, got '
        + config.exitCode,
    );

    // The documented rule, rendered: auth_basic off; plus allow 127.0.0.1;
    // deny all; in the /fpm-ping and /fpm-status location block. The block is
    // sliced out of the dump before the directives are asserted: another
    // snippet of the image (the generated error-page snippet guards its own
    // location with `auth_basic off;` too) carries the same directive, so a
    // whole-dump search could pass from the wrong block. The block carries no
    // nested braces (shipped template), so the first `}` after the header
    // closes it.
    const blockStart = config.stdout.indexOf(FPM_LOCATION_HEADER);
    assert.ok(
      blockStart !== -1,
      [
        'docs/common.md › "Health check opt-out (php-nginx)": the /fpm-ping and /fpm-status locations carry the opt-out.',
        `expected the location block ${JSON.stringify(FPM_LOCATION_HEADER)} in the nginx -T dump, got:\n${config.stdout.slice(0, 2000)}`,
      ].join(' '),
    );
    const closingBrace = config.stdout.indexOf('}', blockStart + FPM_LOCATION_HEADER.length);
    assert.ok(
      closingBrace !== -1,
      [
        'docs/common.md › "Health check opt-out (php-nginx)": the /fpm-ping and /fpm-status location block is closed in the nginx -T dump.',
        `expected a closing brace after ${JSON.stringify(FPM_LOCATION_HEADER)}, got:\n${config.stdout.slice(blockStart, blockStart + 2000)}`,
      ].join(' '),
    );
    const fpmBlock = config.stdout.slice(blockStart, closingBrace);
    for (const directive of ['allow 127.0.0.1;', 'deny all;', 'auth_basic off;']) {
      assert.ok(
        fpmBlock.includes(directive),
        [
          'docs/common.md › "Health check opt-out (php-nginx)": the locations carry an unconditional auth_basic off; '
            + 'plus allow 127.0.0.1; deny all; — the access rule is evaluated before authentication, so only in-container probes succeed.',
          `expected the directive ${JSON.stringify(directive)} inside the sliced /fpm-ping and /fpm-status location block, got:\n${fpmBlock}`,
        ].join(' '),
      );
    }

    // Accepted limitation (07-open-questions.md): the outside-probe 403
    // promise (an orchestrator probe from outside is answered 403 by the
    // `deny all;`) is not testable from inside the container; this contract
    // asserts the in-container behaviour and the rendered access rule only.
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

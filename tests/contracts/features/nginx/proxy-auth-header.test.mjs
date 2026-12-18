// Builds: nginx
// Spec: docs/common.md › "Authorization headers are not forwarded"
// Spec: docs/nginx.md › "Basic Authentication"
// Tests: a proxy location with generated auth does not forward the Authorization header
// Tests: a snippet-owned location decides for itself and forwards the Authorization header

// Feature contract for the Authorization header handling in proxy mode
// (area 3.11, task 3.11.2).
//
// Documentation promises:
// - docs/common.md › "Authorization headers are not forwarded": "A proxy
//   location protected by generated basic auth (its own per-proxy users, or
//   the global auth ...) renders proxy_set_header Authorization ""; — the
//   client authenticated against this server, so forwarding its credentials
//   to the upstream would leak them. Locations owned by a custom snippet and
//   the image's own application runtime are untouched."
// - docs/nginx.md › "Basic Authentication": "Proxy locations protected by
//   generated auth render proxy_set_header Authorization ""; ... A
//   snippet-owned location decides for itself."
//
// The backend that records the header runs INSIDE the container through
// PROXY_APP_COMMAND and PROXY_APP_PORT (docs/nginx.md › "Backends inside the
// container"), which the plan names as the setup for this contract. The
// recorder is a second nginx instance (the tool the nginx image offers for a
// tiny HTTP server) with a config the contract ships as a consumer setup
// copy-in; it echoes the Authorization header it received as its response
// body. The container runs with --network none and curl runs inside the
// container against localhost.
//
// The per-proxy snippet name `app.noauth.conf` follows the documented
// `<key>.<name>.conf` scheme (docs/nginx.md › "1.2 Per-Service Snippets"); a
// snippet with a depth-0 `auth_basic off;` takes ownership of the location
// (docs/common.md › "Custom snippets and ownership"), so the generated
// clearing directive is skipped there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

const RECORDER_PATH = '/tmp/nl-recorder.conf';
// The recorder: nginx as a backend on port 8080, answering every request
// with the Authorization header it received. Temp paths and the pid file live
// in /tmp (the backend runs as www-data via gosu; nginx creates the last
// path component of each temp path itself).
const RECORDER_CONFIG = [
  'daemon off;',
  'pid /tmp/nl-recorder.pid;',
  'error_log /tmp/nl-recorder-error.log warn;',
  'events { }',
  'http {',
  '  access_log off;',
  '  client_body_temp_path /tmp/nl-recorder-body;',
  '  proxy_temp_path /tmp/nl-recorder-proxy;',
  '  fastcgi_temp_path /tmp/nl-recorder-fastcgi;',
  '  uwsgi_temp_path /tmp/nl-recorder-uwsgi;',
  '  scgi_temp_path /tmp/nl-recorder-scgi;',
  '  server {',
  '    listen 8080;',
  '    location / {',
  '      default_type text/plain;',
  '      return 200 "authorization=[$http_authorization]";',
  '    }',
  '  }',
  '}',
].join('\n') + '\n';

// The proxy setup both cases share: a backend command with a port and a
// /app location (docs/nginx.md › "Backends inside the container").
const PROXY_ENV = {
  PROXY_APP_COMMAND: `nginx -e /tmp/nl-recorder-error.log -c ${RECORDER_PATH}`,
  PROXY_APP_PORT: '8080',
  PROXY_APP_PATH: '/app',
};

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
    const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    return http.exitCode === 0 && /^\d{3}$/.test(http.stdout.trim());
  }, { deadlineMs: BOOT_DEADLINE_MS, intervalMs: BOOT_INTERVAL_MS });
}

/**
 * The Authorization header the recorder backend received, via the proxied
 * location. The client request itself carries the credentials (or the header,
 * in the snippet case) — the request must pass the location's authentication
 * before the proxy forwards it, so the echo observes what the backend got
 * from an authenticated client request.
 */
function authEcho(c, authArgs) {
  return exec(c, ['curl', '-s', ...authArgs, 'http://127.0.0.1/app/']);
}

test('a proxy location with generated auth does not forward the Authorization header', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: { [RECORDER_PATH]: RECORDER_CONFIG },
    env: {},
  });
  const c = await startDetached({
    image,
    name: 'proxy-auth-generated',
    custom: setup,
    env: { ...PROXY_ENV, PROXY_APP_BASIC_AUTH: 'testuser test-secret' },
  });
  try {
    await waitUntilReady(c);

    const status = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-u', 'testuser:test-secret', 'http://127.0.0.1/app/']);
    assert.equal(
      status.stdout.trim(),
      '200',
      [
        'docs/nginx.md › "Basic Authentication": per-proxy auth protects the location; correct credentials pass and the request is forwarded.',
        `expected HTTP 200 with the per-proxy credentials, got "${status.stdout.trim()}" (curl exit code ${status.exitCode})`,
      ].join(' '),
    );

    const echo = await authEcho(c, ['-u', 'testuser:test-secret']);
    assert.equal(
      echo.stdout.trim(),
      'authorization=[]',
      [
        'docs/common.md › "Authorization headers are not forwarded": a proxy location protected by generated basic auth renders proxy_set_header Authorization ""; — the client\'s credentials are not forwarded to the upstream.',
        `expected the backend to receive an empty Authorization header ("authorization=[]"), got: ${JSON.stringify(echo.stdout.trim())}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a snippet-owned location decides for itself and forwards the Authorization header', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: {
      [RECORDER_PATH]: RECORDER_CONFIG,
      // The custom snippet owns the location's authentication (a depth-0
      // auth_basic directive), so no generated directives — including the
      // Authorization clearing — are rendered there. The per-proxy
      // credentials are set (PROXY_APP_BASIC_AUTH) so the location would be
      // protected by generated auth without the snippet: the snippet's
      // ownership is what decides between clearing and forwarding.
      '/container/custom/nginx/proxy/app.noauth.conf': 'auth_basic off;\n',
    },
    env: {},
  });
  const c = await startDetached({
    image,
    name: 'proxy-auth-snippet',
    custom: setup,
    env: { ...PROXY_ENV, PROXY_APP_BASIC_AUTH: 'testuser test-secret' },
  });
  try {
    await waitUntilReady(c);

    const status = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', 'Authorization: Basic dXNlcl9pZDpwYXNzX3ZhbHVl', 'http://127.0.0.1/app/']);
    assert.equal(
      status.stdout.trim(),
      '200',
      [
        'docs/common.md › "Custom snippets and ownership" (referenced by "Authorization headers are not forwarded"): the snippet-owned location serves the request (auth_basic off).',
        `expected HTTP 200 from the snippet-owned location, got "${status.stdout.trim()}" (curl exit code ${status.exitCode})`,
      ].join(' '),
    );

    const echo = await authEcho(c, ['-H', 'Authorization: Basic dXNlcl9pZDpwYXNzX3ZhbHVl']);
    assert.equal(
      echo.stdout.trim(),
      'authorization=[Basic dXNlcl9pZDpwYXNzX3ZhbHVl]',
      [
        'docs/common.md › "Authorization headers are not forwarded": locations owned by a custom snippet are untouched — the snippet decides for itself, and the client\'s Authorization header is forwarded.',
        'expected the backend to receive the forwarded header ("authorization=[Basic dXNlcl9pZDpwYXNzX3ZhbHVl]"), got: ' + JSON.stringify(echo.stdout.trim()),
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

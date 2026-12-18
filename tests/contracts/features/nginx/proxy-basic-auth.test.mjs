// Builds: nginx
// Spec: docs/common.md › "Basic Authentication"
// Spec: docs/nginx.md › "Basic Authentication"
// Tests: per-proxy basic auth protects only its location and replaces the global users there
// Tests: the per-proxy password file path is available to an owning snippet

// Feature contract for the per-proxied-service basic authentication of the
// nginx image in proxy mode.
//
// Documentation promises:
// - docs/common.md › "Basic Authentication" and docs/nginx.md › "Basic
//   Authentication": the per-proxy scheme with a `PROXY_<KEY>_` prefix
//   (PROXY_API_BASIC_AUTH, PROXY_API_BASIC_AUTH_2, PROXY_API_BASIC_AUTH_REALM)
//   protects only that service's location and **replaces** the global auth
//   there — its users apply, the global users do not.
// - docs/common.md › "Custom snippets and ownership" (situation 6) and
//   docs/nginx.md › "Basic Authentication": with per-proxy auth set and a
//   proxy snippet declaring `auth_basic`, the snippet takes ownership — the
//   generated snippet stays empty; the password file is still written, so the
//   snippet can point `auth_basic_user_file` at
//   `${NGINX_BASIC_AUTH_DIR}/proxy.<key>.htpasswd` and keep the env-var
//   managed users.
//
// The proxy mode is selected with `PROXY_API_CONTAINER` (docs/nginx.md ›
// "Proxy Service Configuration Variables"); the upstream is a dead `127.0.0.1`
// with the closed port 9 — a loopback address with a closed port, never a
// hostname (hermetic inputs rule 4). The boot reaches readiness (supervisor
// RUNNING, HTTP answers), so the assertions run on a fully booted container.
// A request that passes authentication reaches the dead upstream and answers
// 502 — the status transition 401 → 502 is the observable that the
// credentials were accepted. The `/api` request without credentials shows the
// per-proxy realm in `WWW-Authenticate`; the `/` request without credentials
// shows that the global auth still protects the rest of the server.
//
// The owning snippet is named `api.own-auth.conf`: the generated per-service
// directives live in the reserved name `proxy.d/<key>.auth.conf`
// ("do not name your own snippets like that", docs/common.md › "Custom
// snippets and ownership"). The resolved password file path
// /container/work/nginx-basic-auth/proxy.api.htpasswd is a value the
// documentation states only via the `${NGINX_BASIC_AUTH_DIR}` variable — the
// resolved constant is read from the source, as the rules allow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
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

/**
 * HTTP probe inside the container that returns the status line and every
 * response header of the answer (curl -D - dumps them onto stdout).
 */
function httpHeaders(c, url, credentials = null) {
  const args = ['curl', '-s', '-D', '-', '-o', '/dev/null'];
  if (credentials !== null) args.push('-u', credentials);
  args.push(url);
  return exec(c, args);
}

function statusCodeOf(headersDump) {
  const match = /^HTTP\/[\d.]+ (\d{3})/m.exec(headersDump);
  return match === null ? null : match[1];
}

// A dead upstream: 127.0.0.1 on a closed port (hermetic inputs rule 4). The
// proxy mode is selected by the presence of PROXY_<KEY>_CONTAINER.
const DEAD_UPSTREAM_ENV = { PROXY_API_CONTAINER: '127.0.0.1', PROXY_API_PORT: '9', PROXY_API_PATH: '/api' };
const PASSWORD_FILE = '/container/work/nginx-basic-auth/proxy.api.htpasswd';

test('per-proxy basic auth protects only its location and replaces the global users there', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const c = await startDetached({
    image,
    name: 'proxy-basic-auth-replace',
    env: {
      ...DEAD_UPSTREAM_ENV,
      NGINX_BASIC_AUTH: 'global-user global-pass',
      PROXY_API_BASIC_AUTH: 'api-user api-pass',
      PROXY_API_BASIC_AUTH_REALM: 'API Area',
    },
  });
  try {
    await waitUntilReady(c);

    // The per-proxy auth challenges with its own realm in its location.
    const challenge = await httpHeaders(c, 'http://127.0.0.1/api');
    assert.equal(
      statusCodeOf(challenge.stdout),
      '401',
      'docs/nginx.md › "Basic Authentication": PROXY_API_BASIC_AUTH protects the /api location; '
        + `expected HTTP 401 without credentials, got ${JSON.stringify(statusCodeOf(challenge.stdout))}:\n${challenge.stdout.slice(0, 1000)}`,
    );
    assert.match(
      challenge.stdout,
      /WWW-Authenticate: Basic realm="API Area"/,
      'docs/common.md › "Basic Authentication": PROXY_API_BASIC_AUTH_REALM names the login dialog of that location; '
        + `expected the realm "API Area" in the WWW-Authenticate header, got:\n${challenge.stdout.slice(0, 1000)}`,
    );

    // The per-proxy auth replaces the global auth there: the global users do
    // not apply to /api (docs/nginx.md › "Basic Authentication": "its users
    // apply, the global users do not").
    const globalUser = await httpHeaders(c, 'http://127.0.0.1/api', 'global-user:global-pass');
    assert.equal(
      statusCodeOf(globalUser.stdout),
      '401',
      'docs/nginx.md › "Basic Authentication": the per-service authentication replaces the global one for that '
        + `location — the global users do not apply there; expected HTTP 401 for the global user on /api, got ${JSON.stringify(statusCodeOf(globalUser.stdout))}:\n${globalUser.stdout.slice(0, 1000)}`,
    );

    // The per-proxy users are accepted there: the credentials pass the auth
    // and reach the deliberately dead upstream (127.0.0.1:9), which answers
    // 502 — a 401 would mean the credentials were rejected.
    const apiUser = await httpHeaders(c, 'http://127.0.0.1/api', 'api-user:api-pass');
    assert.equal(
      statusCodeOf(apiUser.stdout),
      '502',
      'docs/common.md › "Basic Authentication": the per-proxy users apply in their location (the upstream is a '
        + `deliberately dead loopback port, so an accepted credential answers 502); expected HTTP 502 for the api user, got ${JSON.stringify(statusCodeOf(apiUser.stdout))}:\n${apiUser.stdout.slice(0, 1000)}`,
    );

    // Only that location: the global auth still protects the rest of the
    // server with its own realm.
    const rootChallenge = await httpHeaders(c, 'http://127.0.0.1/');
    assert.equal(
      statusCodeOf(rootChallenge.stdout),
      '401',
      'docs/nginx.md › "Basic Authentication": the per-proxy auth protects only that service\'s location — the global '
        + `auth still protects the rest of the server; expected HTTP 401 on / without credentials, got ${JSON.stringify(statusCodeOf(rootChallenge.stdout))}:\n${rootChallenge.stdout.slice(0, 1000)}`,
    );
    assert.match(
      rootChallenge.stdout,
      /WWW-Authenticate: Basic realm="Restricted"/,
      'docs/common.md › "Basic Authentication": the global auth outside the per-proxy location uses the default realm '
        + `Restricted; expected realm="Restricted" on /, got:\n${rootChallenge.stdout.slice(0, 1000)}`,
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('the per-proxy password file path is available to an owning snippet', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The snippet declares auth_basic at brace depth 0 of the location context
  // (nginx/proxy/ snippets are included in the service's location) — it takes
  // ownership and points auth_basic_user_file at the generated password file
  // (docs/common.md › "Custom snippets and ownership", situation 6). The
  // reserved generated name is <key>.auth.conf — the own snippet uses a
  // different name.
  const setup = createConsumerSetup({
    files: {
      'nginx/proxy/api.own-auth.conf': [
        'auth_basic "Snippet Area";',
        'auth_basic_user_file ${NGINX_BASIC_AUTH_DIR}/proxy.api.htpasswd;',
        '',
      ].join('\n'),
    },
    env: { ...DEAD_UPSTREAM_ENV, PROXY_API_BASIC_AUTH: 'api-user api-pass' },
  });
  const c = await startDetached({
    image,
    name: 'proxy-basic-auth-owner',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const challenge = await httpHeaders(c, 'http://127.0.0.1/api');
    assert.equal(
      statusCodeOf(challenge.stdout),
      '401',
      'docs/common.md › "Custom snippets and ownership": per-proxy auth set and a proxy snippet declares auth_basic — '
        + `the snippet takes ownership; expected HTTP 401 without credentials, got ${JSON.stringify(statusCodeOf(challenge.stdout))}:\n${challenge.stdout.slice(0, 1000)}`,
    );
    assert.match(
      challenge.stdout,
      /WWW-Authenticate: Basic realm="Snippet Area"/,
      'docs/common.md › "Custom snippets and ownership": the owning snippet decides the authentication of that '
        + `location; expected the snippet realm "Snippet Area" in the WWW-Authenticate header, got:\n${challenge.stdout.slice(0, 1000)}`,
    );

    // The password file is still written, so the owning snippet keeps the
    // env-var managed users: the env-managed credentials pass through the
    // snippet's auth_basic_user_file and reach the dead upstream (502).
    const envUser = await httpHeaders(c, 'http://127.0.0.1/api', 'api-user:api-pass');
    assert.equal(
      statusCodeOf(envUser.stdout),
      '502',
      'docs/common.md › "Custom snippets and ownership": the password file is still written when a snippet owns the '
        + `auth, so the snippet can keep the env-var managed users; expected HTTP 502 for the env-managed user, got ${JSON.stringify(statusCodeOf(envUser.stdout))}:\n${envUser.stdout.slice(0, 1000)}`,
    );

    // The documented password file path ${NGINX_BASIC_AUTH_DIR}/proxy.<key>.htpasswd
    // exists (resolved path read from the source, as the rules allow).
    const check = await exec(c, ['bash', '-c', `test -f ${PASSWORD_FILE}`]);
    assert.equal(
      check.exitCode,
      0,
      'docs/common.md › "Custom snippets and ownership": the per-proxy password file is written to '
        + `${JSON.stringify('${NGINX_BASIC_AUTH_DIR}/proxy.<key>.htpasswd')} even when a snippet owns the auth; expected the file ${PASSWORD_FILE} to exist, got exit code ${check.exitCode}${check.stderr.trim() === '' ? '' : `, stderr: ${check.stderr.trim()}`}`,
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

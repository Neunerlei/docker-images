// Builds: nginx
// Spec: docs/nginx.md › "Proxy Mode In-Depth"
// Spec: docs/nginx.md › "Proxy Service Configuration Variables"
// Spec: docs/nginx.md › "Backends inside the container"
// Spec: docs/nginx.md › "Project Base Path in Proxy Mode"
// Spec: docs/common.md › "Custom Error Pages"
// Tests: a proxy key routes its path to a backend that runs inside the container
// Tests: PROXY_<KEY>_DEST rewrites the request path
// Tests: DOCKER_PROJECT_PATH prefixes the routed locations
// Tests: a dead upstream answers 502 with the built-in error page

// Feature contracts for nginx proxy routing.
//
// Documentation promises:
// - docs/nginx.md › "Proxy Mode In-Depth": "In proxy mode, the entrypoint
//   generates a unique location block for each service key it finds."
// - docs/nginx.md › "Backends inside the container": a proxy key with a
//   PROXY_<KEY>_COMMAND is "a backend that runs inside the proxy container
//   itself, supervised by the image, while NGINX keeps running in proxy mode in
//   front of it"; PROXY_<KEY>_CONTAINER defaults to 127.0.0.1 when a command is
//   set, and "nginx talks to the backend at <PROXY_<KEY>_CONTAINER>:<port>".
// - docs/nginx.md › "Proxy Service Configuration Variables" (row
//   PROXY_<KEY>_DEST): "_PATH=/api and _DEST=/ routes /api/users to /users".
// - docs/nginx.md › "Project Base Path in Proxy Mode": with
//   DOCKER_PROJECT_PATH=/my-project, "the proxy automatically combines the
//   project path and the service path for routing".
// - docs/common.md › "Custom Error Pages": built-in error pages exist for 400,
//   401, 403, 404, 500, 502, 503, 504 (the dead upstream answers 502 with the
//   built-in page; the page title literal is taken from the built-in template,
//   as the rules allow).
//
// The backend inside the container is a second nginx instance (present in the
// image) started by the supervised command: its configuration ships as an
// absolute-path consumer file, runs with `daemon off;`, writes only to /tmp,
// and answers every request with a fixed marker and the received request path
// ($request_uri survives consumer-file rendering: the templating engine
// substitutes only ${VAR} placeholders). The container runs with --network
// none and the HTTP probe is curl inside the container against localhost
// (04-02, "Hermetic inputs" rules 4-6). The dead upstream is 127.0.0.1 with the
// closed port 9 — a loopback address with a closed port, never a hostname.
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

/**
 * The configuration file of the in-container backend nginx: one server on the
 * given port answering `<marker> path:<received request path>`. `daemon off;`
 * keeps it in the foreground for supervisor; every writable path lives in /tmp
 * so the www-data command can create it.
 */
function backendConf(pidName, port, marker) {
  return [
    'daemon off;',
    `pid /tmp/nl-${pidName}.pid;`,
    `error_log /tmp/nl-${pidName}-error.log;`,
    'events { worker_connections 64; }',
    'http {',
    '    access_log off;',
    '    default_type text/plain;',
    `    client_body_temp_path /tmp/nl-${pidName}-client;`,
    `    proxy_temp_path /tmp/nl-${pidName}-proxy;`,
    `    fastcgi_temp_path /tmp/nl-${pidName}-fastcgi;`,
    `    uwsgi_temp_path /tmp/nl-${pidName}-uwsgi;`,
    `    scgi_temp_path /tmp/nl-${pidName}-scgi;`,
    '    server {',
    `        listen ${port};`,
    `        location / { return 200 "${marker} path:$request_uri"; }`,
    '    }',
    '}',
    '',
  ].join('\n');
}

/** The supervised command for one backend nginx instance (-e silences the pre-config error-log attempt on /var/log/nginx). */
function backendCommand(pidName, confName) {
  return `nginx -e /tmp/nl-${pidName}-error.log -c /tmp/${confName}`;
}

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
    const table = programs(status.stdout);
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

/** The status code of one path, probed with curl inside the container. */
async function httpStatus(c, requestPath) {
  const result = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', `http://127.0.0.1${requestPath}`]);
  return { code: result.stdout.trim(), stderr: result.stderr };
}

/** The response body of one path, probed with curl inside the container. */
async function httpBody(c, requestPath) {
  const result = await exec(c, ['curl', '-s', `http://127.0.0.1${requestPath}`]);
  return result.stdout;
}

function programs(statusOutput) {
  return statusOutput.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

test('a proxy key routes its path to a backend that runs inside the container', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // Key APP with a command and its port; PROXY_APP_CONTAINER stays unset (it
  // defaults to 127.0.0.1 when a command is set — docs/nginx.md › "Proxy
  // Service Configuration Variables"). The default PROXY_APP_PATH is /.
  const setup = createConsumerSetup({
    files: { '/tmp/nl-backend-app.conf': backendConf('app', 8080, 'nl-backend-app') },
    env: {
      PROXY_APP_COMMAND: backendCommand('app', 'nl-backend-app.conf'),
      PROXY_APP_PORT: '8080',
    },
  });
  const c = await startDetached({
    image,
    name: 'proxy-routing-command',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    // Setup precondition, not the subject of this test: the command is
    // supervised as the program proxy-app (key APP → proxy-app). Reaching
    // readiness above already proved it — waitUntilReady requires every
    // supervisord program, proxy-app included, to report RUNNING. The
    // supervision semantics (program name, www-data, rendered file) are the
    // contract of proxy-command-backends.test.mjs; the subject here is the
    // routing to that backend.
    const code = await httpStatus(c, '/nl-routing-probe');
    assert.equal(
      code.code,
      '200',
      [
        'docs/nginx.md › "Backends inside the container": the command is a backend that runs inside the proxy container itself, while NGINX keeps running in proxy mode in front of it.',
        `expected HTTP 200 from the in-container backend for /nl-routing-probe, got "${code.code}"${code.stderr.trim() === '' ? '' : ` (curl stderr: ${code.stderr.trim()})`}`,
      ].join(' '),
    );
    const body = await httpBody(c, '/nl-routing-probe');
    assert.ok(
      body.includes('nl-backend-app path:/nl-routing-probe'),
      [
        'docs/nginx.md › "Backends inside the container": nginx proxies the request to the in-container backend.',
        'expected the backend marker "nl-backend-app path:/nl-routing-probe" in the response body, got:',
        body.trim() === '' ? '(empty body)' : body.slice(0, 2000),
      ].join(' '),
    );
    // No documentation promise announces a warning for this boot: the warning
    // set (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('PROXY_<KEY>_DEST rewrites the request path', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The documented example of the PROXY_<KEY>_DEST row: _PATH=/api and
  // _DEST=/ routes /api/users to /users.
  const setup = createConsumerSetup({
    files: { '/tmp/nl-backend-api.conf': backendConf('api', 8080, 'nl-backend-api') },
    env: {
      PROXY_API_COMMAND: backendCommand('api', 'nl-backend-api.conf'),
      PROXY_API_PORT: '8080',
      PROXY_API_PATH: '/api',
      PROXY_API_DEST: '/',
    },
  });
  const c = await startDetached({
    image,
    name: 'proxy-routing-dest',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const code = await httpStatus(c, '/api/users');
    assert.equal(
      code.code,
      '200',
      [
        'docs/nginx.md › "Proxy Service Configuration Variables" (row PROXY_<KEY>_DEST): _PATH=/api and _DEST=/ routes /api/users to the backend.',
        `expected HTTP 200 for /api/users, got "${code.code}"${code.stderr.trim() === '' ? '' : ` (curl stderr: ${code.stderr.trim()})`}`,
      ].join(' '),
    );
    const body = await httpBody(c, '/api/users');
    assert.ok(
      body.includes('nl-backend-api path:/users'),
      [
        'docs/nginx.md › "Proxy Service Configuration Variables" (row PROXY_<KEY>_DEST): "_PATH=/api and _DEST=/ routes /api/users to /users" — the backend receives the rewritten path.',
        'expected the rewritten marker "nl-backend-api path:/users" in the response body, got:',
        body.trim() === '' ? '(empty body)' : body.slice(0, 2000),
      ].join(' '),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('DOCKER_PROJECT_PATH prefixes the routed locations', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The documented example of "Project Base Path in Proxy Mode":
  // DOCKER_PROJECT_PATH=/my-project with PROXY_API_PATH=/api — the proxy
  // combines the project path and the service path for routing.
  const setup = createConsumerSetup({
    files: { '/tmp/nl-backend-api.conf': backendConf('api', 8080, 'nl-backend-api') },
    env: {
      DOCKER_PROJECT_PATH: '/my-project',
      PROXY_API_COMMAND: backendCommand('api', 'nl-backend-api.conf'),
      PROXY_API_PORT: '8080',
      PROXY_API_PATH: '/api',
    },
  });
  const c = await startDetached({
    image,
    name: 'proxy-routing-project-path',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const code = await httpStatus(c, '/my-project/api/nl-probe');
    assert.equal(
      code.code,
      '200',
      [
        'docs/nginx.md › "Project Base Path in Proxy Mode": the proxy combines the project path and the service path for routing.',
        `expected HTTP 200 for the combined path /my-project/api/nl-probe, got "${code.code}"${code.stderr.trim() === '' ? '' : ` (curl stderr: ${code.stderr.trim()})`}`,
      ].join(' '),
    );
    const body = await httpBody(c, '/my-project/api/nl-probe');
    assert.ok(
      body.includes('nl-backend-api path:/my-project/api/nl-probe'),
      [
        'docs/nginx.md › "Project Base Path in Proxy Mode": the request at the combined path reaches the routed backend (without _DEST the path is forwarded unchanged).',
        'expected the backend marker "nl-backend-api path:/my-project/api/nl-probe" in the response body, got:',
        body.trim() === '' ? '(empty body)' : body.slice(0, 2000),
      ].join(' '),
    );
    const unprefixed = await httpBody(c, '/api/nl-probe');
    assert.ok(
      !unprefixed.includes('nl-backend-api'),
      [
        'docs/nginx.md › "Project Base Path in Proxy Mode": routing happens at the combined path — the un-prefixed service path does not reach the backend.',
        'expected no backend marker "nl-backend-api" in the response body of /api/nl-probe, got:',
        unprefixed.trim() === '' ? '(empty body)' : unprefixed.slice(0, 2000),
      ].join(' '),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a dead upstream answers 502 with the built-in error page', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // A dead upstream: 127.0.0.1 on the closed port 9 — a loopback address with a
  // closed port, never a hostname (hermetic inputs rule 4).
  const setup = createConsumerSetup({
    files: {},
    env: {
      PROXY_API_CONTAINER: '127.0.0.1',
      PROXY_API_PORT: '9',
    },
  });
  const c = await startDetached({
    image,
    name: 'proxy-routing-dead-upstream',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const code = await httpStatus(c, '/nl-dead-probe');
    assert.equal(
      code.code,
      '502',
      [
        'docs/nginx.md › "Proxy Mode In-Depth" / "Proxy Service Configuration Variables": the location proxies to 127.0.0.1:9, which refuses the connection — the dead upstream answers 502.',
        `expected HTTP 502 for /nl-dead-probe, got "${code.code}"${code.stderr.trim() === '' ? '' : ` (curl stderr: ${code.stderr.trim()})`}`,
      ].join(' '),
    );
    const body = await httpBody(c, '/nl-dead-probe');
    assert.ok(
      body.includes('<title>502 Bad Gateway</title>'),
      [
        'docs/common.md › "Custom Error Pages": built-in error pages exist for 400, 401, 403, 404, 500, 502, 503, 504 — the 502 answer is the built-in error page (title literal from the built-in template).',
        'expected the built-in page marker "<title>502 Bad Gateway</title>" in the response body, got:',
        body.trim() === '' ? '(empty body)' : body.slice(0, 2000),
      ].join(' '),
    );
    // The dead upstream produces no boot warning: the warning set
    // (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

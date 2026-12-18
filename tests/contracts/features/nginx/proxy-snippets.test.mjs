// Builds: nginx
// Spec: docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)"
// Spec: docs/migration/2026-11-16-proxy-snippet-include-pattern.md
// Tests: the dot is the key boundary: a snippet is included by its own key, not by a prefix-sharing key
// Tests: the exact <key>.conf form is included for backward compatibility

// Feature contracts for the per-service proxy snippets of the nginx image.
//
// Documentation promises:
// - docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)": a snippet
//   "starting with the lowercase version of your proxy key, followed by a `.`"
//   is included "within the location block" of that service; "the dot is the
//   key boundary, so keys sharing a prefix (e.g. api and api_v2) do not include
//   each other's snippets"; "Snippets named exactly `api.conf` (without a
//   purpose part) keep working for backward compatibility".
// - docs/migration/2026-11-16-proxy-snippet-include-pattern.md: a file of a
//   prefix-sharing key (api_v2.rewrite.conf for service api) matches only the
//   LEGACY include pattern and is bridged into that key's location too, with a
//   boot-time warning per affected file. The bridge is the documented
//   transition behaviour, so its warning phrase is part of the warning set of
//   the boundary test; the overlap itself is asserted by the migration
//   contract and is not re-asserted here (each fact once).
//
// The snippets use `add_header ... always;` directives with distinct marker
// names, so their inclusion is observed on the HTTP response of each location.
// The backends are in-container nginx instances (see proxy-routing.test.mjs
// for the shape): live 200 responses keep the add_header directives of the
// location effective (a dead upstream's error page is served through the
// internal error handler, where the location's add_header does not apply).
//
// The rendered snippets directory /etc/nginx/snippets/proxy.d is a path the
// documentation does not state (found in the source, as the rules allow); the
// running configuration is read with nginx -T inside the container.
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

// The documented bridge warning (docs/migration/2026-11-16-proxy-snippet-
// include-pattern.md; stable literal phrase from the boot log).
const BRIDGE_WARNING_API_V2_FOR_API = "WARNING: Custom proxy snippet 'api_v2.rewrite.conf' for service 'api' matches only the LEGACY include pattern";
const RENDERED_SNIPPETS_DIR = '/etc/nginx/snippets/proxy.d';

/**
 * The configuration file of the in-container backend nginx: one server on the
 * given port answering a fixed marker (see proxy-routing.test.mjs).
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
    `        location / { return 200 "${marker}"; }`,
    '    }',
    '}',
    '',
  ].join('\n');
}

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

/** The response headers of one path, as one string (curl -D -). */
async function httpHeaders(c, requestPath) {
  const result = await exec(c, ['curl', '-s', '-o', '/dev/null', '-D', '-', `http://127.0.0.1${requestPath}`]);
  return result.stdout;
}

/** The full running nginx configuration, one string (nginx -T, merged output). */
async function renderedNginxConfig(c) {
  return exec(c, ['bash', '-c', 'nginx -T 2>&1']);
}

function programs(statusOutput) {
  return statusOutput.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

test('the dot is the key boundary: a snippet is included by its own key, not by a prefix-sharing key', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // Both keys configured (the documentation's example: api and api_v2). Each
  // snippet belongs to its own key by the dotted pattern.
  const setup = createConsumerSetup({
    files: {
      'nginx/proxy/api.cache.conf': 'add_header X-Nl-Test-Cache "api-cache" always;\n',
      'nginx/proxy/api_v2.rewrite.conf': 'add_header X-Nl-Test-Rewrite "v2-rewrite" always;\n',
      '/tmp/nl-backend-api.conf': backendConf('api', 8080, 'nl-backend-api'),
      '/tmp/nl-backend-api-v2.conf': backendConf('api-v2', 8081, 'nl-backend-api-v2'),
    },
    env: {
      PROXY_API_COMMAND: backendCommand('api', 'nl-backend-api.conf'),
      PROXY_API_PORT: '8080',
      PROXY_API_V2_COMMAND: backendCommand('api-v2', 'nl-backend-api-v2.conf'),
      PROXY_API_V2_PORT: '8081',
      PROXY_API_V2_PATH: '/v2',
    },
  });
  const c = await startDetached({
    image,
    name: 'proxy-snippets-boundary',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    // The api snippet is included in the api location (path /).
    const apiHeaders = await httpHeaders(c, '/api/cache-probe');
    assert.ok(
      apiHeaders.includes('X-Nl-Test-Cache: api-cache'),
      [
        'docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)": a snippet named <key>.<name>.conf is included within the location block of that service.',
        'expected the header "X-Nl-Test-Cache: api-cache" on /api/cache-probe (the api location), got:',
        apiHeaders.trim() === '' ? '(no headers)' : apiHeaders.trim(),
      ].join(' '),
    );
    // The dot is the key boundary: the api snippet is NOT included by the
    // prefix-sharing api_v2 key (its location is /v2).
    const v2CacheHeaders = await httpHeaders(c, '/v2/cache-probe');
    assert.ok(
      !v2CacheHeaders.includes('X-Nl-Test-Cache'),
      [
        'docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)": the dot is the key boundary, so keys sharing a prefix (api and api_v2) do not include each other\'s snippets.',
        'expected no header "X-Nl-Test-Cache" on /v2/cache-probe (the api_v2 location), got:',
        v2CacheHeaders.trim() === '' ? '(no headers)' : v2CacheHeaders.trim(),
      ].join(' '),
    );
    // The api_v2 snippet is included in the api_v2 location.
    const v2Headers = await httpHeaders(c, '/v2/rewrite-probe');
    assert.ok(
      v2Headers.includes('X-Nl-Test-Rewrite: v2-rewrite'),
      [
        'docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)": the api_v2.rewrite.conf snippet is included in the api_v2 location.',
        'expected the header "X-Nl-Test-Rewrite: v2-rewrite" on /v2/rewrite-probe, got:',
        v2Headers.trim() === '' ? '(no headers)' : v2Headers.trim(),
      ].join(' '),
    );

    // Both rendered snippets are part of the running configuration.
    const config = await renderedNginxConfig(c);
    assert.equal(
      config.exitCode,
      0,
      'docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)": the rendered nginx configuration loads (nginx -T); expected exit code 0, got ' + config.exitCode,
    );
    assert.ok(
      config.stdout.includes(`# configuration file ${RENDERED_SNIPPETS_DIR}/api.cache.conf:`)
        && config.stdout.includes(`# configuration file ${RENDERED_SNIPPETS_DIR}/api_v2.rewrite.conf:`),
      [
        'docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)": both per-service snippets are rendered and part of the running configuration.',
        `expected the "# configuration file" headers of api.cache.conf and api_v2.rewrite.conf in the nginx -T dump, got:\n${config.stdout.slice(0, 2000)}`,
      ].join(' '),
    );

    // One classified line: the documented bridge warning for the api_v2-owned
    // file, which matches only the LEGACY pattern of the api key. The overlap
    // itself is the migration contract's fact (each fact once) — only the
    // warning phrase is asserted here, because the bijection covers every
    // classified line of the boot.
    assertWarningSet(await bootLog(c), [BRIDGE_WARNING_API_V2_FOR_API]);
  } finally {
    await remove(c);
  }
});

test('the exact <key>.conf form is included for backward compatibility', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // One key; the file named exactly api.conf (without a purpose part) works
  // next to the dotted form.
  const setup = createConsumerSetup({
    files: {
      'nginx/proxy/api.conf': 'add_header X-Nl-Test-Root "api-root" always;\n',
      'nginx/proxy/api.cache.conf': 'add_header X-Nl-Test-Cache "api-cache" always;\n',
      '/tmp/nl-backend-api.conf': backendConf('api', 8080, 'nl-backend-api'),
    },
    env: {
      PROXY_API_COMMAND: backendCommand('api', 'nl-backend-api.conf'),
      PROXY_API_PORT: '8080',
    },
  });
  const c = await startDetached({
    image,
    name: 'proxy-snippets-exact-form',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const headers = await httpHeaders(c, '/api-root-probe');
    assert.ok(
      headers.includes('X-Nl-Test-Root: api-root'),
      [
        'docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)": snippets named exactly api.conf keep working for backward compatibility.',
        'expected the header "X-Nl-Test-Root: api-root" on /api-root-probe (the api location), got:',
        headers.trim() === '' ? '(no headers)' : headers.trim(),
      ].join(' '),
    );
    assert.ok(
      headers.includes('X-Nl-Test-Cache: api-cache'),
      [
        'docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)": the dotted form api.cache.conf is included in the same location.',
        'expected the header "X-Nl-Test-Cache: api-cache" on /api-root-probe, got:',
        headers.trim() === '' ? '(no headers)' : headers.trim(),
      ].join(' '),
    );

    const config = await renderedNginxConfig(c);
    assert.equal(
      config.exitCode,
      0,
      'docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)": the rendered nginx configuration loads (nginx -T); expected exit code 0, got ' + config.exitCode,
    );
    assert.ok(
      config.stdout.includes(`# configuration file ${RENDERED_SNIPPETS_DIR}/api.conf:`)
        && config.stdout.includes(`# configuration file ${RENDERED_SNIPPETS_DIR}/api.cache.conf:`),
      [
        'docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)": both the exact form (api.conf) and the dotted form (api.cache.conf) are part of the running configuration.',
        `expected the "# configuration file" headers of api.conf and api.cache.conf in the nginx -T dump, got:\n${config.stdout.slice(0, 2000)}`,
      ].join(' '),
    );

    // Both files match the current include pattern (the exact form is the
    // documented backward-compatible form): no warning is announced — the
    // warning set (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

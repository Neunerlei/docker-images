// Builds: nginx
// Spec: docs/common.md › "Overriding Core Templates (Advanced)"
// Tests: a core template override at its exact path replaces the default template wholesale
// Tests: filename markers do not apply to core template overrides

// Feature contract for the core template overrides.
//
// Documentation promises (docs/common.md › "Overriding Core Templates
// (Advanced)"):
// - "For maximum control, mount your own version of a default template at its
//   exact path to replace it wholesale — e.g. /container/templates/nginx/nginx.conf"
//   (the example path the docs name).
// - "All-or-nothing; filename markers do not apply."
//
// The override enters the container as a copy at its exact path
// /container/templates/nginx/nginx.conf (a declared absolute file of a
// consumer setup — files enter containers as a copy, never as a bind mount).
// The rendered output of the nginx-conf template target is /etc/nginx/nginx.conf
// (the target of the default registration — a path the docs do not state; read
// from the source, as the rules allow).
//
// Wholesale replacement is proven against the shipped default template: the
// override carries a marker comment the default does not have, and it omits a
// comment the default carries ("# Define custom log format to include reponse
// times" — the shipped template's own wording). The rendered configuration
// contains the marker and not the default-only comment: nothing of the
// default survives, nothing is merged.
//
// "Filename markers do not apply" is proven from the negative side: a file
// named like a marker-filtered override (nginx.prod.conf, a name a
// marker-aware filter would select in a production boot) is NOT picked up —
// only the exact path replaces the default, so the marker-named file is
// ignored and the shipped default stays in place.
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

const OVERRIDE_PATH = '/container/templates/nginx/nginx.conf';
const RENDERED_NGINX_CONF = '/etc/nginx/nginx.conf';
const OVERRIDE_MARKER = '# nl-test-override nginx.conf marker';
// A comment only the shipped default template carries: its absence in the
// rendered configuration proves the wholesale replacement. (The wording is
// the shipped template's own; the docs name neither it nor any template
// content, so it is read from the source as the rules allow.)
const DEFAULT_ONLY_COMMENT = '# Define custom log format to include reponse times';

// The override template: the shipped default nginx.conf template with the
// marker comment added and the default-only comment removed. It keeps the
// shipped ${VAR} placeholders — a core template override is still rendered
// with the documented ${VAR} substitution. The content is a consumer input
// declared in code; it renders into a working nginx configuration.
const OVERRIDE_LINES = [
  OVERRIDE_MARKER,
  'worker_processes auto;',
  'error_log stderr warn;',
  'pid /run/nginx.pid;',
  'user www-data www-data;',
  '',
  'events {',
  '    worker_connections 1024;',
  '}',
  '',
  'http {',
  '    include mime.types;',
  '    include mime.custom.types;',
  '    # Threat files with a unknown filetype as binary',
  '    default_type application/octet-stream;',
  '',
  '    access_log /dev/stdout;',
  '    error_log /dev/stderr notice;',
  '',
  '    keepalive_timeout ${NGINX_KEEPALIVE_TIMEOUT};',
  '',
  '    # Remove token',
  '    proxy_hide_header X-Powered-By;',
  '    fastcgi_hide_header X-Powered-By;',
  '    server_tokens off;',
  '',
  '    # Write temporary files to /tmp so they can be created as a non-privileged user',
  '    client_body_temp_path /tmp/client_temp;',
  '    proxy_temp_path /tmp/proxy_temp_path;',
  '    fastcgi_temp_path /tmp/fastcgi_temp;',
  '    uwsgi_temp_path /tmp/uwsgi_temp;',
  '    scgi_temp_path /tmp/scgi_temp;',
  '',
  '    # Detect error file extension based on Accept header',
  '    map $http_accept $error_file_ext {',
  '        ~*application/json  json;',
  '        default             html;',
  '    }',
  '',
  '    # Handle WebSocket connections',
  '    map $http_upgrade $connection_upgrade {',
  '        default upgrade;',
  "        '' close;",
  '    }',
  '',
  '    include ${NGINX_CUSTOM_SNIPPETS_GLOBAL_DIR}/*.conf;',
  '    include ${NGINX_SNIPPETS_DIR}/default.nginx.conf;',
  '}',
  '',
];

// A marker-styled variant: the name a marker-aware filter would select in a
// production boot IF markers applied to core template overrides.
const MARKER_NAMED_PATH = '/container/templates/nginx/nginx.prod.conf';
const MARKER_NAMED_MARKER = '# nl-test-marker-named-override';

test('a core template override at its exact path replaces the default template wholesale', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: { [OVERRIDE_PATH]: OVERRIDE_LINES.join('\n') },
    env: {},
  });
  const c = await startDetached({
    image,
    name: 'template-override-exact',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const rendered = await exec(c, ['cat', RENDERED_NGINX_CONF]);
    assert.match(
      rendered.stdout,
      new RegExp(`^${OVERRIDE_MARKER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'),
      'docs/common.md › "Overriding Core Templates (Advanced)": an override at the exact path '
        + `${OVERRIDE_PATH} replaces the default template; expected the override marker in ${RENDERED_NGINX_CONF}, got:\n${rendered.stdout.slice(0, 2000)}`,
    );
    assert.ok(
      !rendered.stdout.includes(DEFAULT_ONLY_COMMENT),
      'docs/common.md › "Overriding Core Templates (Advanced)": the replacement is wholesale — all-or-nothing, '
        + `nothing of the default is merged; expected no "${DEFAULT_ONLY_COMMENT}" in ${RENDERED_NGINX_CONF}, got:\n${rendered.stdout.slice(0, 2000)}`,
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('filename markers do not apply to core template overrides', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // A marker-named file where the docs' marker system would select it in a
  // production boot: core template overrides are picked by exact path only.
  const overrideLines = OVERRIDE_LINES.map((line) => (line === OVERRIDE_MARKER ? MARKER_NAMED_MARKER : line));
  const setup = createConsumerSetup({
    files: { [MARKER_NAMED_PATH]: overrideLines.join('\n') },
    env: { ENVIRONMENT: 'production' },
  });
  const c = await startDetached({
    image,
    name: 'template-override-markers',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const rendered = await exec(c, ['cat', RENDERED_NGINX_CONF]);
    assert.ok(
      !rendered.stdout.includes(MARKER_NAMED_MARKER),
      'docs/common.md › "Overriding Core Templates (Advanced)": filename markers do not apply to core template '
        + `overrides — the marker-named file ${MARKER_NAMED_PATH} is not picked up; expected no "${MARKER_NAMED_MARKER}" in ${RENDERED_NGINX_CONF}, got:\n${rendered.stdout.slice(0, 2000)}`,
    );
    assert.ok(
      rendered.stdout.includes(DEFAULT_ONLY_COMMENT),
      'docs/common.md › "Overriding Core Templates (Advanced)": only the exact path replaces a core template — '
        + `with the marker-named file alone the shipped default stays in place; expected "${DEFAULT_ONLY_COMMENT}" in ${RENDERED_NGINX_CONF}, got:\n${rendered.stdout.slice(0, 2000)}`,
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

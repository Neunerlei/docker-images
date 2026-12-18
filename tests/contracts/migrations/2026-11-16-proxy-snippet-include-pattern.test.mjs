// Builds: nginx
// Guide: docs/migration/2026-11-16-proxy-snippet-include-pattern.md
// Tests: a legacy-named proxy snippet is still included via the bridge with the documented warning
// Tests: the prefix overlap is restored: another key's snippet lands in both locations
// Tests: strict mode refuses to boot on legacy snippet names

// Migration contract for the proxy snippet include pattern (2026-11-16).
//
// Documentation promises (docs/migration/2026-11-16-proxy-snippet-include-
// pattern.md; docs/nginx.md › "Per-Service Snippets (Proxy Mode Only)"):
// - The include pattern changed from `<key>*.conf` to `<key>.<name>.conf`; a
//   file named exactly `<key>.conf` keeps working. The compatibility layer
//   keeps every snippet the old pattern matched working: rendered under the
//   bridge name `<key>.legacy.<name>.conf`, with a boot-time warning per
//   affected file ("once per affected file, on every boot").
// - The layer deliberately restores the old flaws: with both `api` and
//   `api_v2` configured, `api_v2.rewrite.conf` (which the new pattern already
//   includes for `api_v2`) is also bridged into the `api` location — it lands
//   in BOTH locations during the transition.
// - `LEGACY_20261116_FORCE_EXPLICIT_SNIPPET_NAME=true` disables the bridge and
//   turns legacy file names into a boot failure (exit 1, one error per file).
//
// Consumer setups (04-04): run form on the nginx build in proxy mode. Proxy
// mode is selected with `PROXY_API_CONTAINER` (docs/nginx.md › "Proxy Service
// Configuration Variables"); the upstream is a dead `127.0.0.1` with the
// closed port 9 — a loopback address with a closed port, never a hostname
// (hermetic inputs rule 4). The boot reaches readiness (supervisor RUNNING,
// HTTP answers with the dead-upstream error status), so the warning set and
// the rendered configuration are asserted on a fully booted container.
//
// Inclusion is asserted on the running configuration that `nginx -T` dumps:
// every loaded configuration file appears under its own
// `# configuration file <path>:` header, so the dump names the rendered
// bridge file and its include-path. The rendered snippets directory
// /etc/nginx/snippets/proxy.d is a path the documentation does not state
// (found in the source, as the rules allow); the bridge file NAME is the
// documented `<key>.legacy.<name>.conf`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { createConsumerSetup } from '../../lib/consumer-setup.mjs';
import { startDetached, runAttached, exec, remove } from '../../lib/containers.mjs';
import { pollUntil } from '../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../lib/boot-log.mjs';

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

/** The full running nginx configuration, one string (nginx -T, merged output). */
async function renderedNginxConfig(c) {
  return exec(c, ['bash', '-c', 'nginx -T 2>&1']);
}

const GUIDE_URL = 'https://github.com/Neunerlei/docker-images/blob/main/docs/migration/2026-11-16-proxy-snippet-include-pattern.md';
const RENDERED_SNIPPETS_DIR = '/etc/nginx/snippets/proxy.d';
// A dead upstream: 127.0.0.1 on a closed port (hermetic inputs rule 4).
const DEAD_UPSTREAM_ENV = { PROXY_API_CONTAINER: '127.0.0.1', PROXY_API_PORT: '9' };

test('a legacy-named proxy snippet is still included via the bridge with the documented warning', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // One legacy name (api-cors.conf), one dotted name (api.cache.conf), one
  // exact `<key>.conf` form (api.conf) — the guide's rename table.
  const setup = createConsumerSetup({
    files: {
      'nginx/proxy/api-cors.conf': 'add_header X-Nl-Test-Cors "api-cors" always;\n',
      'nginx/proxy/api.cache.conf': 'add_header X-Nl-Test-Cache "api-cache" always;\n',
      'nginx/proxy/api.conf': 'add_header X-Nl-Test-Root "api-root" always;\n',
    },
    env: DEAD_UPSTREAM_ENV,
  });
  const c = await startDetached({
    image,
    name: 'proxy-snippet-bridge',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    // Exactly one classified line: the bridge warning for the one legacy
    // file. The dotted and the exact forms include without a warning.
    assertWarningSet(await bootLog(c), [
      "WARNING: Custom proxy snippet 'api-cors.conf' for service 'api' matches only the LEGACY include pattern",
    ]);
    const log = await bootLog(c);
    assert.ok(
      log.stderr.includes(GUIDE_URL) || log.stdout.includes(GUIDE_URL),
      [
        'migration guide 2026-11-16-proxy-snippet-include-pattern.md: the bridge warning points at the migration guide URL.',
        `expected ${JSON.stringify(GUIDE_URL)} in the boot log`,
      ].join(' '),
    );

    // The snippet is still included: the bridge rendered it under the
    // documented name, and the rendered file is part of the running config.
    const config = await renderedNginxConfig(c);
    assert.equal(
      config.exitCode,
      0,
      'migration guide 2026-11-16-proxy-snippet-include-pattern.md: the rendered nginx configuration loads (nginx -T); expected exit code 0, got '
        + config.exitCode,
    );
    assert.ok(
      config.stdout.includes(`# configuration file ${RENDERED_SNIPPETS_DIR}/api.legacy.api-cors.conf:`),
      [
        'migration guide 2026-11-16-proxy-snippet-include-pattern.md: the legacy-named snippet is rendered as the bridge name api.legacy.api-cors.conf and included in the api location.',
        `expected the "# configuration file ${RENDERED_SNIPPETS_DIR}/api.legacy.api-cors.conf:" header in the nginx -T dump, got:\n${config.stdout.slice(0, 2000)}`,
      ].join(' '),
    );
    assert.ok(
      config.stdout.includes('add_header X-Nl-Test-Cors "api-cors" always;'),
      [
        'migration guide 2026-11-16-proxy-snippet-include-pattern.md: the bridged snippet lands in the location "exactly like before" — its directives are part of the running configuration.',
        'expected the snippet directive add_header X-Nl-Test-Cors "api-cors" always; in the nginx -T dump, got:\n'
          + config.stdout.slice(0, 2000),
      ].join(' '),
    );
    // The dotted and the exact form are included as well (docs/nginx.md ›
    // "Per-Service Snippets": the dotted form is the convention, the exact
    // form keeps working for backward compatibility).
    assert.ok(
      config.stdout.includes(`# configuration file ${RENDERED_SNIPPETS_DIR}/api.cache.conf:`)
        && config.stdout.includes(`# configuration file ${RENDERED_SNIPPETS_DIR}/api.conf:`),
      [
        'migration guide 2026-11-16-proxy-snippet-include-pattern.md: files named <key>.<name>.conf (api.cache.conf) or exactly <key>.conf (api.conf) are included as before.',
        `expected the "# configuration file" headers of api.cache.conf and api.conf in the nginx -T dump, got:\n${config.stdout.slice(0, 2000)}`,
      ].join(' '),
    );
  } finally {
    await remove(c);
  }
});

test('the prefix overlap is restored: another key\'s snippet lands in both locations', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // Both keys configured; the file belongs to api_v2 by the new pattern and
  // matches the old api*.conf glob by the old one — the transition restores
  // the overlap deliberately ("including its flaws").
  const setup = createConsumerSetup({
    files: {
      'nginx/proxy/api_v2.rewrite.conf': 'add_header X-Nl-Test-Overlap "rewrite" always;\n',
    },
    env: {
      ...DEAD_UPSTREAM_ENV,
      PROXY_API_V2_CONTAINER: '127.0.0.1',
      PROXY_API_V2_PORT: '9',
      PROXY_API_V2_PATH: '/v2',
    },
  });
  const c = await startDetached({
    image,
    name: 'proxy-snippet-overlap',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    // Exactly one classified line: the bridge warning naming the api service.
    // For api_v2 the file matches the current pattern, so it includes without
    // a warning.
    assertWarningSet(await bootLog(c), [
      "WARNING: Custom proxy snippet 'api_v2.rewrite.conf' for service 'api' matches only the LEGACY include pattern",
    ]);
    const log = await bootLog(c);
    assert.ok(
      log.stderr.includes(GUIDE_URL) || log.stdout.includes(GUIDE_URL),
      [
        'migration guide 2026-11-16-proxy-snippet-include-pattern.md: the bridge warning points at the migration guide URL.',
        `expected ${JSON.stringify(GUIDE_URL)} in the boot log`,
      ].join(' '),
    );

    const config = await renderedNginxConfig(c);
    assert.equal(
      config.exitCode,
      0,
      'migration guide 2026-11-16-proxy-snippet-include-pattern.md: the rendered nginx configuration loads (nginx -T); expected exit code 0, got '
        + config.exitCode,
    );
    assert.ok(
      config.stdout.includes(`# configuration file ${RENDERED_SNIPPETS_DIR}/api.legacy.api_v2.rewrite.conf:`)
        && config.stdout.includes(`# configuration file ${RENDERED_SNIPPETS_DIR}/api_v2.rewrite.conf:`),
      [
        'migration guide 2026-11-16-proxy-snippet-include-pattern.md: the overlap is restored during the transition — the file is bridged into the api location (api.legacy.api_v2.rewrite.conf) and included by the api_v2 location (api_v2.rewrite.conf).',
        `expected both "# configuration file" headers in the nginx -T dump, got:\n${config.stdout.slice(0, 2000)}`,
      ].join(' '),
    );
    const occurrences = config.stdout.split('add_header X-Nl-Test-Overlap "rewrite" always;').length - 1;
    assert.equal(
      occurrences,
      2,
      'migration guide 2026-11-16-proxy-snippet-include-pattern.md: the snippet lands in BOTH locations — its directive appears once per location in the running configuration; expected 2 occurrences, got '
        + occurrences,
    );
  } finally {
    await remove(c);
  }
});

test('strict mode refuses to boot on legacy snippet names', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: {
      'nginx/proxy/api-cors.conf': 'add_header X-Nl-Test-Cors "api-cors" always;\n',
    },
    env: { ...DEAD_UPSTREAM_ENV, LEGACY_20261116_FORCE_EXPLICIT_SNIPPET_NAME: 'true' },
  });
  const run = await runAttached({
    image,
    name: 'proxy-snippet-strict',
    cmd: ['true'],
    custom: setup,
    env: setup.env,
  });
  assert.equal(
    run.exitCode,
    1,
    'migration guide 2026-11-16-proxy-snippet-include-pattern.md "Opting Into the New Behavior Early": strict mode aborts the boot on legacy file names; expected exit code 1, got '
      + run.exitCode,
  );
  // The error line carries the Error marker, so the bijection asserts it:
  // exactly one classified line, the promised strict-mode error.
  assertWarningSet(
    { stdout: run.stdout, stderr: run.stderr },
    ["Error: Custom proxy snippet 'api-cors.conf' for service 'api' matches the LEGACY include pattern"],
  );
  assert.ok(
    run.stderr.includes(GUIDE_URL) || run.stdout.includes(GUIDE_URL),
    [
      'migration guide 2026-11-16-proxy-snippet-include-pattern.md: the strict-mode abort points at the migration guide URL.',
      `expected ${JSON.stringify(GUIDE_URL)} in the run output`,
    ].join(' '),
  );
});

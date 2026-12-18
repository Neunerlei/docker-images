// Builds: nginx
// Spec: docs/common.md › "Filename Markers"
// Tests: prod, env-*, and mode-* markers select custom files by AND groups in a production boot
// Tests: the https marker selects files when the service protocol is https

// Feature contract for the file name markers.
//
// Documentation promises (docs/common.md › "Filename Markers"):
// - "Loading conditions live in filenames … Applies to custom snippets, env
//   files and entrypoint hooks — not to core template overrides."
// - "`.` splits the filename into AND-groups; every group containing a known
//   marker must be satisfied. `-or-` builds OR clauses inside one group.
//   Non-marker groups (like `conf`, `ini`, `sh`) are ignored."
// - The marker table: `prod` / `dev` (ENVIRONMENT is production /
//   development), `env-*` (ENVIRONMENT matches; env-prod/env-dev alias
//   production/development, custom values like env-staging work), `mode-*`
//   (CONTAINER_MODE matches), `https` (DOCKER_SERVICE_PROTOCOL=https).
//
// The selection is asserted on the rendered custom snippets directory
// /etc/nginx/snippets/custom.d/ (the documented target of the "NGINX
// Snippets" section): a selected file is rendered there under its own name, a
// file whose markers do not satisfy is not. The boot runs with
// ENVIRONMENT=production and DOCKER_SERVICE_PROTOCOL=http (the defaults); the
// second boot adds DOCKER_PROJECT_PROTOCOL=https, which DOCKER_SERVICE_PROTOCOL
// defaults to. Filenames avoid marker substrings outside their marker groups,
// because every AND-group containing a known marker must be satisfied.
//
// The https boot generates self-signed certificates (no certs shipped) — the
// documented warning of docs/common.md › "SSL Certificates" is part of that
// boot's warning set. The mode markers use the documented nginx mode names
// (docs/common.md › "Container Modes": `proxy` / `static` for the nginx
// image); this boot is static.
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

const RENDERED_DIR = '/etc/nginx/snippets/custom.d';
const WARNING_SELF_SIGNED = 'WARNING: No custom SSL certificates found in /container/custom/certs. Generating self-signed certificates.';

// Every file's marker groups, and the expected selection in a production
// static-mode boot with plain HTTP (the second boot flips https on).
const MARKER_FILES = [
  // Unconditional: no marker group at all.
  { name: '01-plain.conf', selectedPlain: true, selectedHttps: true },
  // prod: ENVIRONMENT is production.
  { name: '02-main.prod.conf', selectedPlain: true, selectedHttps: true },
  // dev: ENVIRONMENT is development — not satisfied in production.
  { name: '03-alt.dev.conf', selectedPlain: false, selectedHttps: false },
  // env-* with a custom value: ENVIRONMENT is production, not staging.
  { name: '04-stage.env-staging.conf', selectedPlain: false, selectedHttps: false },
  // env-* alias: env-prod matches production.
  { name: '05-main.env-prod.conf', selectedPlain: true, selectedHttps: true },
  // mode-* with the nginx static mode.
  { name: '06-static.mode-static.conf', selectedPlain: true, selectedHttps: true },
  // mode-* with the web mode of the runtime images — not this build's mode.
  { name: '07-web.mode-web.conf', selectedPlain: false, selectedHttps: false },
  // AND groups: production AND https — the https group fails on plain HTTP.
  { name: '08-both.prod.https.conf', selectedPlain: false, selectedHttps: true },
  // OR clauses inside one group: production OR staging — production matches.
  { name: '09-any.prod-or-env-staging.conf', selectedPlain: true, selectedHttps: true },
  // OR clauses, none satisfied: dev OR staging in a production boot.
  { name: '10-none.dev-or-env-staging.conf', selectedPlain: false, selectedHttps: false },
  // https marker alone.
  { name: '11-tls.https.conf', selectedPlain: false, selectedHttps: true },
];

function snippetContent(name) {
  return `add_header X-Nl-Marker "${name}" always;\n`;
}

function markerSetup(withHttpsFile) {
  const files = {};
  for (const file of MARKER_FILES) {
    if (file.name === '11-tls.https.conf' && !withHttpsFile) continue;
    files[`nginx/${file.name}`] = snippetContent(file.name);
  }
  return createConsumerSetup({ files, env: {} });
}

async function assertSelection(c, expectedNames) {
  const listing = await exec(c, ['bash', '-c', `ls -1 ${RENDERED_DIR}`]);
  const rendered = listing.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  assert.deepEqual(
    rendered.sort(),
    expectedNames.slice().sort(),
    [
      'docs/common.md › "Filename Markers": markers select files — a file whose AND-groups are all satisfied is '
        + `rendered into ${RENDERED_DIR}, a file whose markers do not satisfy is not.`,
      `expected exactly ${JSON.stringify(expectedNames.sort())}, got ${JSON.stringify(rendered)}`,
    ].join(' '),
  );
}

test('prod, env-*, and mode-* markers select custom files by AND groups in a production boot', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = markerSetup(false);
  const c = await startDetached({
    image,
    name: 'filename-markers-prod',
    custom: setup,
    env: { ...setup.env, ENVIRONMENT: 'production' },
  });
  try {
    await waitUntilReady(c);
    await assertSelection(
      c,
      MARKER_FILES.filter((file) => file.name !== '11-tls.https.conf' && file.selectedPlain).map((file) => file.name),
    );
    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('the https marker selects files when the service protocol is https', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = markerSetup(true);
  const c = await startDetached({
    image,
    name: 'filename-markers-https',
    custom: setup,
    // DOCKER_SERVICE_PROTOCOL defaults to the project protocol, so
    // DOCKER_PROJECT_PROTOCOL=https turns the https marker on.
    env: { ...setup.env, ENVIRONMENT: 'production', DOCKER_PROJECT_PROTOCOL: 'https' },
  });
  try {
    await waitUntilReady(c);
    await assertSelection(
      c,
      MARKER_FILES.filter((file) => file.selectedHttps).map((file) => file.name),
    );
    // Without shipped certificates the https boot generates self-signed ones
    // with the documented warning (docs/common.md › "SSL Certificates") —
    // exactly one classified line.
    assertWarningSet(await bootLog(c), [WARNING_SELF_SIGNED]);
  } finally {
    await remove(c);
  }
});

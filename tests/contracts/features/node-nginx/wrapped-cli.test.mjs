// Builds: node-nginx
// Spec: docs/node-nginx.md › "npm and pnpm"
// Spec: docs/common.md › "The Shell Environment and the Bash Wrapper"
// Tests: node is env-wrapped and container values take precedence over inline overrides
// Tests: _node is the original binary and keeps an inline override
// Tests: npm and pnpm always run as www-data and the originals keep the invoking user

// Feature contract for the node-nginx wrapped CLIs (area 3.10, task 3.10.2).
//
// Documentation promises:
// - docs/node-nginx.md › "npm and pnpm": "node itself is env-wrapped: the
//   node command sources the container variables first ... Execute `_node`
//   for the original binary. The container values take precedence over inline
//   overrides like NODE_ENV=test node …"; "BOTH npm and pnpm are configured
//   to ALWAYS run as www-data ... simply call _npm or _pnpm instead of npm or
//   pnpm, which are the original binaries without the user switch."
// - docs/common.md › "The Shell Environment and the Bash Wrapper": runtime
//   CLIs are env-wrapped the same way; "Container values take precedence over
//   inline overrides"; variables that don't exist in the container
//   environment are not affected.
//
// The variables are observed through the CLIs themselves (node -e /
// process.env). The www-data promise is observed with `id -u` run through
// `npm run` / `pnpm run` in a package.json the contract ships as a consumer
// setup: the script inherits the uid of the package manager running it.
// docker exec is always called with -i by the helper.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

// The package.json both package managers run their whoami script from. The
// name carries no digits and the version line ("1.0.0") is not a digits-only
// line, so a printed user id is the only line the ^\d+$ pattern can match.
const PACKAGE_JSON = JSON.stringify({ name: 'nl-wrapped-cli-probe', version: '1.0.0', private: true, scripts: { whoami: 'id -u' } }, null, 2) + '\n';
const PROJECT_DIR = '/tmp/nl-npm-project';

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

/** The line-exact user id a run-script printed, or null when none. */
function uidLine(stdout) {
  const match = /^(\d+)$/m.exec(stdout);
  return match ? match[1] : null;
}

test('node is env-wrapped and container values take precedence over inline overrides', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'wrapped-node' });
  try {
    await waitUntilReady(c);

    const derived = await exec(c, ['node', '-e', 'process.stdout.write(String(process.env.DOCKER_SERVICE_ABS_PATH))']);
    assert.equal(
      derived.stdout.trim(),
      '/',
      [
        'docs/node-nginx.md › "npm and pnpm": node is env-wrapped — the node command sources the container variables first, so docker exec node sees the entrypoint-derived DOCKER_SERVICE_ABS_PATH.',
        `expected "/", got: ${JSON.stringify(derived.stdout.trim())} (exit code ${derived.exitCode})`,
      ].join(' '),
    );

    const overridden = await exec(
      c,
      ['node', '-e', 'process.stdout.write(String(process.env.MAX_UPLOAD_SIZE))'],
      { env: { MAX_UPLOAD_SIZE: '777M' } },
    );
    assert.equal(
      overridden.stdout.trim(),
      '100M',
      [
        'docs/common.md › "The Shell Environment and the Bash Wrapper": container values take precedence over inline overrides — the wrapped node resets them to the container\'s values.',
        `expected the container value "100M" despite the inline override 777M, got: ${JSON.stringify(overridden.stdout.trim())}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('_node is the original binary and keeps an inline override', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'wrapped-underscore-node' });
  try {
    await waitUntilReady(c);
    const original = await exec(
      c,
      ['_node', '-e', 'process.stdout.write(String(process.env.MAX_UPLOAD_SIZE))'],
      { env: { MAX_UPLOAD_SIZE: '777M' } },
    );
    assert.equal(
      original.stdout.trim(),
      '777M',
      [
        'docs/node-nginx.md › "npm and pnpm": _node is the original binary — it does not source the container variables, so the inline override survives.',
        `expected the inline override "777M" via _node, got: ${JSON.stringify(original.stdout.trim())}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('npm and pnpm always run as www-data and the originals keep the invoking user', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: { [`${PROJECT_DIR}/package.json`]: PACKAGE_JSON },
    env: {},
  });
  const c = await startDetached({ image, name: 'wrapped-npm-pnpm', custom: setup });
  try {
    await waitUntilReady(c);

    const npm = await exec(c, ['npm', 'run', '--silent', 'whoami'], { workdir: PROJECT_DIR });
    assert.equal(
      uidLine(npm.stdout),
      '33',
      [
        'docs/node-nginx.md › "npm and pnpm": npm is configured to ALWAYS run as www-data, no matter which user invokes it.',
        `expected the npm-run script to print the www-data uid "33", got: ${JSON.stringify(npm.stdout.trim())} (exit code ${npm.exitCode})`,
      ].join(' '),
    );

    const pnpm = await exec(c, ['pnpm', 'run', '--silent', 'whoami'], { workdir: PROJECT_DIR });
    assert.equal(
      uidLine(pnpm.stdout),
      '33',
      [
        'docs/node-nginx.md › "npm and pnpm": pnpm is configured to ALWAYS run as www-data, no matter which user invokes it.',
        `expected the pnpm-run script to print the www-data uid "33", got: ${JSON.stringify(pnpm.stdout.trim())} (exit code ${pnpm.exitCode})`,
      ].join(' '),
    );

    const originalNpm = await exec(c, ['_npm', 'run', '--silent', 'whoami'], { workdir: PROJECT_DIR });
    assert.equal(
      uidLine(originalNpm.stdout),
      '0',
      [
        'docs/node-nginx.md › "npm and pnpm": _npm is the original binary without the user switch — it runs as the invoking user (root in a docker exec session).',
        `expected the _npm-run script to print the invoking uid "0", got: ${JSON.stringify(originalNpm.stdout.trim())} (exit code ${originalNpm.exitCode})`,
      ].join(' '),
    );

    const originalPnpm = await exec(c, ['_pnpm', 'run', '--silent', 'whoami'], { workdir: PROJECT_DIR });
    assert.equal(
      uidLine(originalPnpm.stdout),
      '0',
      [
        'docs/node-nginx.md › "npm and pnpm": _pnpm is the original binary without the user switch, like _npm — the documentation promises it for BOTH package managers — so it runs as the invoking user (root in a docker exec session).',
        `expected the _pnpm-run script to print the invoking uid "0", got: ${JSON.stringify(originalPnpm.stdout.trim())} (exit code ${originalPnpm.exitCode})`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

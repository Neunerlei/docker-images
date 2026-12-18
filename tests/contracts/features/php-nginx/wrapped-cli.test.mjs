// Builds: php-nginx
// Spec: docs/php-nginx.md › "Composer"
// Spec: docs/common.md › "The Shell Environment and the Bash Wrapper"
// Tests: php is env-wrapped, runs as the invoking user, and container values take precedence over inline overrides
// Tests: _php is the original binary and keeps an inline override
// Tests: composer always runs as www-data and _composer is the original binary

// Feature contract for the php-nginx wrapped CLIs (area 3.10, task 3.10.4).
//
// Documentation promises:
// - docs/php-nginx.md › "Composer": "Composer is configured to ALWAYS run as
//   www-data user ... If you want to use composer as a different user,
//   execute _composer instead, which is the original composer binary without
//   the user switch."; "php is env-wrapped (it still runs as the invoking
//   user). The php command sources the container variables first ... execute
//   _php for the original binary. The container values take precedence over
//   inline overrides like APP_ENV=testing php …"
// - docs/common.md › "The Shell Environment and the Bash Wrapper": runtime
//   CLIs are env-wrapped the same way; "Container values take precedence over
//   inline overrides."
//
// The variables are observed through the CLIs themselves (php -r). The
// www-data promise of composer is observed with `id -u` run through
// `composer run-script` in a composer.json the contract ships as a consumer
// setup: the script inherits the uid of the composer process running it.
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

// The composer.json the run-script reads. The explicit version keeps
// composer from printing its "could not detect the root package version"
// notice, so the printed user id is the only digit line in the output.
const COMPOSER_JSON = JSON.stringify({ name: 'nl/wrapped-cli-probe', version: '1.0.0', description: 'probe', require: {}, scripts: { whoami: 'id -u' } }, null, 2) + '\n';
const PROJECT_DIR = '/tmp/nl-composer-project';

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

test('php is env-wrapped, runs as the invoking user, and container values take precedence over inline overrides', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'wrapped-php' });
  try {
    await waitUntilReady(c);

    const invokingUser = await exec(c, ['php', '-r', 'echo getmyuid();']);
    assert.equal(
      invokingUser.stdout.trim(),
      '0',
      [
        'docs/php-nginx.md › "Composer": php is env-wrapped but still runs as the invoking user (root in a docker exec session).',
        `expected the php process uid "0", got: ${JSON.stringify(invokingUser.stdout.trim())}`,
      ].join(' '),
    );

    const derived = await exec(c, ['php', '-r', 'echo getenv("DOCKER_SERVICE_ABS_PATH");']);
    assert.equal(
      derived.stdout.trim(),
      '/',
      [
        'docs/php-nginx.md › "Composer": the php command sources the container variables first, so docker exec php sees the entrypoint-derived DOCKER_SERVICE_ABS_PATH.',
        `expected "/", got: ${JSON.stringify(derived.stdout.trim())}`,
      ].join(' '),
    );

    const overridden = await exec(
      c,
      ['php', '-r', 'echo getenv("MAX_UPLOAD_SIZE");'],
      { env: { MAX_UPLOAD_SIZE: '777M' } },
    );
    assert.equal(
      overridden.stdout.trim(),
      '100M',
      [
        'docs/php-nginx.md › "Composer": the container values take precedence over inline overrides like APP_ENV=testing php … — the wrapped php resets them to the container\'s values.',
        `expected the container value "100M" despite the inline override 777M, got: ${JSON.stringify(overridden.stdout.trim())}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('_php is the original binary and keeps an inline override', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'wrapped-underscore-php' });
  try {
    await waitUntilReady(c);
    const original = await exec(
      c,
      ['_php', '-r', 'echo getenv("MAX_UPLOAD_SIZE");'],
      { env: { MAX_UPLOAD_SIZE: '777M' } },
    );
    assert.equal(
      original.stdout.trim(),
      '777M',
      [
        'docs/php-nginx.md › "Composer": _php is the original binary — it does not source the container variables, so the inline override survives.',
        `expected the inline override "777M" via _php, got: ${JSON.stringify(original.stdout.trim())}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('composer always runs as www-data and _composer is the original binary', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: { [`${PROJECT_DIR}/composer.json`]: COMPOSER_JSON },
    env: {},
  });
  const c = await startDetached({ image, name: 'wrapped-composer', custom: setup });
  try {
    await waitUntilReady(c);

    const composer = await exec(c, ['composer', 'run-script', 'whoami'], { workdir: PROJECT_DIR });
    assert.equal(
      uidLine(composer.stdout),
      '33',
      [
        'docs/php-nginx.md › "Composer": composer is configured to ALWAYS run as www-data user, no matter which user invokes it.',
        `expected the composer run-script to print the www-data uid "33", got: ${JSON.stringify(composer.stdout.trim())} (exit code ${composer.exitCode})`,
      ].join(' '),
    );

    const originalComposer = await exec(c, ['_composer', 'run-script', 'whoami'], { workdir: PROJECT_DIR });
    assert.equal(
      uidLine(originalComposer.stdout),
      '0',
      [
        'docs/php-nginx.md › "Composer": _composer is the original composer binary without the user switch — it runs as the invoking user (root in a docker exec session).',
        `expected the _composer run-script to print the invoking uid "0", got: ${JSON.stringify(originalComposer.stdout.trim())} (exit code ${originalComposer.exitCode})`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

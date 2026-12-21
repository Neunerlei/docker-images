// Builds: php-nginx
// Spec: docs/common.md › "The Smart Entrypoint"
// Spec: docs/common.md › "Supervisor and Fatal Failures"
// Spec: docs/common.md › "The www-data Home Directory"
// Spec: docs/php-nginx.md › "Quick Start"
// Spec: docs/php-nginx.md › "Default Script (index.php)"
// Tests: a default boot reaches supervisor readiness and answers HTTP
// Tests: the www-data home directory exists on a default boot
// Tests: the warning set of a default boot is empty

// The baseline contract of the php-nginx build. It proves the five boot
// promises of ideas/test-refactor/plan/04-03-contracts.md on a default boot
// (no consumer environment): the image boots, every supervisord program
// reports RUNNING, HTTP answers with the documented default response, the
// www-data home exists, and the warning set is empty.
//
// Documentation promises:
// - docs/common.md › "The Smart Entrypoint": the entrypoint reads the
//   environment on every boot, renders every config file from templates, and
//   starts the services under Supervisor.
// - docs/common.md › "Supervisor and Fatal Failures": all services run under
//   Supervisor (so a default boot reports at least one program, every one of
//   them RUNNING).
// - docs/php-nginx.md › "Quick Start": the image serves the application with
//   PHP-FPM behind NGINX, answering HTTP.
// - docs/php-nginx.md › "Default Script (index.php)": without a mounted
//   project, the image serves its own default `index.php`, which displays a
//   welcome message. The documented default response is HTTP 200 with that
//   welcome page; the title `PHP - NGINX` is the stable marker of the shipped
//   page (a name the documentation does not state).
// - docs/common.md › "The www-data Home Directory": every process running as
//   www-data gets the writable home /container/work/www-data-home.
// - The warning set of a default boot is empty: no documentation promise
//   announces a warning for a boot without consumer configuration
//   (04-03-contracts.md, "The warning set").
//
// Build-targeting tests use the shared skip pattern of targetOrSkip(), so a run
// that selected other builds only skips this contract instead of failing it:
//
//   const image = targetOrSkip(t, 'php-nginx');
//   if (image === null) return;
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../lib/containers.mjs';
import { waitUntilReady } from '../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../lib/boot-log.mjs';

/** HTTP probes run inside the container with docker exec, against localhost. */
function httpProbe(c) {
  return exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
}

function httpBody(c) {
  return exec(c, ['curl', '-s', 'http://127.0.0.1/']);
}

function programs(statusOutput) {
  return statusOutput.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

test('a default boot reaches supervisor readiness and answers HTTP', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'baseline-php-nginx' });
  try {
    await waitUntilReady(c);

    const status = await exec(c, ['supervisorctl', 'status']);
    const lines = programs(status.stdout);
    assert.ok(
      lines.length > 0,
      `docs/common.md › "Supervisor and Fatal Failures": all services run under Supervisor; expected at least one supervisord program on a default boot, got:\n${status.stdout}`,
    );
    for (const line of lines) {
      assert.match(
        line,
        /\bRUNNING\b/,
        `docs/common.md › "Supervisor and Fatal Failures": every supervisord program reports RUNNING on a default boot; expected RUNNING in ${JSON.stringify(line)}, got:\n${status.stdout}`,
      );
    }

    const http = await httpProbe(c);
    assert.equal(
      http.stdout.trim(),
      '200',
      [
        'docs/php-nginx.md › "Quick Start" / "Default Script (index.php)": on a default boot PHP-FPM serves the shipped default index.php through NGINX and answers HTTP with the welcome page (HTTP 200).',
        `expected "200", got "${http.stdout.trim()}" (curl exit code ${http.exitCode}${http.stderr.trim() === '' ? '' : `, stderr: ${http.stderr.trim()}`})`,
      ].join(' '),
    );
    const body = await httpBody(c);
    assert.ok(
      body.stdout.includes('<title>PHP - NGINX</title>'),
      [
        'docs/php-nginx.md › "Default Script (index.php)": the default response is the welcome page of the shipped index.php (displays a welcome message).',
        `expected the welcome page marker "<title>PHP - NGINX</title>" in the response body, got:\n${body.stdout.slice(0, 2000)}`,
      ].join(' '),
    );
  } finally {
    await remove(c);
  }
});

test('the www-data home directory exists on a default boot', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'baseline-php-nginx' });
  try {
    await waitUntilReady(c);
    const check = await exec(c, ['bash', '-c', 'test -d /container/work/www-data-home']);
    assert.equal(
      check.exitCode,
      0,
      `docs/common.md › "The www-data Home Directory": the writable www-data home /container/work/www-data-home exists; expected exit code 0, got ${check.exitCode}${check.stderr.trim() === '' ? '' : `, stderr: ${check.stderr.trim()}`}`,
    );
  } finally {
    await remove(c);
  }
});

test('the warning set of a default boot is empty', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'baseline-php-nginx' });
  try {
    await waitUntilReady(c);
    // No documentation promise announces a warning on a default boot, so the
    // warning set (04-03-contracts.md) is empty: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

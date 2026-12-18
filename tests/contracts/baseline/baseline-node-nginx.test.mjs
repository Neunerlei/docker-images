// Builds: node-nginx
// Spec: docs/common.md › "The Smart Entrypoint"
// Spec: docs/common.md › "Supervisor and Fatal Failures"
// Spec: docs/common.md › "The www-data Home Directory"
// Spec: docs/node-nginx.md › "Quick Start"
// Spec: docs/node-nginx.md › "Default Script (`server.js`)"
// Tests: a default boot reaches supervisor readiness and answers HTTP
// Tests: the www-data home directory exists on a default boot
// Tests: the warning set of a default boot is empty

// The baseline contract of the node-nginx build. It proves the five boot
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
// - docs/node-nginx.md › "Quick Start": the image runs the application in web
//   mode, with NGINX in front of it answering HTTP.
// - docs/node-nginx.md › "Default Script (`server.js`)": without a mounted
//   project, the image serves its own default `server.js` — a basic web server
//   that displays a welcome message. The documented default response is HTTP
//   200 with that welcome page; the title `Node.js - NGINX` is the stable
//   marker of the shipped page (a name the documentation does not state).
// - docs/common.md › "The www-data Home Directory": every process running as
//   www-data gets the writable home /container/work/www-data-home.
// - The warning set of a default boot is empty: no documentation promise
//   announces a warning for a boot without consumer configuration
//   (04-03-contracts.md, "The warning set"). The informational
//   `[ENTRYPOINT] INFO: NODE_WEB_COMMAND is not set…` line carries no warning
//   marker, so it is not a classified line.
//
// Build-targeting tests use the shared skip pattern of targetOrSkip(), so a run
// that selected other builds only skips this contract instead of failing it:
//
//   const image = targetOrSkip(t, 'node-nginx');
//   if (image === null) return;
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../lib/containers.mjs';
import { pollUntil } from '../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../lib/boot-log.mjs';

// Boot readiness values are per contract and generous (04-02, "Waiting"):
// the deadline is a timeout, not an expectation; no test asserts durations.
const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

/** Readiness: every supervisord program RUNNING and the HTTP probe answering. */
async function waitUntilReady(c) {
  await pollUntil(async () => {
    const status = await exec(c, ['supervisorctl', 'status']);
    if (status.exitCode !== 0) {
      // Fail at once with a named reason when the container died during boot:
      // retryable === false makes pollUntil rethrow instead of retrying until
      // the deadline.
      if (/is not running/i.test(status.stderr)) {
        throw Object.assign(new Error(`the container ${c.name} stopped during boot: ${status.stderr.trim()}`), { retryable: false });
      }
      return false;
    }
    if (!everyProgramRunning(status.stdout)) return false;
    const http = await httpProbe(c);
    return http.exitCode === 0 && /^\d{3}$/.test(http.stdout.trim());
  }, { deadlineMs: BOOT_DEADLINE_MS, intervalMs: BOOT_INTERVAL_MS });
}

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

function everyProgramRunning(statusOutput) {
  const lines = programs(statusOutput);
  return lines.length > 0 && lines.every((line) => /\bRUNNING\b/.test(line));
}

test('a default boot reaches supervisor readiness and answers HTTP', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'baseline-node-nginx' });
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
        'docs/node-nginx.md › "Quick Start" / "Default Script (`server.js`)": on a default boot the image serves its documented default script through NGINX and answers HTTP with the welcome page (HTTP 200).',
        `expected "200", got "${http.stdout.trim()}" (curl exit code ${http.exitCode}${http.stderr.trim() === '' ? '' : `, stderr: ${http.stderr.trim()}`})`,
      ].join(' '),
    );
    const body = await httpBody(c);
    assert.ok(
      body.stdout.includes('<title>Node.js - NGINX</title>'),
      [
        'docs/node-nginx.md › "Default Script (`server.js`)": the default response is the welcome page of the shipped server.js (displays a welcome message).',
        `expected the welcome page marker "<title>Node.js - NGINX</title>" in the response body, got:\n${body.stdout.slice(0, 2000)}`,
      ].join(' '),
    );
  } finally {
    await remove(c);
  }
});

test('the www-data home directory exists on a default boot', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'baseline-node-nginx' });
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
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'baseline-node-nginx' });
  try {
    await waitUntilReady(c);
    // No documentation promise announces a warning on a default boot, so the
    // warning set (04-03-contracts.md) is empty: []. The informational
    // [ENTRYPOINT] INFO: NODE_WEB_COMMAND lines carry no warning marker and
    // are not classified.
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

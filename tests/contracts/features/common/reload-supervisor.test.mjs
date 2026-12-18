// Builds: nginx
// Spec: docs/common.md › "Utility Commands"
// Spec: docs/common.md › "Running on a Read-Only Filesystem"
// Spec: docs/common.md › "NGINX Snippets"
// Tests: reload-supervisor applies a changed configuration without a container restart

// Feature contract for the reload-supervisor utility command.
//
// Documentation promises:
// - docs/common.md › "Utility Commands": "reload-supervisor — apply changed
//   configs without a container restart: docker exec my-container
//   reload-supervisor (runs supervisorctl restart all)."
// - The command is a utility in /container/bin, callable as a shell command.
//
// The consumer flow the contract imitates (the use the utility names itself —
// "useful after changing a service config"): the container boots with a
// server-level snippet (docs/common.md › "NGINX Snippets": nginx/ files are
// "copied to /etc/nginx/snippets/custom.d/"), the rendered snippet file is
// changed inside the running container, reload-supervisor is executed, and the
// changed header appears — without the container restarting.
//
// The "without a container restart" half is proved with the documented work
// reset (docs/common.md › "Running on a Read-Only Filesystem"): the work data
// resets to the staging state on every restart, so a marker file placed in the
// work data before the reload survives only when the container did not restart.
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
const RELOAD_DEADLINE_MS = 60000;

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

/** The pid supervisor reports for one program, as a string. */
async function supervisorPid(c, program) {
  const result = await exec(c, ['supervisorctl', 'pid', program]);
  return result.stdout.trim();
}

/** The response headers of one path, as one string (curl -D -). */
async function httpHeaders(c, path) {
  const result = await exec(c, ['curl', '-s', '-o', '/dev/null', '-D', '-', `http://127.0.0.1${path}`]);
  return result.stdout;
}

function programs(statusOutput) {
  return statusOutput.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

test('reload-supervisor applies a changed configuration without a container restart', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // A server-level snippet (docs/common.md › "NGINX Snippets": nginx/ files
  // land in /etc/nginx/snippets/custom.d/) whose header marks the original
  // configuration.
  const setup = createConsumerSetup({
    files: { 'nginx/01-nl-reload.conf': 'add_header X-Nl-Reload-Origin "origin" always;\n' },
    env: {},
  });
  const c = await startDetached({
    image,
    name: 'reload-supervisor',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const originalHeaders = await httpHeaders(c, '/');
    assert.ok(
      originalHeaders.includes('X-Nl-Reload-Origin: origin'),
      [
        'docs/common.md › "NGINX Snippets": the server-level snippet is included by the main server block on a plain boot.',
        'expected the header "X-Nl-Reload-Origin: origin" on /, got:',
        originalHeaders.trim() === '' ? '(no headers)' : originalHeaders.trim(),
      ].join('\n'),
    );

    // The work-data reset discriminator: /container/work/data resets to the
    // staging state on every restart (docs/common.md › "Running on a
    // Read-Only Filesystem"), so this marker survives only a reload, never a
    // container restart.
    const marker = await exec(c, ['bash', '-c', 'touch /container/work/data/nl-reload-marker && test -f /container/work/data/nl-reload-marker']);
    assert.equal(
      marker.exitCode,
      0,
      `expected the reset-discriminator marker to be creatable in /container/work/data, got exit code ${marker.exitCode}${marker.stderr.trim() === '' ? '' : `, stderr: ${marker.stderr.trim()}`}`,
    );
    const pidBefore = await supervisorPid(c, 'nginx');

    // The changed configuration: the rendered snippet file is edited inside the
    // running container — the consumer flow the utility names ("apply changed
    // configs").
    const edit = await exec(c, [
      'bash', '-c',
      'printf \'add_header X-Nl-Reload-Origin "changed" always;\\n\' > /etc/nginx/snippets/custom.d/01-nl-reload.conf',
    ]);
    assert.equal(
      edit.exitCode,
      0,
      `expected the rendered snippet file to be writable inside the running container, got exit code ${edit.exitCode}${edit.stderr.trim() === '' ? '' : `, stderr: ${edit.stderr.trim()}`}`,
    );

    // The utility command itself.
    const reload = await exec(c, ['reload-supervisor']);
    assert.equal(
      reload.exitCode,
      0,
      [
        'docs/common.md › "Utility Commands": reload-supervisor applies changed configs without a container restart.',
        `expected exit code 0, got ${reload.exitCode}${reload.stderr.trim() === '' ? '' : `, stderr: ${reload.stderr.trim()}`}`,
      ].join(' '),
    );

    // The changed configuration takes effect: nginx re-read the edited snippet.
    // The poll rides through the restart-all window in which nginx is down.
    await pollUntil(async () => {
      const headers = await httpHeaders(c, '/');
      return headers.includes('X-Nl-Reload-Origin: changed');
    }, { deadlineMs: RELOAD_DEADLINE_MS, intervalMs: 1000 });
    const changedHeaders = await httpHeaders(c, '/');
    assert.ok(
      changedHeaders.includes('X-Nl-Reload-Origin: changed'),
      [
        'docs/common.md › "Utility Commands": reload-supervisor applies changed configs — the changed snippet content is served after the reload.',
        'expected the header "X-Nl-Reload-Origin: changed" on / after reload-supervisor, got:',
        changedHeaders.trim() === '' ? '(no headers)' : changedHeaders.trim(),
      ].join('\n'),
    );

    // The services were restarted, the container was not: supervisor runs a new
    // nginx process (the documented `supervisorctl restart all`), while the
    // work-data marker survives (a container restart would have reset the work
    // data and removed it).
    const pidAfter = await supervisorPid(c, 'nginx');
    assert.notEqual(
      pidAfter,
      pidBefore,
      [
        'docs/common.md › "Utility Commands": reload-supervisor runs supervisorctl restart all — the supervised services restart.',
        `expected the nginx pid to change across the reload (before: ${pidBefore}), got the same pid ${pidAfter}`,
      ].join(' '),
    );
    const markerSurvives = await exec(c, ['bash', '-c', 'test -f /container/work/data/nl-reload-marker']);
    assert.equal(
      markerSurvives.exitCode,
      0,
      [
        'docs/common.md › "Utility Commands": reload-supervisor applies the change without a container restart.',
        'docs/common.md › "Running on a Read-Only Filesystem": the work data resets to the staging state on every restart, so the marker would be gone if the container had restarted.',
        `expected the work-data marker to survive the reload, got exit code ${markerSurvives.exitCode}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: the warning
    // set (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

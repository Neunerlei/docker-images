// Builds: node-nginx
// Spec: docs/common.md › "Worker Mode"
// Spec: docs/node-nginx.md › "Worker Mode In-Depth"
// Tests: NODE_WORKER_COMMAND disables the web server and runs the command under supervisor
// Tests: NODE_WORKER_PROCESS_COUNT runs several worker processes

// Feature contract for worker mode (area 3.7, task 3.7.1).
//
// Documentation promises:
// - docs/common.md › "Worker Mode": setting <RUNTIME>_WORKER_COMMAND makes the
//   image run the command under Supervisor instead of the web server — "the
//   web server is disabled; Supervisor runs your command", with the same
//   environment, entrypoint and customization.
// - docs/node-nginx.md › "Worker Mode In-Depth": NODE_WORKER_COMMAND switches
//   the image to worker mode; NODE_WORKER_PROCESS_COUNT runs several worker
//   processes (the number of worker processes, numprocs in Supervisor).
//
// Worker mode has no web server, so readiness here is the supervisord program
// RUNNING (the worker), not HTTP (04-05-feature-coverage.md, area 3.7). The
// worker command writes what the assertions read into files under /tmp: its
// process id and the NODE_ENV value it sees (the documented "same
// environment" promise — NODE_ENV is derived by the entrypoint, so seeing it
// proves the entrypoint-exported environment reaches the worker).
//
// The worker program name `app-worker` (processes `app-worker_NN`) is not
// stated by the documentation; it is read from the shipped supervisor template
// (src/node-nginx/24/container/templates/supervisor/conf.d/node.service.mode-
// worker.conf), as the rules allow for names.
//
// Build-targeting tests use the shared skip pattern of targetOrSkip(), so a
// run that selected other builds only skips this contract instead of failing
// it:
//
//   const image = targetOrSkip(t, 'node-nginx');
//   if (image === null) return;
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, exec, remove, stateOf } from '../../../lib/containers.mjs';
import { waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

function programs(statusOutput) {
  return statusOutput.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

test('NODE_WORKER_COMMAND disables the web server and runs the command under supervisor', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const workerCommand = 'sh -c \'echo "$$" > /tmp/nl-worker-pid.txt; printenv NODE_ENV > /tmp/nl-worker-env.txt; while :; do sleep 5; done\'';
  const c = await startDetached({
    image,
    name: 'worker-mode',
    env: { NODE_WORKER_COMMAND: workerCommand },
  });
  try {
    await waitUntilReady(c, { http: false });

    const status = await exec(c, ['supervisorctl', 'status']);
    const table = programs(status.stdout);
    const workerLines = table.filter((line) => /app-worker/.test(line));
    assert.ok(
      workerLines.some((line) => /\bRUNNING\b/.test(line)),
      [
        'docs/common.md › "Worker Mode" / docs/node-nginx.md › "Worker Mode In-Depth": with NODE_WORKER_COMMAND set, Supervisor runs the worker command.',
        'expected a RUNNING app-worker line in the supervisord status table, got:\n' + status.stdout,
      ].join('\n'),
    );
    assert.ok(
      !table.some((line) => /\bnginx\b/.test(line) || /\bnode-server\b/.test(line)),
      [
        'docs/node-nginx.md › "Worker Mode In-Depth": in worker mode "NGINX is disabled, and Supervisor is configured to run your specified command instead".',
        'expected no nginx and no node-server program in the supervisord status table, got:\n' + status.stdout,
      ].join('\n'),
    );
    const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    assert.notEqual(
      http.exitCode,
      0,
      [
        'docs/node-nginx.md › "Worker Mode In-Depth": the web server is disabled in worker mode, so nothing answers HTTP.',
        `expected curl to fail (the web server is off), got exit code ${http.exitCode} with status "${http.stdout.trim()}"`,
      ].join(' '),
    );
    // curl's %{http_code} prints its 000 no-response marker when nothing
    // answers — asserted as well, so a probe without curl cannot pass by
    // accident (the tls-gateway contract uses the same marker).
    assert.equal(
      http.stdout.trim(),
      '000',
      [
        'docs/node-nginx.md › "Worker Mode In-Depth": the web server is disabled in worker mode — nothing listens on port 80, so the probe has no HTTP answer at all.',
        `expected curl's 000 no-response marker, got ${JSON.stringify(http.stdout.trim())}`,
      ].join(' '),
    );

    const envSeen = await exec(c, ['bash', '-c', 'cat /tmp/nl-worker-env.txt']);
    assert.equal(
      envSeen.stdout.trim(),
      'production',
      [
        'docs/common.md › "Worker Mode": the image runs the command under Supervisor "instead of the web server — same environment, same entrypoint, same customization".',
        `expected the worker to see NODE_ENV=production (derived from the default ENVIRONMENT), got:\n${envSeen.stdout.trim()}`,
      ].join(' '),
    );
    const pidSeen = await exec(c, ['bash', '-c', 'cat /tmp/nl-worker-pid.txt']);
    assert.match(
      pidSeen.stdout.trim(),
      /^\d+$/,
      [
        'docs/common.md › "Worker Mode": the worker command actually runs inside the container.',
        `expected the worker-written process id file to hold a process id, got:\n${pidSeen.stdout.trim()}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for a worker-mode boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('NODE_WORKER_PROCESS_COUNT runs several worker processes', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const c = await startDetached({
    image,
    name: 'worker-process-count',
    env: {
      NODE_WORKER_COMMAND: 'sh -c \'while :; do sleep 5; done\'',
      NODE_WORKER_PROCESS_COUNT: '4',
    },
  });
  try {
    await waitUntilReady(c, { http: false });
    const status = await exec(c, ['supervisorctl', 'status']);
    const runningWorkers = programs(status.stdout)
      .filter((line) => /app-worker_\d{2}\b/.test(line) && /\bRUNNING\b/.test(line));
    assert.equal(
      runningWorkers.length,
      4,
      [
        'docs/node-nginx.md › "Worker Mode In-Depth": NODE_WORKER_PROCESS_COUNT runs several worker processes (numprocs in Supervisor).',
        `expected 4 RUNNING app-worker processes, got ${runningWorkers.length}:\n${status.stdout}`,
      ].join(' '),
    );
    const state = await stateOf(c);
    assert.equal(
      state.status,
      'running',
      `docs/node-nginx.md › "Worker Mode In-Depth": the container keeps running with its worker processes; expected status "running", got "${state.status}"`,
    );

    // No documentation promise announces a warning for a worker-mode boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

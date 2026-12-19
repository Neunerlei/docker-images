// Builds: node-nginx
// Spec: docs/common.md › "Worker lifetime recycling"
// Spec: docs/common.md › "Utility Commands"
// Spec: docs/common.md › "Supervisor and Fatal Failures"
// Tests: a graceful docker stop reaches the managed worker and completes inside the grace period

// Feature contract for the graceful stop of a managed worker (area 3.7,
// coverage-check row 13).
//
// Documentation promises:
// - docs/common.md › "Worker lifetime recycling": the worker command runs
//   under the limit-worker-lifetime wrapper when a budget is set; the
//   wrapper's managed mode sits between Supervisor and the command. The
//   graceful stop of the worker is documented in the same section and in
//   docs/common.md › "Worker Mode": "*_WORKER_STOP_WAIT_SECS defines how long
//   the worker may finish after SIGTERM". A managed worker must therefore
//   still receive the SIGTERM of a docker stop through the wrapper — the
//   wrapper's stop semantics (TERM, then the grace, then KILL) are the
//   documented contract of docs/common.md › "Utility Commands"
//   ("limit-worker-lifetime — opt-in worker recycling: run a command under a
//   lifetime budget (minutes) with TERM/grace/KILL semantics").
// - docs/common.md › "Supervisor and Fatal Failures": "a clean `docker stop`
//   still exits `0`" — the container's exit code of the graceful stop. A stop
//   that outlives the timeout and needs Docker's SIGKILL gives 137 instead.
//
// The worker command traps SIGTERM, prints a marker line and exits 0 — so
// the marker line in the boot log is the observable proof that the stop
// signal reached the worker through the wrapper, and the container exit code
// 0 is the proof that supervisord shut down cleanly inside the stop timeout.
// The docker stop timeout (20s) stands in for the documented
// `stop_grace_period`: Docker SIGKILLs a container 10 seconds after SIGTERM
// by default, so the timeout must sit above the worker's stop wait (the
// default 10 seconds) for the graceful path to complete. No wall-clock time
// is asserted — only that the graceful path completed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, stop, stateOf, remove } from '../../../lib/containers.mjs';
import { waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

// The marker line the worker prints when the SIGTERM reaches it. A literal of
// the test's own worker command, not of the image.
const STOP_MARKER = 'nl-stop-marker';

test('a graceful docker stop reaches the managed worker and completes inside the grace period', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // Managed mode: the budget arms the wrapper between Supervisor and the
  // command (the stop happens seconds after boot, far inside the 1-minute
  // budget, so the recycling timer is not part of this run). The stop wait
  // keeps its default 10 seconds.
  const c = await startDetached({
    image,
    name: 'worker-stop-graceful',
    env: {
      NODE_WORKER_COMMAND: "sh -c 'trap \"echo " + STOP_MARKER + '; exit 0" TERM; while :; do sleep 1; done\'',
      NODE_WORKER_MAX_LIFETIME: '1',
      NODE_WORKER_MAX_LIFETIME_JITTER: '0',
    },
  });
  try {
    await waitUntilReady(c, { http: false });

    // The graceful stop: docker stop with a timeout above the worker's stop
    // wait (see the file header). stop() returns once the container stopped.
    const stopped = await stop(c, { timeoutSeconds: 20 });
    assert.equal(
      stopped.exitCode,
      0,
      [
        'docs/common.md › "Supervisor and Fatal Failures": the graceful docker stop reaches the managed worker, which finishes inside the stop wait, and supervisord shuts down cleanly inside the stop timeout — "a clean `docker stop` still exits `0`" (a stop that needs SIGKILL gives 137).',
        `expected container exit code 0, got ${stopped.exitCode}`,
      ].join(' '),
    );
    const state = await stateOf(c);
    assert.equal(
      state.status,
      'exited',
      [
        'docs/common.md › "Worker lifetime recycling" / "Utility Commands": the graceful stop completes — the container is stopped when docker stop returns.',
        `expected container status "exited", got "${state.status}"`,
      ].join(' '),
    );

    // The marker line in the boot log: the SIGTERM of the stop reached the
    // worker through the wrapper, and the worker finished as it may.
    const log = await bootLog(c);
    assert.ok(
      log.stdout.includes(STOP_MARKER) || log.stderr.includes(STOP_MARKER),
      [
        'docs/common.md › "Worker lifetime recycling" / "Utility Commands": the stop signal reaches the managed worker — the worker command prints its marker line when it receives SIGTERM.',
        `expected the worker's marker line ${JSON.stringify(STOP_MARKER)} in the boot log, got:\n${log.stdout.slice(-3000)}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(log, []);
  } finally {
    await remove(c);
  }
});

// Builds: nginx
// Spec: docs/common.md › "Supervisor and Fatal Failures"
// Spec: docs/node-nginx.md › "Automatic Container Restart on Fatal Failures"
// Tests: a supervisor program that fails repeatedly exits the whole container

// Shared contract for the supervisor fatal-failure takedown, hosted on the
// nginx build (the coverage table of 04-05-feature-coverage.md, area 3.1):
// the behaviour belongs to the shared layer — every image runs supervisord
// under tini — so the reference image without a runtime hosts it.
//
// Documentation promises:
// - docs/common.md › "Supervisor and Fatal Failures": "All services run under
//   Supervisor. A process failing to start 3 times in quick succession is
//   marked FATAL; an event listener then exits the whole container so a dead
//   worker can never hide inside a healthy-looking container." After such a
//   failure the container exits with code 70; a clean "docker stop" still
//   exits 0.
// - docs/node-nginx.md › "Automatic Container Restart on Fatal Failures": "a
//   process reaching FATAL exits the whole container" — with exit code 70.
//
// The consumer setup adds a supervisord program whose command exits at once
// (an absolute-path program file at /etc/supervisor/conf.d/), so the program
// exhausts its start retries and is marked FATAL. The container going away is
// the subject: the observation polls stateOf(handle) until the status is
// exited — an exec-based poll would be wrong here, because the container
// disappears (04-02, "Waiting").
//
// The exit code is the documented 70: the event listener writes the crash
// marker /run/container-crashed-on-fatal and shuts supervisord down cleanly;
// run-supervisor (the script tini runs) sees the marker once supervisord has
// exited and exits with code 70, which tini passes on as the container exit
// code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, stateOf, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog } from '../../../lib/boot-log.mjs';

// The failing program needs three failed start attempts (the documented "3
// times in quick succession") plus the takedown; the deadline is generous
// because the daemon may be loaded (04-02, "Waiting").
const FATAL_DEADLINE_MS = 120000;
const FATAL_INTERVAL_MS = 1000;

// The program file a consumer adds: the command exits at once, so the program
// never reaches RUNNING (startsecs=1) and exhausts its 3 start retries.
const FAILING_PROGRAM_CONF = [
  '[program:nl-test-fail]',
  'command=/bin/false',
  'autostart=true',
  'autorestart=true',
  'startsecs=1',
  'startretries=3',
  '',
].join('\n');

test('a supervisor program that fails repeatedly exits the whole container', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: { '/etc/supervisor/conf.d/nl-test-fail.conf': FAILING_PROGRAM_CONF },
    env: {},
  });
  const c = await startDetached({
    image,
    name: 'fatal-exit',
    custom: setup,
    env: setup.env,
  });
  try {
    // The whole container exits — poll the Docker state, never exec: the
    // container goes away once supervisord has shut down.
    await pollUntil(async () => {
      const state = await stateOf(c);
      return state.status === 'exited';
    }, { deadlineMs: FATAL_DEADLINE_MS, intervalMs: FATAL_INTERVAL_MS });

    const state = await stateOf(c);
    assert.equal(
      state.status,
      'exited',
      `docs/common.md › "Supervisor and Fatal Failures": an event listener exits the whole container when a program is marked FATAL; expected the container state "exited", got "${state.status}"`,
    );
    assert.equal(
      state.exitCode,
      70,
      [
        'docs/common.md › "Supervisor and Fatal Failures": the takedown exits the whole container with code 70.',
        'run-supervisor sees the crash marker the event listener wrote and exits 70; tini passes the code on as the container exit code.',
        `expected exit code 70, got ${JSON.stringify(state.exitCode)}`,
      ].join(' '),
    );

    // The documented marking: supervisor gave up on the failing program after
    // its start retries (supervisor's own stable phrase), and the image's event
    // listener announced the takedown.
    const log = await bootLog(c);
    assert.ok(
      log.stdout.includes('gave up: nl-test-fail entered FATAL state') || log.stderr.includes('gave up: nl-test-fail entered FATAL state'),
      [
        'docs/common.md › "Supervisor and Fatal Failures": a process failing to start 3 times in quick succession is marked FATAL.',
        'expected the supervisord phrase "gave up: nl-test-fail entered FATAL state" in the boot log',
      ].join(' '),
    );
    assert.ok(
      log.stdout.includes('[supervisor-crash-on-fatal] A supervised process entered FATAL state') || log.stderr.includes('[supervisor-crash-on-fatal] A supervised process entered FATAL state'),
      [
        'docs/common.md › "Supervisor and Fatal Failures": an event listener then exits the whole container so a dead worker can never hide.',
        'expected the event listener line "[supervisor-crash-on-fatal] A supervised process entered FATAL state" in the boot log',
      ].join(' '),
    );

    // No warning-set assertion here: the FATAL flow produces supervisor's own
    // log lines (its "WARN exited" lines are not classified by the warning-set
    // marker list, which knows Warning/WARNING/Error/ERROR/deprecated), and no
    // documentation promise announces an image-level warning for the flow.
  } finally {
    await remove(c);
  }
});

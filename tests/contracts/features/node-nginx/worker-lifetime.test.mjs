// Builds: node-nginx
// Spec: docs/common.md › "Worker lifetime recycling"
// Spec: docs/node-nginx.md › "Worker Lifetime Recycling"
// Spec: docs/common.md › "Supervisor and Fatal Failures"
// Tests: worker lifetime recycling replaces the worker process within one poll deadline
// Tests: a non-integer lifetime or jitter aborts the boot with the named error
// Tests: a lifetime budget without a worker command logs an informational note and changes nothing
// Tests: the jitter spreads the armed budgets between the lifetime and the lifetime plus the jitter
// Tests: a managed worker that ignores SIGTERM is killed after the grace period and replaced
// Tests: a crash keeps its exit code in the supervisor log and the recycling exits 0

// Feature contract for worker lifetime recycling (area 3.7, task 3.7.2).
//
// Documentation promises (docs/common.md › "Worker lifetime recycling"):
// - "Set <RUNTIME>_WORKER_MAX_LIFETIME (minutes) and the worker command runs
//   under the limit-worker-lifetime utility: a timer arms for the budget plus
//   a random <RUNTIME>_WORKER_MAX_LIFETIME_JITTER spread, and on expiry the
//   worker gets SIGTERM, then SIGKILL after the grace period ..., and the
//   wrapper exits 0 so Supervisor's autorestart boots a fresh worker."
//   The contract observes exactly that: the worker process id changes and the
//   container keeps running, inside one poll deadline (OQ5 design).
// - "Both values are validated at boot: anything but a plain integer
//   (negative, decimal, leading zeros, more than 9 digits) aborts the startup
//   with a named error." The named error text is not stated by the
//   documentation; the stable phrase below is read from the source
//   (src/_common/v1/container/entrypoint/util.d/validate-worker-lifetime.sh),
//   as the rules allow for literal phrases.
// - "Setting a budget without <RUNTIME>_WORKER_COMMAND does nothing — it does
//   not enable worker mode; the boot logs an informational note." The note
//   goes to stdout (07-open-questions.md, documentation observation 8).
//
// The OQ5 observation design (07-open-questions.md) is confirmed during
// implementation: with the smallest allowed budget (1 minute) and zero jitter
// the contract polls the worker command's process-id file until the id changes
// inside one poll deadline, asserts that the id changed while the container
// keeps running, and asserts no wall-clock time — the test takes at least the
// one-minute budget plus its poll deadline.
//
// The coverage-check additions (04-05-feature-coverage.md, rows 10 to 12)
// observe the same section's remaining promises from the boot log:
// - the jitter: the wrapper prints the drawn budget when it arms (the armed
//   line, read from the source); with two workers every armed budget lies
//   between the lifetime and the lifetime plus the jitter.
// - the grace period: a worker that ignores SIGTERM is SIGKILLed after
//   *_WORKER_STOP_WAIT_SECS and replaced; the wrapper logs the budget expiry
//   and the grace expiry.
// - crash versus recycling: "A crash keeps its own exit code — exit 0 in the
//   Supervisor log is the recycling, anything else is a crash exactly as
//   before." The supervisor log lines of a boot reach the container's
//   streams, so both exit statuses are observable on the boot log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, runAttached, exec, remove, stateOf } from '../../../lib/containers.mjs';
import { waitUntilReady } from '../../../lib/boot.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

// Boot readiness values are per contract and generous (04-02, "Waiting"):
// the deadline is a timeout, not an expectation; no test asserts durations.
const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;
// One poll deadline for the process-id change: the budget is 60 seconds (the
// smallest allowed value), then the stop grace period, then the restart. The
// deadline is a timeout, not an expectation of how long anything took.
const RECYCLE_DEADLINE_MS = 150000;
const RECYCLE_INTERVAL_MS = 1000;
// The takedown of a crash needs three failed start attempts (the documented
// "3 times in quick succession") plus the event listener's shutdown; the
// deadline is generous because the daemon may be loaded (04-02, "Waiting").
const FATAL_DEADLINE_MS = 120000;

// Stable phrases read from the source (the documentation states "a named
// error" without quoting it): util.d/validate-worker-lifetime.sh.
const LIFETIME_ERROR_PHRASE = 'NODE_WORKER_MAX_LIFETIME must be a plain integer without leading zeros, at most 9 digits (minutes)';
const JITTER_ERROR_PHRASE = 'NODE_WORKER_MAX_LIFETIME_JITTER must be a plain integer without leading zeros, at most 9 digits (minutes)';
// The informational note, read from the same source. An information line, not
// a warning line (07-open-questions.md observation 8) — asserted as a plain
// substring on the boot log's stdout, outside the warning set.
const INERT_BUDGET_NOTE = "NODE_WORKER_MAX_LIFETIME is set, but CONTAINER_MODE is 'web'";

// The wrapper's log lines, read from the source
// (src/_common/v1/container/bin/limit-worker-lifetime — the line format itself
// is not documented). The armed line carries the drawn budget: "recycling in
// <lifetime + draw> minutes (lifetime <lifetime>, jitter draw <draw>)". The
// recycling and grace lines are the wrapper's own announcement of the two
// documented steps — the SIGTERM at the budget expiry and the SIGKILL at the
// grace expiry (docs/common.md › "Worker lifetime recycling").
const ARMED_LINE_RE = /^\[limit-worker-lifetime\] armed: recycling in (\d+) minutes \(lifetime (\d+), jitter draw (\d+)\)$/gm;
const RECYCLING_PHRASE = '[limit-worker-lifetime] recycling: lifetime budget reached';
// The grace period is NODE_WORKER_STOP_WAIT_SECS (the documentation: "then
// SIGKILL after the grace period (which is *_WORKER_STOP_WAIT_SECS)"); the
// tests that observe the grace expiry set it to 3, so the number is part of
// the stable phrase.
const GRACE_EXPIRED_PHRASE = '[limit-worker-lifetime] grace period (3s) expired, sending SIGKILL';
// The armed line of a managed boot with lifetime 1 and zero jitter: a fully
// deterministic content (no draw with a zero jitter), asserted as the control
// that the wrapper was active in the managed-mode cases.
const MANAGED_ARMED_LINE = '[limit-worker-lifetime] armed: recycling in 1 minutes (lifetime 1, jitter draw 0)';
// The supervisor phrase of the FATAL marking (supervisor's own wording, as in
// the fatal-exit contract; the process name app-worker_00 comes from the
// shipped worker template with the default process count 1).
const GAVE_UP_PHRASE = 'gave up: app-worker_00 entered FATAL state';

// The worker command writes its process id to a file in a loop (OQ5 design).
const PID_WRITER_COMMAND = 'sh -c \'echo "$$" > /tmp/nl-worker-pid.txt; while :; do echo "$$" > /tmp/nl-worker-pid.txt; sleep 1; done\'';
// The same command with SIGTERM trapped to the ignore disposition: the worker
// survives the SIGTERM of the budget expiry, so the wrapper reaches the
// documented grace expiry and sends SIGKILL.
const TERM_IGNORING_PID_WRITER_COMMAND = 'sh -c \'trap "" TERM; echo "$$" > /tmp/nl-worker-pid.txt; while :; do echo "$$" > /tmp/nl-worker-pid.txt; sleep 1; done\'';

/** All armed-line matches of a boot log, both streams (the wrapper logs to the worker program's stdout). */
function armedLines(log) {
  return [...log.stdout.matchAll(ARMED_LINE_RE), ...log.stderr.matchAll(ARMED_LINE_RE)];
}

function programs(statusOutput) {
  return statusOutput.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

/** Reads the worker-written process id file; empty when it does not exist yet. */
async function readWorkerPid(c) {
  const out = await exec(c, ['bash', '-c', 'cat /tmp/nl-worker-pid.txt 2>/dev/null || true']);
  return out.stdout.trim();
}

test('worker lifetime recycling replaces the worker process within one poll deadline', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // OQ5 design: the smallest allowed budget (1 minute), zero jitter.
  const c = await startDetached({
    image,
    name: 'worker-lifetime-recycle',
    env: {
      NODE_WORKER_COMMAND: PID_WRITER_COMMAND,
      NODE_WORKER_MAX_LIFETIME: '1',
      NODE_WORKER_MAX_LIFETIME_JITTER: '0',
    },
  });
  try {
    await waitUntilReady(c, { http: false });

    // The first worker process id, read once the worker is up.
    await pollUntil(async () => (await readWorkerPid(c)) !== '', { deadlineMs: 30000, intervalMs: 500 });
    const firstPid = await readWorkerPid(c);
    assert.match(
      firstPid,
      /^\d+$/,
      `OQ5 design: expected the worker command to write its process id to /tmp/nl-worker-pid.txt, got: ${JSON.stringify(firstPid)}`,
    );

    // One poll deadline for the id change (OQ5): the wrapper exits 0 on
    // expiry and Supervisor's autorestart boots a fresh worker, which writes
    // its (different) process id to the same file.
    await pollUntil(async () => {
      const pid = await readWorkerPid(c);
      return pid !== '' && pid !== firstPid;
    }, { deadlineMs: RECYCLE_DEADLINE_MS, intervalMs: RECYCLE_INTERVAL_MS });
    const secondPid = await readWorkerPid(c);

    assert.notEqual(
      secondPid,
      firstPid,
      [
        'docs/common.md › "Worker lifetime recycling": on expiry the worker gets SIGTERM and the wrapper exits 0 so Supervisor\'s autorestart boots a fresh worker.',
        `expected the worker process id to change within the poll deadline, first id ${firstPid}, current id ${secondPid}`,
      ].join(' '),
    );
    const state = await stateOf(c);
    assert.equal(
      state.status,
      'running',
      [
        'docs/common.md › "Worker lifetime recycling": the recycling replaces the worker process; the container keeps running.',
        `expected container status "running" after the recycle, got "${state.status}" (exit code ${state.exitCode})`,
      ].join(' '),
    );
    // The fresh worker is up again under Supervisor: poll, because the
    // restarted program sits in STARTING for its startsecs window.
    await waitUntilReady(c, { http: false });

    // No documentation promise announces a warning for a recycling boot: the
    // recycle itself is "exit 0 in the Supervisor log" (an information line
    // in the supervisor log file, not the boot log): [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a non-integer lifetime or jitter aborts the boot with the named error', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;

  // A decimal lifetime aborts the startup with the named error.
  const lifetimeRun = await runAttached({
    image,
    name: 'worker-lifetime-decimal',
    cmd: ['true'],
    env: { NODE_WORKER_MAX_LIFETIME: '1.5' },
  });
  assert.equal(
    lifetimeRun.exitCode,
    1,
    [
      'docs/common.md › "Worker lifetime recycling": a non-integer lifetime aborts the startup.',
      `expected exit code 1, got ${lifetimeRun.exitCode}`,
    ].join(' '),
  );
  assertWarningSet({ stdout: lifetimeRun.stdout, stderr: lifetimeRun.stderr }, [LIFETIME_ERROR_PHRASE]);

  // A leading-zero jitter aborts the startup with the named error.
  const jitterRun = await runAttached({
    image,
    name: 'worker-lifetime-jitter',
    cmd: ['true'],
    env: { NODE_WORKER_MAX_LIFETIME_JITTER: '01' },
  });
  assert.equal(
    jitterRun.exitCode,
    1,
    [
      'docs/common.md › "Worker lifetime recycling": a non-integer jitter aborts the startup.',
      `expected exit code 1, got ${jitterRun.exitCode}`,
    ].join(' '),
  );
  assertWarningSet({ stdout: jitterRun.stdout, stderr: jitterRun.stderr }, [JITTER_ERROR_PHRASE]);
});

test('a lifetime budget without a worker command logs an informational note and changes nothing', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const c = await startDetached({
    image,
    name: 'worker-lifetime-inert',
    env: { NODE_WORKER_MAX_LIFETIME: '1' },
  });
  try {
    // Changes nothing: the boot stays a normal web-mode boot — every program
    // RUNNING and HTTP answers.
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
      if (table.length === 0) return false;
      if (!table.every((line) => /\bRUNNING\b/.test(line))) {
        lastStatus = table.join('\n');
        const error = new Error(`a supervisord program is not RUNNING on boot; supervisord status table:\n${lastStatus}`);
        if (table.some((line) => /\b(FATAL|EXITED|STOPPED)\b/.test(line))) error.retryable = false;
        throw error;
      }
      const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
      return http.exitCode === 0 && /^\d{3}$/.test(http.stdout.trim());
    }, { deadlineMs: BOOT_DEADLINE_MS, intervalMs: BOOT_INTERVAL_MS });

    const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    assert.equal(
      http.stdout.trim(),
      '200',
      [
        'docs/common.md › "Worker lifetime recycling": setting a budget without <RUNTIME>_WORKER_COMMAND does nothing — it does not enable worker mode.',
        `expected the web server to still answer (HTTP 200), got "${http.stdout.trim()}" (curl exit code ${http.exitCode})`,
      ].join(' '),
    );

    // The informational note on the boot log. It is an information line, not a
    // warning line (07-open-questions.md observation 8), so it is asserted as
    // a plain substring on stdout, outside the warning set.
    const log = await bootLog(c);
    assert.ok(
      log.stdout.includes(INERT_BUDGET_NOTE),
      [
        'docs/common.md › "Worker lifetime recycling": the boot logs an informational note for a budget without a worker command.',
        `expected ${JSON.stringify(INERT_BUDGET_NOTE)} in the boot log's stdout, got:\n${log.stdout.slice(-3000)}`,
      ].join(' '),
    );

    // The note is the boot's only deviation from a plain boot, and it carries
    // no warning marker: no documentation promise announces a warning for
    // this boot: [].
    assertWarningSet(log, []);
  } finally {
    await remove(c);
  }
});

test('the jitter spreads the armed budgets between the lifetime and the lifetime plus the jitter', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // docs/common.md › "Worker lifetime recycling": "a timer arms for the
  // budget plus a random <RUNTIME>_WORKER_MAX_LIFETIME_JITTER spread" — the
  // example of the same section runs several workers so they never recycle
  // in lockstep. The wrapper prints the drawn budget when it arms (the armed
  // line, read from the source; the line format is not documented). Two
  // workers arm at boot, so two armed lines are in the boot log, and every
  // armed budget lies between the lifetime (1) and the lifetime plus the
  // jitter (5) minutes.
  //
  // NOT asserted (probabilistic): that the two workers draw DIFFERENT
  // budgets. The draw is uniform over 0..4, and two uniform draws can
  // coincide; only the range is a contract.
  const c = await startDetached({
    image,
    name: 'worker-lifetime-jitter-spread',
    env: {
      NODE_WORKER_COMMAND: PID_WRITER_COMMAND,
      NODE_WORKER_MAX_LIFETIME: '1',
      NODE_WORKER_MAX_LIFETIME_JITTER: '4',
      NODE_WORKER_PROCESS_COUNT: '2',
    },
  });
  try {
    await waitUntilReady(c, { http: false });
    const log = await bootLog(c);

    const armed = armedLines(log);
    assert.ok(
      armed.length >= 2,
      [
        'docs/common.md › "Worker lifetime recycling": with a lifetime, a jitter and NODE_WORKER_PROCESS_COUNT=2, every worker process arms under the limit-worker-lifetime wrapper and prints its drawn budget.',
        'expected at least 2 armed lines in the boot log (one per worker process), got '
          + armed.length + ':\n' + log.stdout.slice(-3000),
      ].join(' '),
    );
    for (const match of armed) {
      const lifetime = Number(match[2]);
      assert.equal(
        lifetime,
        1,
        [
          'docs/common.md › "Worker lifetime recycling": the armed line names the lifetime the budget was armed for.',
          'expected lifetime 1 (NODE_WORKER_MAX_LIFETIME) in every armed line, got:\n' + match[0],
        ].join(' '),
      );
      const minutes = Number(match[1]);
      assert.ok(
        minutes >= 1 && minutes <= 5,
        [
          'docs/common.md › "Worker lifetime recycling": the timer arms for the budget plus a random jitter spread — every armed budget lies between the lifetime (1) and the lifetime plus the jitter (1 + 4 = 5) minutes.',
          `expected every armed budget in [1, 5] minutes, got ${minutes} from the armed line:\n` + match[0],
        ].join(' '),
      );
    }

    const state = await stateOf(c);
    assert.equal(
      state.status,
      'running',
      [
        'docs/common.md › "Worker lifetime recycling": the jitter desyncs the workers so they never recycle in lockstep — the container keeps running with its workers.',
        `expected container status "running", got "${state.status}" (exit code ${state.exitCode})`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(log, []);
  } finally {
    await remove(c);
  }
});

test('a managed worker that ignores SIGTERM is killed after the grace period and replaced', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // docs/common.md › "Worker lifetime recycling": on expiry "the worker gets
  // SIGTERM, then SIGKILL after the grace period (which is
  // *_WORKER_STOP_WAIT_SECS — there is deliberately no third timeout
  // variable), and the wrapper exits 0 so Supervisor's autorestart boots a
  // fresh worker". The worker command traps SIGTERM to the ignore
  // disposition and keeps running, so the wrapper reaches the documented
  // grace expiry: its grace-expired line prints only when the worker was
  // still alive after the grace period — the observable proof that the
  // SIGTERM did not stop it.
  const c = await startDetached({
    image,
    name: 'worker-lifetime-sigkill',
    env: {
      NODE_WORKER_COMMAND: TERM_IGNORING_PID_WRITER_COMMAND,
      NODE_WORKER_MAX_LIFETIME: '1',
      NODE_WORKER_MAX_LIFETIME_JITTER: '0',
      NODE_WORKER_STOP_WAIT_SECS: '3',
    },
  });
  try {
    await waitUntilReady(c, { http: false });
    await pollUntil(async () => (await readWorkerPid(c)) !== '', { deadlineMs: 30000, intervalMs: 500 });
    const firstPid = await readWorkerPid(c);
    assert.match(
      firstPid,
      /^\d+$/,
      `OQ5 design: expected the worker command to write its process id to /tmp/nl-worker-pid.txt, got: ${JSON.stringify(firstPid)}`,
    );

    // The process id changes only when the SIGKILL landed: the worker ignores
    // the SIGTERM of the expiry, so it stays alive through the 3-second grace
    // period, is killed, and Supervisor's autorestart boots a fresh worker.
    await pollUntil(async () => {
      const pid = await readWorkerPid(c);
      return pid !== '' && pid !== firstPid;
    }, { deadlineMs: RECYCLE_DEADLINE_MS, intervalMs: RECYCLE_INTERVAL_MS });
    const secondPid = await readWorkerPid(c);
    assert.notEqual(
      secondPid,
      firstPid,
      [
        'docs/common.md › "Worker lifetime recycling": a worker that survives the grace period is SIGKILLed and replaced by a fresh worker.',
        `expected the worker process id to change within the poll deadline, first id ${firstPid}, current id ${secondPid}`,
      ].join(' '),
    );

    // The wrapper logged both documented steps: the budget expiry (the
    // SIGTERM was sent) and the grace expiry with the stop wait of this
    // boot (the SIGKILL followed).
    const log = await bootLog(c);
    assert.ok(
      log.stdout.includes(RECYCLING_PHRASE) || log.stderr.includes(RECYCLING_PHRASE),
      [
        'docs/common.md › "Worker lifetime recycling": on expiry the worker gets SIGTERM — the wrapper logs the budget expiry.',
        `expected ${JSON.stringify(RECYCLING_PHRASE)} in the boot log, got:\n${log.stdout.slice(-3000)}`,
      ].join(' '),
    );
    assert.ok(
      log.stdout.includes(GRACE_EXPIRED_PHRASE) || log.stderr.includes(GRACE_EXPIRED_PHRASE),
      [
        'docs/common.md › "Worker lifetime recycling": the worker that ignores SIGTERM does not stop, and is killed after the grace period, which is *_WORKER_STOP_WAIT_SECS (3 here) — the wrapper logs the grace expiry only when the worker was still alive after it.',
        `expected ${JSON.stringify(GRACE_EXPIRED_PHRASE)} in the boot log, got:\n${log.stdout.slice(-3000)}`,
      ].join(' '),
    );

    const state = await stateOf(c);
    assert.equal(
      state.status,
      'running',
      [
        'docs/common.md › "Worker lifetime recycling": the recycling replaces the worker process; the container keeps running.',
        `expected container status "running" after the forced recycle, got "${state.status}" (exit code ${state.exitCode})`,
      ].join(' '),
    );
    // The fresh worker is up again under Supervisor: poll, because the
    // restarted program sits in STARTING for its startsecs window.
    await waitUntilReady(c, { http: false });

    // No documentation promise announces a warning for this boot (the
    // forced kill is "exit 0 in the Supervisor log", an information line in
    // the supervisor log, not the boot log): [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a crash keeps its exit code in the supervisor log and the recycling exits 0', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;

  // (a) A managed worker whose command exits with code 7: the wrapper
  // propagates the exit code unchanged ("A crash keeps its own exit code —
  // exit 0 in the Supervisor log is the recycling, anything else is a crash
  // exactly as before"), and the crash ends in the FATAL takedown
  // (docs/common.md › "Supervisor and Fatal Failures": exit code 70).
  const crashContainer = await startDetached({
    image,
    name: 'worker-lifetime-crash',
    env: {
      NODE_WORKER_COMMAND: 'sh -c \'exit 7\'',
      NODE_WORKER_MAX_LIFETIME: '1',
      NODE_WORKER_MAX_LIFETIME_JITTER: '0',
    },
  });
  try {
    // The takedown exits the whole container — poll the Docker state, never
    // exec (the container goes away once supervisord has shut down).
    await pollUntil(async () => {
      const state = await stateOf(crashContainer);
      return state.status === 'exited';
    }, { deadlineMs: FATAL_DEADLINE_MS, intervalMs: 1000 });
    const crashState = await stateOf(crashContainer);
    assert.equal(
      crashState.exitCode,
      70,
      [
        'docs/common.md › "Worker lifetime recycling" / "Supervisor and Fatal Failures": the crash of the managed worker exhausts the start retries, is marked FATAL, and the event listener takes the container down with the documented fatal-failure code.',
        'expected exit code 70, got ' + JSON.stringify(crashState.exitCode),
      ].join(' '),
    );

    const crashLog = await bootLog(crashContainer);
    // The worker was managed: the wrapper armed the budget before the crash.
    assert.ok(
      crashLog.stdout.includes(MANAGED_ARMED_LINE) || crashLog.stderr.includes(MANAGED_ARMED_LINE),
      [
        'docs/common.md › "Worker lifetime recycling": the crash case observes a MANAGED worker — the wrapper armed the budget before the command ran.',
        `expected the armed line ${JSON.stringify(MANAGED_ARMED_LINE)} in the boot log, got:\n${crashLog.stdout.slice(-3000)}`,
      ].join(' '),
    );
    assert.ok(
      crashLog.stdout.includes('exit status 7') || crashLog.stderr.includes('exit status 7'),
      [
        'docs/common.md › "Worker lifetime recycling": a crash keeps its own exit code — the supervisor log shows the exit status of the crash (7), not the recycling exit 0.',
        'expected "exit status 7" in the supervisor log lines of the boot log, got:\n' + crashLog.stdout.slice(-3000),
      ].join(' '),
    );
    assert.ok(
      crashLog.stdout.includes(GAVE_UP_PHRASE) || crashLog.stderr.includes(GAVE_UP_PHRASE),
      [
        'docs/common.md › "Supervisor and Fatal Failures": the crash ends in the FATAL takedown — supervisor gave up on the worker.',
        `expected the supervisor phrase ${JSON.stringify(GAVE_UP_PHRASE)} in the boot log, got:\n${crashLog.stdout.slice(-3000)}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for the crash flow (the
    // supervisor "WARN exited" line carries no warning-set marker, and no
    // image-level warning is documented): [].
    assertWarningSet(crashLog, []);
  } finally {
    await remove(crashContainer);
  }

  // (b) The recycling of a healthy worker: the wrapper exits 0 on the budget
  // expiry, and that exit 0 is what the supervisor log shows — the marker
  // that distinguishes a recycling from a crash.
  const recycleContainer = await startDetached({
    image,
    name: 'worker-lifetime-recycle-exit',
    env: {
      NODE_WORKER_COMMAND: PID_WRITER_COMMAND,
      NODE_WORKER_MAX_LIFETIME: '1',
      NODE_WORKER_MAX_LIFETIME_JITTER: '0',
    },
  });
  try {
    await waitUntilReady(recycleContainer, { http: false });
    await pollUntil(async () => (await readWorkerPid(recycleContainer)) !== '', { deadlineMs: 30000, intervalMs: 500 });
    const firstPid = await readWorkerPid(recycleContainer);
    await pollUntil(async () => {
      const pid = await readWorkerPid(recycleContainer);
      return pid !== '' && pid !== firstPid;
    }, { deadlineMs: RECYCLE_DEADLINE_MS, intervalMs: RECYCLE_INTERVAL_MS });
    const secondPid = await readWorkerPid(recycleContainer);
    assert.notEqual(
      secondPid,
      firstPid,
      [
        'docs/common.md › "Worker lifetime recycling": the recycling replaces the worker within the poll deadline.',
        `expected the worker process id to change within the poll deadline, first id ${firstPid}, current id ${secondPid}`,
      ].join(' '),
    );

    const recycleLog = await bootLog(recycleContainer);
    assert.ok(
      recycleLog.stdout.includes(RECYCLING_PHRASE) || recycleLog.stderr.includes(RECYCLING_PHRASE),
      [
        'docs/common.md › "Worker lifetime recycling": the wrapper logs the budget expiry it recycles on.',
        `expected ${JSON.stringify(RECYCLING_PHRASE)} in the boot log, got:\n${recycleLog.stdout.slice(-3000)}`,
      ].join(' '),
    );
    assert.ok(
      recycleLog.stdout.includes('exit status 0') || recycleLog.stderr.includes('exit status 0'),
      [
        'docs/common.md › "Worker lifetime recycling": "exit 0 in the Supervisor log is the recycling" — the healthy worker\'s recycle shows the exit status 0.',
        'expected "exit status 0" in the supervisor log lines of the boot log, got:\n' + recycleLog.stdout.slice(-3000),
      ].join(' '),
    );

    const state = await stateOf(recycleContainer);
    assert.equal(
      state.status,
      'running',
      [
        'docs/common.md › "Worker lifetime recycling": the recycling is the designed restart path — the container keeps running.',
        `expected container status "running" after the recycle, got "${state.status}" (exit code ${state.exitCode})`,
      ].join(' '),
    );

    // No documentation promise announces a warning for a recycling boot: [].
    assertWarningSet(await bootLog(recycleContainer), []);
  } finally {
    await remove(recycleContainer);
  }
});

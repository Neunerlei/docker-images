// Builds: nginx
// Spec: docs/nginx.md › "Backends inside the container"
// Tests: a command backend is supervised as proxy-<key> running as www-data
// Tests: a percent in the command is escaped for supervisor and passes through literally
// Tests: a ${VAR} in the command is not expanded at boot and a wrapped shell expands it at run time
// Tests: a command backend without a port aborts the boot
// Tests: case-colliding command keys abort the boot
// Tests: a line break in the command aborts the boot
// Tests: a non-integer stop wait aborts the boot
// Tests: an explicit PROXY_<KEY>_STOP_WAIT_SECS renders as the program's stopwaitsecs, default 10

// Feature contracts for the supervisor semantics of PROXY_<KEY>_COMMAND
// backends (docs/nginx.md › "Backends inside the container").
//
// Documentation promises:
// - "Supervisor runs the command as www-data (gosu www-data <command>), as a
//   program named proxy-<key> with the key in lowercase — key APP becomes
//   program proxy-app, rendered to /etc/supervisor/conf.d/proxy-app.conf."
// - "A % in the command is passed through literally — the image escapes it to
//   %% for supervisor's %(name)s interpolation — so commands like date +%s work
//   as written."
// - "The command is used exactly as written — the only change the image makes
//   is the % escape for supervisor; no ${VAR} is replaced at boot. Supervisor
//   starts the command without a shell (through gosu), so ${VAR}, pipes and
//   glob patterns are not expanded either. A project that needs shell features
//   wraps the command in sh -c '...', and the shell then expands at run time
//   using the container's environment."
// - Four boot-time aborts with exit 1: a missing PROXY_<KEY>_PORT ("an error
//   naming both variables"), command keys that differ only in case, a command
//   containing a line break, and a non-integer PROXY_<KEY>_STOP_WAIT_SECS. The
//   exact error phrases are taken from the entrypoint source, as the rules
//   allow (the documentation states "a named error" without the wording).
//
// The "no shell, no substitution" promise is proved positively with a bare
// command that stays alive only while its ${VAR} argument stays literal: the
// command `tail -f /tmp/nl-${NL_TEST_VAR}` watches a file shipped under that
// literal name. If the image replaced ${VAR} at boot, or if supervisor ran the
// command through a shell, the file name would change and the program would
// die — the boot would FATAL and never reach readiness. The rendered program
// file (the path the documentation states) is asserted to carry the command
// verbatim. The aborts are attached runs (04-04 style): the boot exits before
// any command could run, so the exit code and the two streams are the subject.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, runAttached, exec, remove } from '../../../lib/containers.mjs';
import { waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

// The stable literal phrases of the four documented aborts (from the
// entrypoint source, which names them; the docs say "named error").
const MISSING_PORT_PHRASE = '[ENTRYPOINT] Error: PROXY_APP_PORT is not set, but PROXY_APP_COMMAND is set';
const CASE_COLLISION_PHRASE = '[ENTRYPOINT] Error: PROXY_APP_COMMAND, PROXY_App_COMMAND differ only in case';
const LINE_BREAK_PHRASE = '[ENTRYPOINT] Error: PROXY_APP_COMMAND must not contain line breaks';
const STOP_WAIT_PHRASE = "[ENTRYPOINT] Error: PROXY_APP_STOP_WAIT_SECS must be a plain integer without leading zeros (seconds), got: 'abc'";

/** The content of the rendered supervisor program file for one key. */
async function programFile(c, key) {
  const result = await exec(c, ['bash', '-c', `cat /etc/supervisor/conf.d/proxy-${key}.conf`]);
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}

function programs(statusOutput) {
  return statusOutput.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

test('a command backend is supervised as proxy-<key> running as www-data', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The bare command `tail -f /tmp/nl-${NL_TEST_VAR}` watches a file shipped
  // under that literal name: the program stays alive only while the ${VAR} in
  // the command stays literal (no boot substitution, no shell — either would
  // change the file name, the program would die, the boot would FATAL).
  const setup = createConsumerSetup({
    files: { '/tmp/nl-${NL_TEST_VAR}': '' },
    env: {
      NL_TEST_VAR: 'nl-runtime-value',
      PROXY_BARE_COMMAND: 'tail -f /tmp/nl-${NL_TEST_VAR}',
      PROXY_BARE_PORT: '9',
    },
  });
  const c = await startDetached({
    image,
    name: 'proxy-command-program',
    custom: setup,
    env: setup.env,
  });
  try {
    // Reaching readiness IS the no-substitution/no-shell proof: a substituted
    // or shell-expanded command would point tail at a missing file, the
    // program would exit, exhaust its start retries, and the FATAL takedown
    // would end the container before any program is RUNNING.
    await waitUntilReady(c);

    const status = await exec(c, ['supervisorctl', 'status']);
    assert.ok(
      programs(status.stdout).some((line) => /^proxy-bare\s+RUNNING\b/.test(line)),
      [
        'docs/nginx.md › "Backends inside the container": Supervisor runs the command as a program named proxy-<key> with the key in lowercase (key BARE becomes proxy-bare).',
        `expected a "proxy-bare RUNNING" line in the supervisord status, got:\n${status.stdout}`,
      ].join(' '),
    );

    const user = await exec(c, ['bash', '-c', 'stat -c %U /proc/$(supervisorctl pid proxy-bare)']);
    assert.equal(
      user.stdout.trim(),
      'www-data',
      [
        'docs/nginx.md › "Backends inside the container": Supervisor runs the command as www-data (gosu www-data <command>).',
        `expected the process owner "www-data", got "${user.stdout.trim()}"${user.stderr.trim() === '' ? '' : ` (stderr: ${user.stderr.trim()})`}`,
      ].join(' '),
    );

    const file = await programFile(c, 'bare');
    assert.equal(
      file.exitCode,
      0,
      'docs/nginx.md › "Backends inside the container": the program is rendered to /etc/supervisor/conf.d/proxy-<key>.conf; expected exit code 0 for reading it, got ' + file.exitCode,
    );
    assert.ok(
      file.stdout.includes('tail -f /tmp/nl-${NL_TEST_VAR}'),
      [
        'docs/nginx.md › "Backends inside the container": the command is used exactly as written — no ${VAR} is replaced at boot.',
        'expected the rendered program file to contain the command verbatim ("tail -f /tmp/nl-${NL_TEST_VAR}"), got:',
        file.stdout.trim() === '' ? '(empty file)' : file.stdout.trim(),
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: the warning
    // set (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a percent in the command is escaped for supervisor and passes through literally', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The wrapped command echoes a literal % and then stays alive — the
  // documentation's promise for commands like `date +%s`.
  const setup = createConsumerSetup({
    files: {},
    env: {
      PROXY_PCT_COMMAND: "sh -c 'echo nl-pct:%; exec sleep infinity'",
      PROXY_PCT_PORT: '9',
    },
  });
  const c = await startDetached({
    image,
    name: 'proxy-command-percent',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const status = await exec(c, ['supervisorctl', 'status']);
    assert.ok(
      programs(status.stdout).some((line) => /^proxy-pct\s+RUNNING\b/.test(line)),
      [
        'docs/nginx.md › "Backends inside the container": a % in the command is passed through literally, so the command runs instead of failing supervisor\'s interpolation.',
        `expected a "proxy-pct RUNNING" line in the supervisord status, got:\n${status.stdout}`,
      ].join(' '),
    );

    const file = await programFile(c, 'pct');
    assert.ok(
      file.stdout.includes('nl-pct:%%'),
      [
        'docs/nginx.md › "Backends inside the container": the image escapes the % to %% for supervisor\'s %(name)s interpolation in the rendered program file.',
        'expected the escaped form "nl-pct:%%" in /etc/supervisor/conf.d/proxy-pct.conf, got:',
        file.stdout.trim() === '' ? '(empty file)' : file.stdout.trim(),
      ].join(' '),
    );

    const log = await bootLog(c);
    assert.ok(
      /^nl-pct:%$/m.test(log.stdout) || /^nl-pct:%$/m.test(log.stderr),
      [
        'docs/nginx.md › "Backends inside the container": a % in the command is passed through literally — commands like date +%s work as written.',
        'expected the exact program output line "nl-pct:%" in the boot log',
      ].join(' '),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a ${VAR} in the command is not expanded at boot and a wrapped shell expands it at run time', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The wrapped command: the shell expands ${NL_TEST_VAR} at run time using the
  // container's environment (the documentation's sh -c '...' recipe).
  const setup = createConsumerSetup({
    files: {},
    env: {
      NL_TEST_VAR: 'nl-runtime-value',
      PROXY_WRAP_COMMAND: "sh -c 'echo nl-wrap:${NL_TEST_VAR}; exec sleep infinity'",
      PROXY_WRAP_PORT: '9',
    },
  });
  const c = await startDetached({
    image,
    name: 'proxy-command-var',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const status = await exec(c, ['supervisorctl', 'status']);
    assert.ok(
      programs(status.stdout).some((line) => /^proxy-wrap\s+RUNNING\b/.test(line)),
      [
        'docs/nginx.md › "Backends inside the container": the wrapped command is supervised like any command backend.',
        `expected a "proxy-wrap RUNNING" line in the supervisord status, got:\n${status.stdout}`,
      ].join(' '),
    );

    const file = await programFile(c, 'wrap');
    assert.ok(
      file.stdout.includes('echo nl-wrap:${NL_TEST_VAR}'),
      [
        'docs/nginx.md › "Backends inside the container": the command is used exactly as written — no ${VAR} is replaced at boot (the rendered program file keeps the placeholder).',
        'expected the rendered program file to contain "echo nl-wrap:${NL_TEST_VAR}" verbatim, got:',
        file.stdout.trim() === '' ? '(empty file)' : file.stdout.trim(),
      ].join(' '),
    );

    const log = await bootLog(c);
    assert.ok(
      log.stdout.includes('nl-wrap:nl-runtime-value') || log.stderr.includes('nl-wrap:nl-runtime-value'),
      [
        'docs/nginx.md › "Backends inside the container": a project that needs shell features wraps the command in sh -c, and the shell then expands at run time using the container\'s environment.',
        'expected the expanded output line "nl-wrap:nl-runtime-value" in the boot log',
      ].join(' '),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a command backend without a port aborts the boot', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: {},
    env: {
      PROXY_APP_COMMAND: 'sleep infinity',
    },
  });
  const run = await runAttached({
    image,
    name: 'proxy-command-no-port',
    cmd: ['true'],
    custom: setup,
    env: setup.env,
  });
  assert.equal(
    run.exitCode,
    1,
    'docs/nginx.md › "Backends inside the container": PROXY_<KEY>_PORT is required with a command — an empty port aborts the boot (exit 1); expected exit code 1, got ' + run.exitCode,
  );
  // The error line carries the Error marker, so the bijection asserts it:
  // exactly one classified line, the documented error naming both variables.
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, [MISSING_PORT_PHRASE]);
});

test('case-colliding command keys abort the boot', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: {},
    env: {
      PROXY_APP_COMMAND: 'sleep infinity',
      PROXY_App_COMMAND: 'sleep infinity',
    },
  });
  const run = await runAttached({
    image,
    name: 'proxy-command-case-collision',
    cmd: ['true'],
    custom: setup,
    env: setup.env,
  });
  assert.equal(
    run.exitCode,
    1,
    'docs/nginx.md › "Backends inside the container": command keys that differ only in case abort the boot with a named error (exit 1); expected exit code 1, got ' + run.exitCode,
  );
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, [CASE_COLLISION_PHRASE]);
});

test('a line break in the command aborts the boot', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: {},
    env: {
      PROXY_APP_COMMAND: 'sleep infinity\nrm -rf /tmp/nl-injected',
    },
  });
  const run = await runAttached({
    image,
    name: 'proxy-command-line-break',
    cmd: ['true'],
    custom: setup,
    env: setup.env,
  });
  assert.equal(
    run.exitCode,
    1,
    'docs/nginx.md › "Backends inside the container": a command containing a line break aborts the boot with a named error (exit 1); expected exit code 1, got ' + run.exitCode,
  );
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, [LINE_BREAK_PHRASE]);
});

test('a non-integer stop wait aborts the boot', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: {},
    env: {
      PROXY_APP_COMMAND: 'sleep infinity',
      PROXY_APP_PORT: '8080',
      PROXY_APP_STOP_WAIT_SECS: 'abc',
    },
  });
  const run = await runAttached({
    image,
    name: 'proxy-command-stop-wait',
    cmd: ['true'],
    custom: setup,
    env: setup.env,
  });
  assert.equal(
    run.exitCode,
    1,
    'docs/nginx.md › "Backends inside the container": PROXY_<KEY>_STOP_WAIT_SECS must be a plain integer — anything else aborts the boot with a named error (exit 1); expected exit code 1, got ' + run.exitCode,
  );
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, [STOP_WAIT_PHRASE]);
});

test('an explicit PROXY_<KEY>_STOP_WAIT_SECS renders as the program\'s stopwaitsecs, default 10', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // docs/nginx.md › "Backends inside the container": "PROXY_<KEY>_STOP_WAIT_SECS
  // (default 10) is rendered as the program's stopwaitsecs: how long the
  // backend may finish after SIGTERM." Two sub-cases, one per value: the
  // explicit value renders verbatim, the absent variable renders the
  // documented default.
  const explicitSetup = createConsumerSetup({
    files: {},
    env: {
      PROXY_APP_COMMAND: 'sleep infinity',
      PROXY_APP_PORT: '9',
      PROXY_APP_STOP_WAIT_SECS: '75',
    },
  });
  const explicit = await startDetached({
    image,
    name: 'proxy-command-stopwait-explicit',
    custom: explicitSetup,
    env: explicitSetup.env,
  });
  try {
    await waitUntilReady(explicit);
    const file = await programFile(explicit, 'app');
    assert.equal(
      file.exitCode,
      0,
      'docs/nginx.md › "Backends inside the container": the program is rendered to /etc/supervisor/conf.d/proxy-<key>.conf; expected exit code 0 for reading it, got ' + file.exitCode,
    );
    assert.ok(
      file.stdout.includes('stopwaitsecs=75\n'),
      [
        'docs/nginx.md › "Backends inside the container": an explicit PROXY_<KEY>_STOP_WAIT_SECS is rendered as the program\'s stopwaitsecs.',
        'expected "stopwaitsecs=75" in /etc/supervisor/conf.d/proxy-app.conf (PROXY_APP_STOP_WAIT_SECS=75), got:\n'
          + (file.stdout.trim() === '' ? '(empty file)' : file.stdout.trim()),
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(explicit), []);
  } finally {
    await remove(explicit);
  }

  const defaultSetup = createConsumerSetup({
    files: {},
    env: {
      PROXY_APP_COMMAND: 'sleep infinity',
      PROXY_APP_PORT: '9',
    },
  });
  const fallback = await startDetached({
    image,
    name: 'proxy-command-stopwait-default',
    custom: defaultSetup,
    env: defaultSetup.env,
  });
  try {
    await waitUntilReady(fallback);
    const file = await programFile(fallback, 'app');
    assert.equal(
      file.exitCode,
      0,
      'docs/nginx.md › "Backends inside the container": the program is rendered to /etc/supervisor/conf.d/proxy-<key>.conf; expected exit code 0 for reading it, got ' + file.exitCode,
    );
    assert.ok(
      file.stdout.includes('stopwaitsecs=10\n'),
      [
        'docs/nginx.md › "Backends inside the container": without the variable the program renders the documented default stopwaitsecs of 10 seconds.',
        'expected "stopwaitsecs=10" in /etc/supervisor/conf.d/proxy-app.conf (no PROXY_APP_STOP_WAIT_SECS set), got:\n'
          + (file.stdout.trim() === '' ? '(empty file)' : file.stdout.trim()),
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(fallback), []);
  } finally {
    await remove(fallback);
  }
});

// Builds: nginx
// Spec: docs/common.md › "The Shell Environment and the Bash Wrapper"
// Tests: docker exec bash sees the entrypoint-exported variables and /bin/sh behaves the same
// Tests: container values take precedence over inline overrides and unknown variables are not affected

// Feature contract for the bash wrapper and the environment re-sourcing
// (area 3.10, task 3.10.1). The nginx build is the reference image for this
// shared behaviour.
//
// Documentation promises (docs/common.md › "The Shell Environment and the
// Bash Wrapper"):
// - "Entrypoint-exported variables are normally invisible to docker exec
//   sessions. These images solve it with a bash wrapper: ... /bin/bash is
//   moved to /bin/_bash and replaced by a script that sources
//   /container/work/container-vars.sh (written by the entrypoint) before
//   exec-ing the real bash. /bin/sh symlinks to it too."
// - "docker exec my-container bash sees DOCKER_SERVICE_ABS_PATH and friends."
//   DOCKER_SERVICE_ABS_PATH is used as the probe because it is derived by the
//   entrypoint at boot — it exists in an exec session only through the
//   snapshot.
// - "Container values take precedence over inline overrides.
//   container-vars.sh exports every variable unconditionally, so each wrapped
//   binary resets them to the container's values." Observed with
//   docker exec -e MAX_UPLOAD_SIZE=777M (the container value is 100M).
// - "Variables that don't exist in the container environment are not
//   affected." Observed with a variable the container does not carry.
//
// docker exec is always called with -i by the helper; the variables are read
// through `docker exec ... bash -c 'printf %s "$NAME"'`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

test('docker exec bash sees the entrypoint-exported variables and /bin/sh behaves the same', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'bash-wrapper' });
  try {
    await waitUntilReady(c);

    const viaBash = await exec(c, ['bash', '-c', 'printf %s "$DOCKER_SERVICE_ABS_PATH"']);
    assert.equal(
      viaBash.stdout.trim(),
      '/',
      [
        'docs/common.md › "The Shell Environment and the Bash Wrapper": docker exec bash sources /container/work/container-vars.sh, so the entrypoint-derived DOCKER_SERVICE_ABS_PATH (project path "/" + service path "/") is visible.',
        `expected "/", got: ${JSON.stringify(viaBash.stdout.trim())} (exit code ${viaBash.exitCode})`,
      ].join(' '),
    );

    const viaSh = await exec(c, ['sh', '-c', 'printf %s "$DOCKER_SERVICE_ABS_PATH"']);
    assert.equal(
      viaSh.stdout.trim(),
      '/',
      [
        'docs/common.md › "The Shell Environment and the Bash Wrapper": /bin/sh symlinks to the wrapped bash and behaves the same.',
        `expected "/", got: ${JSON.stringify(viaSh.stdout.trim())} (exit code ${viaSh.exitCode})`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('container values take precedence over inline overrides and unknown variables are not affected', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'bash-wrapper-precedence' });
  try {
    await waitUntilReady(c);

    // An inline override (docker exec -e) loses against the container value:
    // the wrapper sources the snapshot, which exports every variable
    // unconditionally.
    const overridden = await exec(
      c,
      ['bash', '-c', 'printf %s "$MAX_UPLOAD_SIZE"'],
      { env: { MAX_UPLOAD_SIZE: '777M' } },
    );
    assert.equal(
      overridden.stdout.trim(),
      '100M',
      [
        'docs/common.md › "The Shell Environment and the Bash Wrapper": container values take precedence over inline overrides — the wrapper resets them to the container\'s values.',
        `expected the container value "100M" despite docker exec -e MAX_UPLOAD_SIZE=777M, got: ${JSON.stringify(overridden.stdout.trim())}`,
      ].join(' '),
    );

    // A variable that does not exist in the container environment is not
    // affected: the inline override survives.
    const unknown = await exec(
      c,
      ['bash', '-c', 'printf %s "$NL_TEST_NOT_IN_CONTAINER"'],
      { env: { NL_TEST_NOT_IN_CONTAINER: 'from-exec' } },
    );
    assert.equal(
      unknown.stdout.trim(),
      'from-exec',
      [
        'docs/common.md › "The Shell Environment and the Bash Wrapper": variables that don\'t exist in the container environment are not affected by the re-sourcing.',
        `expected the inline override "from-exec" to survive, got: ${JSON.stringify(unknown.stdout.trim())}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

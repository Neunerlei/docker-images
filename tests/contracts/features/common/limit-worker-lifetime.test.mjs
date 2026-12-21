// Builds: nginx
// Spec: docs/common.md › "Utility Commands"
// Spec: docs/python-nginx.md › "`limit-worker-lifetime`"
// Tests: limit-worker-lifetime with --lifetime 0 runs the command unchanged as the command itself

// Feature contract for the limit-worker-lifetime exec pass-through (area 3.7,
// task 3.7.3). The nginx build is the reference image: the wrapper is plain
// bash and language-agnostic — "it wraps whatever command it is given, from
// any image that has a worker mode" (docs/common.md › "Worker lifetime
// recycling").
//
// Documentation promises:
// - docs/common.md › "Utility Commands": "limit-worker-lifetime — opt-in
//   worker recycling: run a command under a lifetime budget (minutes) with
//   TERM/grace/KILL semantics; without a budget it execs the command
//   unchanged."
// - docs/python-nginx.md › "`limit-worker-lifetime`": "With --lifetime 0 (the
//   default in worker mode) it replaces itself with the command — no wrapper
//   process, no difference."
//
// The exec pass-through is asserted by exit code and output, not by
// process-tree identity (07-open-questions.md, accepted limitations): the
// container command runs limit-worker-lifetime with --lifetime 0 on a command
// that prints a marker line and exits with its own non-zero code. The run is
// attached; its streams carry the boot log before the command output, so the
// assertion matches the marker as a line, never as the whole stream.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { runAttached } from '../../../lib/containers.mjs';
import { assertWarningSet } from '../../../lib/boot-log.mjs';

const PASS_THROUGH_MARKER = 'nl-limit-worker-lifetime-pass-through';
const COMMAND_EXIT_CODE = 7;

test('limit-worker-lifetime with --lifetime 0 runs the command unchanged as the command itself', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const run = await runAttached({
    image,
    name: 'limit-worker-lifetime-zero',
    cmd: ['limit-worker-lifetime', '--lifetime', '0', '--', 'bash', '-c', `printf '%s\\n' '${PASS_THROUGH_MARKER}'; exit ${COMMAND_EXIT_CODE}`],
  });

  assert.equal(
    run.exitCode,
    COMMAND_EXIT_CODE,
    [
      'docs/common.md › "Utility Commands" / docs/python-nginx.md › "`limit-worker-lifetime`": with --lifetime 0 the wrapper execs the command unchanged, so the container exits with the command\'s own exit code.',
      `expected exit code ${COMMAND_EXIT_CODE}, got ${run.exitCode}`,
    ].join(' '),
  );
  assert.match(
    run.stdout,
    new RegExp(`^${PASS_THROUGH_MARKER}$`, 'm'),
    [
      'docs/common.md › "Utility Commands": without a budget the wrapper execs the command unchanged — its output passes through.',
      `expected the command's marker line "${PASS_THROUGH_MARKER}" in the run output, got:\n${run.stdout.slice(-2000)}`,
    ].join(' '),
  );

  // The attached run's streams carry the boot log before the command output;
  // no documentation promise announces a warning for this plain boot: [].
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, []);
});

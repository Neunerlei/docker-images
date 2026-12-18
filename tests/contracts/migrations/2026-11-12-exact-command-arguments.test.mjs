// Builds: nginx
// Guide: docs/migration/2026-11-12-exact-command-arguments.md
// Tests: separate command arguments keep their boundaries
// Tests: a single-string command still runs through the deprecated fallback

// Migration contract for the exact command arguments (2026-11-12).
//
// Documentation promises (docs/migration/2026-11-12-exact-command-arguments.md):
// - "What Changed": commands are executed with `exec "${entrypoint_command[@]}"`
//   — the argument boundaries Docker passes are preserved exactly. The guide's
//   example is `docker run <image> sh -c 'echo A; echo B'` (before the change
//   it silently ran nothing because the `-c` payload lost its quoting).
// - "What to Do": the single-string fallback splits the string on whitespace
//   and logs a deprecation warning; it still runs the command
//   ("Note the fallback reproduces word splitting only").
//
// The container command is the subject: the contract runs attached (04-04),
// where the two streams contain the boot log before the command output — the
// assertions match lines, never whole streams.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { runAttached } from '../../lib/containers.mjs';
import { assertWarningSet } from '../../lib/boot-log.mjs';

const WARNING_PHRASE_SINGLE_STRING = 'Warning: the command was passed as a single string:';
const WARNING_PHRASE_DEPRECATED = 'Warning: this is deprecated and will fail in a future release. Pass the command as separate arguments instead.';
const GUIDE_URL = 'https://github.com/Neunerlei/docker-images/blob/main/docs/migration/2026-11-12-exact-command-arguments.md';

test('separate command arguments keep their boundaries', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const run = await runAttached({
    image,
    name: 'exact-argv',
    cmd: ['sh', '-c', 'echo A; echo B'],
  });
  assert.equal(
    run.exitCode,
    0,
    'migration guide 2026-11-12-exact-command-arguments.md "What Changed": argument boundaries survive the entrypoint; expected exit code 0, got '
      + run.exitCode,
  );
  assert.match(
    run.stdout,
    /^A$/m,
    `migration guide 2026-11-12-exact-command-arguments.md: the shell payload runs with its quoting intact; expected the line "A", got:\n${run.stdout.slice(0, 2000)}`,
  );
  assert.match(
    run.stdout,
    /^B$/m,
    `migration guide 2026-11-12-exact-command-arguments.md: the shell payload runs with its quoting intact; expected the line "B", got:\n${run.stdout.slice(0, 2000)}`,
  );
  // No documentation promise announces a warning for a properly passed
  // command: the warning set (04-03-contracts.md) is empty — [].
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, []);
});

test('a single-string command still runs through the deprecated fallback', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const run = await runAttached({
    image,
    name: 'single-string-cmd',
    cmd: ['echo hello world'],
  });
  assert.equal(
    run.exitCode,
    0,
    'migration guide 2026-11-12-exact-command-arguments.md "Who Is Affected": the single-string fallback still runs the command; expected exit code 0, got '
      + run.exitCode,
  );
  assert.match(
    run.stdout,
    /^hello world$/m,
    `migration guide 2026-11-12-exact-command-arguments.md: the fallback word-splits and runs the string; expected the line "hello world", got:\n${run.stdout.slice(0, 2000)}`,
  );
  assertWarningSet(
    { stdout: run.stdout, stderr: run.stderr },
    [WARNING_PHRASE_SINGLE_STRING, WARNING_PHRASE_DEPRECATED],
  );
  // The Migration guide line contains no warning marker, so it is asserted
  // outside the warning set with a plain substring (04-03-contracts.md).
  assert.ok(
    run.stderr.includes(GUIDE_URL),
    [
      'migration guide 2026-11-12-exact-command-arguments.md: the deprecation warning points at the migration guide URL.',
      `expected ${JSON.stringify(GUIDE_URL)} in the run output, got:\n${run.stderr.slice(0, 2000)}`,
    ].join(' '),
  );
});

# 4.3 Contract Examples

These examples show contract shape. They are complete files, runnable as written against the helper names of [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md).

## Example 1 — a migration contract with an attached run

The container command is the subject here, so the contract starts the container attached and reads the exit code and the two streams separately (D12).

```js
// Builds: nginx
// Guide: docs/migration/2026-11-12-exact-command-arguments.md
// Tests: exact command arguments keep argument boundaries
// Tests: single-string command falls back with a deprecation warning
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { runAttached } from '../../lib/containers.mjs';

test('exact command arguments keep argument boundaries', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const run = await runAttached({
    image,
    name: 'exact-argv',
    cmd: ['sh', '-c', 'echo A; echo B'],
  });
  assert.equal(run.exitCode, 0, 'contract: argv boundaries survive the entrypoint');
  assert.match(run.stdout, /^A$/m, `expected line A, got:\n${run.stdout}`);
  assert.match(run.stdout, /^B$/m, `expected line B, got:\n${run.stdout}`);
});

test('single-string command falls back with a deprecation warning', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const run = await runAttached({
    image,
    name: 'single-string-cmd',
    cmd: ['echo hello world'],
  });
  assert.equal(run.exitCode, 0, 'contract: the fallback still runs the command');
  assert.match(run.stdout, /^hello world$/m, `expected the line "hello world", got:\n${run.stdout}`);
  assert.match(run.stderr, /Warning: the command was passed as a single string/,
    `expected the documented warning on stderr, got:\n${run.stderr}`);
  assert.match(run.stderr, /docs\/migration\/2026-11-12-exact-command-arguments\.md/,
    'expected the migration guide pointer on stderr');
});
```

The warning assertions match stable literal phrases, not complete lines (D13). The guide URL is asserted with a plain substring match outside the warning set. The two streams of an attached run contain the boot log before the command output, so the assertions match lines, never the whole stream.

## Example 2 — a feature contract with a live boot and a warning set

The custom directory is the subject here, so the contract boots the image with a consumer setup and keeps it running (D12). The files enter the container as a copy, never as a bind mount (D11).

```js
// Builds: nginx
// Spec: docs/common.md › "Environment Files"
// Tests: a *.env file is auto-exported and visible to docker exec
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { createConsumerSetup } from '../../lib/consumer-setup.mjs';
import { startDetached, exec, remove } from '../../lib/containers.mjs';
import { pollUntil } from '../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../lib/boot-log.mjs';

test('a *.env file is auto-exported and visible to docker exec', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: { 'env/10-routing.env': 'MY_PROJECT_FLAG=on\n' },
    env: {},
  });
  const c = await startDetached({
    image,
    name: 'env-files-auto-export',
    custom: setup,
    env: setup.env,
  });
  try {
    await pollUntil(
      () => exec(c, ['supervisorctl', 'status'])
        .then((r) => r.exitCode === 0 && /RUNNING/.test(r.stdout)),
      { deadlineMs: 60000, intervalMs: 1000 },
    );
    const out = await exec(c, ['bash', '-c', 'printenv MY_PROJECT_FLAG']);
    assert.equal(out.stdout.trim(), 'on',
      `contract: *.env values are auto-exported; expected "on", got:\n${out.stdout}`);
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});
```

The `pollUntil` readiness probe is the only wait. It polls with a deadline; it never sleeps for a fixed time (S8). The empty warning set asserts that this documented behaviour produces no undocumented warning (D13).

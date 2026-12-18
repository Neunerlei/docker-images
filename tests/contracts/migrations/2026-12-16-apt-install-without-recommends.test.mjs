// Builds: nginx, node-nginx, python-nginx, php-nginx
// Spec: docs/breaking-changes/2026-12-16-apt-install-without-recommends.md
// Tests: patch is present, xauth is absent and less is present on the nginx build
// Tests: patch is present, xauth is absent and less is present on the node-nginx build
// Tests: patch is present, xauth is absent and less is present on the python-nginx build
// Tests: patch is present, xauth is absent and less is present on the php-nginx build

// Breaking-change contract for "Packages Are Installed Without Recommends"
// (2026-12-16). One sub-case per build (04-04): the documented new state is
// checked with `command -v` through `docker exec`.
//
// Documentation promises (docs/breaking-changes/2026-12-16-apt-install-without-
// recommends.md):
// - `xauth` (recommended by openssh-client) is gone from every build; `sq`
//   (Sequoia PGP, recommended by dpkg-dev) is gone from python-nginx.
// - `less` "was in the same position ... and is now an explicit default
//   dependency" — present in every build.
// - `patch` "was in the same position and is an explicit default dependency
//   again" (2026-12-18 correction) — present in every build.
// - The php-nginx package mesa-vulkan-drivers is not asserted: it ships no
//   checkable binary (accepted limitation, 07-open-questions.md).
//
// No promised warning: a breaking change promises the new state, not a
// warning (04-04).
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../lib/containers.mjs';
import { pollUntil } from '../../lib/wait.mjs';

const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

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
    const table = status.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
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

/**
 * `command -v <tool>` through docker exec: exit code 0 = present, 1 = absent.
 */
function commandExists(c, tool) {
  return exec(c, ['bash', '-c', `command -v ${tool}`]);
}

async function assertAbsent(c, build, tool) {
  const result = await commandExists(c, tool);
  assert.notEqual(
    result.exitCode,
    0,
    `docs/breaking-changes/2026-12-16-apt-install-without-recommends.md: ${tool} is absent from the ${build} build (installed without recommends); expected "command -v ${tool}" to fail, got exit code ${result.exitCode} with stdout:\n${result.stdout.trim()}`,
  );
}

async function assertPresent(c, build, tool) {
  const result = await commandExists(c, tool);
  assert.equal(
    result.exitCode,
    0,
    `docs/breaking-changes/2026-12-16-apt-install-without-recommends.md: ${tool} is present in the ${build} build (an explicit default dependency); expected "command -v ${tool}" to succeed, got exit code ${result.exitCode}`,
  );
}

test('patch is present, xauth is absent and less is present on the nginx build', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'apt-recommends-nginx' });
  try {
    await waitUntilReady(c);
    await assertPresent(c, 'nginx', 'patch');
    await assertAbsent(c, 'nginx', 'xauth');
    await assertPresent(c, 'nginx', 'less');
  } finally {
    await remove(c);
  }
});

test('patch is present, xauth is absent and less is present on the node-nginx build', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'apt-recommends-node-nginx' });
  try {
    await waitUntilReady(c);
    await assertPresent(c, 'node-nginx', 'patch');
    await assertAbsent(c, 'node-nginx', 'xauth');
    await assertPresent(c, 'node-nginx', 'less');
  } finally {
    await remove(c);
  }
});

test('patch is present, xauth is absent and less is present on the python-nginx build', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'apt-recommends-python-nginx' });
  try {
    await waitUntilReady(c);
    await assertPresent(c, 'python-nginx', 'patch');
    await assertAbsent(c, 'python-nginx', 'xauth');
    await assertAbsent(c, 'python-nginx', 'sq');
    await assertPresent(c, 'python-nginx', 'less');
  } finally {
    await remove(c);
  }
});

test('patch is present, xauth is absent and less is present on the php-nginx build', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'apt-recommends-php-nginx' });
  try {
    await waitUntilReady(c);
    await assertPresent(c, 'php-nginx', 'patch');
    await assertAbsent(c, 'php-nginx', 'xauth');
    await assertPresent(c, 'php-nginx', 'less');
  } finally {
    await remove(c);
  }
});

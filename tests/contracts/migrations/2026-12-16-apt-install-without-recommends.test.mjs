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
import { waitUntilReady } from '../../lib/boot.mjs';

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

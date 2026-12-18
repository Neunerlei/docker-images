// Builds: node-nginx
// Spec: docs/breaking-changes/2026-12-16-node-nginx-slim-base.md
// Tests: the slim base keeps the documented tools and drops the buildpack-deps toolchain

// Breaking-change contract for "node-nginx Is Built on the Slim Node Image"
// (2026-12-16). The documented new state is checked with `command -v` through
// `docker exec`; no promised warning (04-04).
//
// Documentation promises (docs/breaking-changes/2026-12-16-node-nginx-slim-
// base.md):
// - Gone (the buildpack-deps toolchain and the tools that came with it):
//   gcc, make, ps (procps), gpg (gnupg), convert (ImageMagick).
// - Stays: node, npm, npx, corepack, yarn, pnpm, nginx, supervisor, git,
//   curl, wget, openssl, openssh-client, less, python3, 7zip, nano, gosu.
//
// `patch`, named in the stays list of the note, is asserted by
// 2026-12-16-apt-install-without-recommends.test.mjs on this build (each fact
// once).
//
// The note names three PACKAGE names whose checkable binaries differ (found
// in the image, as the rules allow — the documentation does not state binary
// names): supervisor → supervisord, openssh-client → ssh, 7zip → 7z.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../lib/containers.mjs';
import { waitUntilReady } from '../../lib/boot.mjs';

/** `command -v <tool>` through docker exec: exit 0 = present, 1 = absent. */
function commandExists(c, tool) {
  return exec(c, ['bash', '-c', `command -v ${tool}`]);
}

test('the slim base keeps the documented tools and drops the buildpack-deps toolchain', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'node-slim-base' });
  try {
    await waitUntilReady(c);

    // Gone with the full base image ("What Changed").
    for (const tool of ['gcc', 'make', 'ps', 'gpg', 'convert']) {
      const result = await commandExists(c, tool);
      assert.notEqual(
        result.exitCode,
        0,
        `docs/breaking-changes/2026-12-16-node-nginx-slim-base.md: ${tool} is absent from the slim-base node-nginx build; expected "command -v ${tool}" to fail, got exit code ${result.exitCode} with stdout:\n${result.stdout.trim()}`,
      );
    }

    // What stays ("because the image installs it itself or Node ships it").
    // supervisor/openssh-client/7zip are the note's package names; their
    // checkable binaries are supervisord/ssh/7z (see the file comment).
    for (const tool of ['node', 'npm', 'npx', 'corepack', 'yarn', 'pnpm', 'nginx', 'supervisord', 'git', 'curl', 'wget', 'openssl', 'ssh', 'less', 'python3', '7z', 'nano', 'gosu']) {
      const result = await commandExists(c, tool);
      assert.equal(
        result.exitCode,
        0,
        `docs/breaking-changes/2026-12-16-node-nginx-slim-base.md: ${tool} stays in the slim-base node-nginx build; expected "command -v ${tool}" to succeed, got exit code ${result.exitCode}`,
      );
    }
  } finally {
    await remove(c);
  }
});

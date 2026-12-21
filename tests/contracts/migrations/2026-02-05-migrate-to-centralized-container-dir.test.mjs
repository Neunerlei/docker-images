// Builds: nginx
// Guide: docs/migration/2026-02-05-migrate-to-centralized-container-dir.md
// Tests: a legacy mount path aborts the boot with the documented migration instructions

// Migration contract for the centralized container directory (2026-02-05).
//
// Documentation promises (docs/migration/2026-02-05-migrate-to-centralized-
// container-dir.md, "What Changed" and "Before (v1)"; the nginx build's
// "Migration from Legacy Mount Points" section of docs/nginx.md):
// - Before v2, customizations were mounted at legacy paths directly — the
//   guide's example names `/etc/ssl/certs` ("Special Case for SSL
//   Certificates": `./docker/certs:/etc/ssl/certs`).
// - Those mounts would silently no longer be read. A boot with such a mount
//   aborts instead, with exit code 1 and migration instructions (04-04:
//   "It must never silently ignore the mount").
//
// The consumer setup is the guide's case: a bind mount at the legacy path
// `/etc/ssl/certs`. The mounted directory is one the suite created under its
// temporary directory — the empty directory of a createConsumerSetup() call
// (04-02 "Hermetic inputs" rule 3: the only bind mounts are directories the
// suite created under its temporary directory; the directory carries no
// checkout content).
//
// Literal phrases not stated by the documentation (found in the source, as
// the rules allow): the abort prints the detected legacy path as
// `./docker/...:/etc/ssl/certs` in its instructions block. It is asserted so
// the failure names the right mount, not just any abort.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { runAttached } from '../../lib/containers.mjs';
import { createConsumerSetup } from '../../lib/consumer-setup.mjs';

const ABORT_PHRASE = '❌ [ERROR] Detected legacy mount paths. These are no longer supported.';
const GUIDE_URL = 'https://github.com/Neunerlei/docker-images/blob/main/docs/migration/2026-02-05-migrate-to-centralized-container-dir.md';

test('a legacy mount path aborts the boot with the documented migration instructions', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The suite-created directory the guide's `./docker/certs` volume stands in
  // for: a bind mount of it at the legacy path is the case the guide names.
  const mountSource = createConsumerSetup({ files: {} });
  const run = await runAttached({
    image,
    name: 'legacy-mount-abort',
    cmd: ['true'],
    mounts: [{ type: 'bind', source: mountSource.dir, target: '/etc/ssl/certs' }],
  });
  assert.equal(
    run.exitCode,
    1,
    'migration guide 2026-02-05-migrate-to-centralized-container-dir.md: a boot with a legacy mount path aborts with exit code 1 (it must never silently ignore the mount); expected exit code 1, got '
      + run.exitCode,
  );
  assert.ok(
    run.stdout.includes(ABORT_PHRASE),
    [
      'migration guide 2026-02-05-migrate-to-centralized-container-dir.md: the abort names the detected legacy mount paths.',
      `expected the phrase ${JSON.stringify(ABORT_PHRASE)} in the boot log, got:\n${run.stdout.slice(0, 2000)}`,
    ].join(' '),
  );
  assert.ok(
    run.stdout.includes(':/etc/ssl/certs'),
    [
      'migration guide 2026-02-05-migrate-to-centralized-container-dir.md: the abort instructions name the detected legacy path /etc/ssl/certs (the case the guide names).',
      `expected "/etc/ssl/certs" in the instructions block, got:\n${run.stdout.slice(0, 2000)}`,
    ].join(' '),
  );
  // The Migration guide line contains no warning marker, so it is asserted
  // outside the warning set with a plain substring (04-03-contracts.md).
  assert.ok(
    run.stdout.includes(GUIDE_URL),
    [
      'migration guide 2026-02-05-migrate-to-centralized-container-dir.md: the abort points at the migration guide URL.',
      `expected ${JSON.stringify(GUIDE_URL)} in the boot log, got:\n${run.stdout.slice(0, 2000)}`,
    ].join(' '),
  );
});

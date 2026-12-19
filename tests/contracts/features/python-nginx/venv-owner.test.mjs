// Builds: python-nginx
// Spec: docs/python-nginx.md › "Installing Custom Dependencies"
// Spec: docs/nginx.md › "Configuration via Environment Variables" › row USER_OWNED_DIRECTORIES
// Tests: the virtual environment at /opt/venv belongs to www-data

// Feature contract for the ownership of the virtual environment
// (coverage-check row 16; per-image because /opt/venv is the python-nginx
// runtime's venv).
//
// Documentation promise (docs/python-nginx.md › "Installing Custom
// Dependencies"): "`pip` always runs as `www-data` (the venv belongs to it),
// so the install needs no `gosu`." The venv at /opt/venv belongs to www-data,
// so a pip install into it needs no user remapping.
//
// The consumer setup ships the case this protects against: a later build step
// hands the tree to another owner (`RUN chown -R root:root /opt/venv`).
// docs/nginx.md › "Configuration via Environment Variables" › row
// USER_OWNED_DIRECTORIES states the registry semantics: directories that
// should belong to `www-data` are created when missing and get their
// ownership fixed at boot. The venv is one of those directories, so the
// booted container shows it owned by www-data again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { buildConsumerImage } from '../../../lib/image-build.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

function suiteLabel() {
  return process.env.NL_TEST_LABEL || 'local';
}

test('the virtual environment at /opt/venv belongs to www-data', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  // The consumer image: a later RUN step takes the venv away from www-data
  // (root:root). The first stage is FROM the image under test, as every
  // consumer image of the suite.
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'venv-owner',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      'RUN chown -R root:root /opt/venv',
      '',
    ].join('\n'),
  });
  const c = await startDetached({ image: consumer, name: 'venv-owner' });
  try {
    await waitUntilReady(c);

    const owner = await exec(c, ['bash', '-c', 'stat -c "%U:%G" /opt/venv']);
    assert.equal(
      owner.stdout.trim(),
      'www-data:www-data',
      [
        'docs/python-nginx.md › "Installing Custom Dependencies": the venv belongs to www-data ("pip always runs as www-data (the venv belongs to it)"); docs/nginx.md › "Configuration via Environment Variables" › row USER_OWNED_DIRECTORIES: directories that should belong to www-data are created when missing and get their ownership fixed at boot — so /opt/venv belongs to www-data even when a later build step changed it.',
        `expected /opt/venv to be owned by "www-data:www-data", got:\n${owner.stdout.trim()}${owner.stderr.trim() === '' ? '' : ` (stderr: ${owner.stderr.trim()})`}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

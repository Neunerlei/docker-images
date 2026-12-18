// Builds: php-nginx
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"
// Tests: an env-file MAX_UPLOAD_SIZE reaches the PHP upload limits

// Feature contract for the php-nginx half of the env-file pipeline change
// (area 3.2). docs/migration/2026-11-17-environment-pipeline.md › "Behavior
// Changes on Rebuild": values from `/container/custom/env/*.env` now really
// take effect for "`MAX_UPLOAD_SIZE` → `MAX_UPLOAD_SIZE_BYTES`,
// `NGINX_CLIENT_MAX_BODY_SIZE`, `PHP_UPLOAD_MAX_FILESIZE`, `PHP_POST_MAX_SIZE`
// (upload limits now follow an env-file `MAX_UPLOAD_SIZE=500M`)". The
// MAX_UPLOAD_SIZE_BYTES and NGINX_CLIENT_MAX_BODY_SIZE half of that sentence
// is proven once on the reference image (features/common/env-files.test.mjs);
// this contract proves the PHP-specific variables, the documented difference
// of the php-nginx build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

test('an env-file MAX_UPLOAD_SIZE reaches the PHP upload limits', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: { 'env/10-upload.env': 'MAX_UPLOAD_SIZE=500M\n' },
    env: {},
  });
  const c = await startDetached({ image, name: 'env-files-upload', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);

    const uploadMax = await exec(c, ['bash', '-c', 'printenv PHP_UPLOAD_MAX_FILESIZE || true']);
    assert.equal(
      uploadMax.stdout.trim(),
      '500M',
      'docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild": an env-file MAX_UPLOAD_SIZE=500M reaches PHP_UPLOAD_MAX_FILESIZE; expected "500M", got:\n'
        + JSON.stringify(uploadMax.stdout.trim()),
    );
    const postMax = await exec(c, ['bash', '-c', 'printenv PHP_POST_MAX_SIZE || true']);
    assert.equal(
      postMax.stdout.trim(),
      '500M',
      'docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild": an env-file MAX_UPLOAD_SIZE=500M reaches PHP_POST_MAX_SIZE; expected "500M", got:\n'
        + JSON.stringify(postMax.stdout.trim()),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

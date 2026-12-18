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
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

// Boot readiness values are per contract and generous (04-02, "Waiting").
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

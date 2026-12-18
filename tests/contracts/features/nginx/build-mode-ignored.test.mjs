// Builds: nginx
// Spec: docs/nginx.md › "Build Mode"
// Spec: docs/common.md › "Container Modes"
// Tests: the nginx image ignores build mode and stays bootable after init-build-env

// Feature contract for the nginx build-mode exception (area 3.9, task 3.9.2).
//
// Documentation promises:
// - docs/nginx.md › "Build Mode": "This image ignores the build mode. Its
//   first configuration step overwrites CONTAINER_MODE with proxy or static
//   before anything else runs — there is no build-time-only configuration for
//   a pure proxy/static image, so a RUN init-build-env in a Dockerfile
//   performs an ordinary bootstrap pass instead of entering build mode."
// - docs/common.md › "Container Modes": "One exception: the nginx image
//   ignores the build mode." (and the mode table: the nginx image is proxy or
//   static, never build.)
//
// The observable: a consumer image built with a plain RUN init-build-env
// (which, on a runtime image, would write the build-mode marker and make the
// image refuse to boot) stays bootable here, the boot reaches the documented
// readiness (every program RUNNING, HTTP answers with the static-mode
// default response), and the mode is static — not build. No build-mode
// refusal error appears anywhere. The consumer is a single-stage image: the
// init-build-env run is part of the bootable image itself, which is the
// documented behavior under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { buildConsumerImage } from '../../../lib/image-build.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

function suiteLabel() {
  return process.env.NL_TEST_LABEL || 'local';
}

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
    const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    return http.exitCode === 0 && /^\d{3}$/.test(http.stdout.trim());
  }, { deadlineMs: BOOT_DEADLINE_MS, intervalMs: BOOT_INTERVAL_MS });
}

test('the nginx image ignores build mode and stays bootable after init-build-env', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-ignored',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      'RUN init-build-env',
      '',
    ].join('\n'),
  });
  const c = await startDetached({ image: consumer, name: 'build-mode-ignored' });
  try {
    await waitUntilReady(c);

    const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    assert.equal(
      http.stdout.trim(),
      '200',
      [
        'docs/nginx.md › "Build Mode": init-build-env performs an ordinary bootstrap pass on the nginx image and the image stays bootable.',
        `expected the static-mode server to answer (HTTP 200), got "${http.stdout.trim()}" (curl exit code ${http.exitCode})`,
      ].join(' '),
    );

    const mode = await exec(c, ['bash', '-c', 'printenv CONTAINER_MODE']);
    assert.equal(
      mode.stdout.trim(),
      'static',
      [
        'docs/nginx.md › "Build Mode" / docs/common.md › "Container Modes": the nginx image overwrites CONTAINER_MODE with proxy or static before anything else runs — the mode is never build.',
        `expected CONTAINER_MODE "static" (no PROXY_* variables configured), got: ${JSON.stringify(mode.stdout.trim())}`,
      ].join(' '),
    );

    // No build-mode refusal and no other warning is promised: the warning set
    // (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

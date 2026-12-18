// Builds: php-nginx
// Spec: docs/breaking-changes/2026-12-16-php-nginx-without-webp-tools.md
// Tests: the webp command-line tools are gone and gd keeps its webp support

// Breaking-change contract for "php-nginx Without the WebP Command-Line
// Tools" (2026-12-16). The documented new state is checked with `command -v`
// and one `php -r` check through `docker exec`; no promised warning (04-04).
//
// Documentation promises (docs/breaking-changes/2026-12-16-php-nginx-without-
// webp-tools.md):
// - Gone: the WebP command-line tools cwebp, dwebp, gif2webp, img2webp,
//   vwebp, webpmux, webpinfo, anim_diff and anim_dump (nine tools).
// - "gd keeps its WebP support: the headers and libraries the extension is
//   compiled against (libwebp-dev) are still installed" — the documented,
//   checkable marker is the gd function imagewebp.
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

test('the webp command-line tools are gone and gd keeps its webp support', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'php-webp-tools' });
  try {
    await waitUntilReady(c);

    // The nine tools of Debian's webp package are absent ("What Changed").
    for (const tool of ['cwebp', 'dwebp', 'gif2webp', 'img2webp', 'vwebp', 'webpmux', 'webpinfo', 'anim_diff', 'anim_dump']) {
      const result = await exec(c, ['bash', '-c', `command -v ${tool}`]);
      assert.notEqual(
        result.exitCode,
        0,
        `docs/breaking-changes/2026-12-16-php-nginx-without-webp-tools.md: the webp command-line tool ${tool} is absent from the php-nginx build; expected "command -v ${tool}" to fail, got exit code ${result.exitCode} with stdout:\n${result.stdout.trim()}`,
      );
    }

    // gd keeps its WebP support — the documented, checkable marker is the
    // imagewebp function of the gd extension.
    const gd = await exec(c, ['php', '-r', 'exit(function_exists("imagewebp") ? 0 : 1);']);
    assert.equal(
      gd.exitCode,
      0,
      'docs/breaking-changes/2026-12-16-php-nginx-without-webp-tools.md: gd keeps its WebP support (the imagewebp function exists); expected the php -r check to exit 0, got '
        + gd.exitCode,
    );
  } finally {
    await remove(c);
  }
});

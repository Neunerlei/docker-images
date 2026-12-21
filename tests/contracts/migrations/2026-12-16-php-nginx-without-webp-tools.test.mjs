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
import { waitUntilReady } from '../../lib/boot.mjs';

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

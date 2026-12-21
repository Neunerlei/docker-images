// Builds: php-nginx
// Spec: docs/common.md › "The www-data Home Directory"
// Tests: the HOME of the php-fpm workers is the www-data home of the passwd entry

// Feature contract for the HOME of the php-fpm workers (area 3.7-adjacent,
// coverage-check row 15; per-image because php-fpm is the php-nginx runtime).
//
// Documentation promises (docs/common.md › "The www-data Home Directory"):
// - "Every process running as `www-data` (supervisor services with
//   `user=www-data`, `gosu` worker commands, wrapped CLIs like
//   `pip`/`npm`/`composer`, FPM workers) gets the writable home
//   **`/container/work/www-data-home`**".
// - "Processes launched via `gosu` (and php-fpm workers) derive `HOME` from
//   the www-data passwd entry automatically and need nothing." The HOME a
//   php-fpm worker sees is therefore the home field of the www-data passwd
//   entry, and that field names the documented home.
//
// The probe: a PHP file in the document root (/var/www/html/public, the
// documented NGINX_DOC_ROOT default) that reports getenv('HOME') through a
// response header, requested with curl inside the container (the probe style
// of features/php-nginx/fpm-ping.test.mjs; the response-header dump of curl
// -D - is the shared collect pattern). The passwd entry is read with
// getent inside the container.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

const WWW_DATA_HOME = '/container/work/www-data-home';
// The response header the probe reports getenv('HOME') through.
const HOME_HEADER = 'X-Nl-Test-Home: ' + WWW_DATA_HOME;

// The probe file: served by php-fpm through NGINX, it answers with one
// response header carrying the HOME the worker process sees.
const PROBE_PHP = "<?php\nheader('X-Nl-Test-Home: ' . getenv('HOME'));\n";

test('the HOME of the php-fpm workers is the www-data home of the passwd entry', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: { '/var/www/html/public/nl-home-probe.php': PROBE_PHP },
    env: {},
  });
  const c = await startDetached({
    image,
    name: 'fpm-home',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    // The mechanism the documentation names: the home field of the www-data
    // passwd entry.
    const passwdHome = await exec(c, ['bash', '-c', 'getent passwd www-data | cut -d: -f6']);
    assert.equal(
      passwdHome.stdout.trim(),
      WWW_DATA_HOME,
      [
        'docs/common.md › "The www-data Home Directory": php-fpm workers derive HOME from the www-data passwd entry — its home field is the documented home.',
        `expected the passwd entry home field ${JSON.stringify(WWW_DATA_HOME)}, got:\n${passwdHome.stdout.trim()}`,
      ].join(' '),
    );

    // The observable: the HOME a php-fpm worker process sees, reported by the
    // PHP probe through the response header.
    const headers = await exec(c, ['curl', '-s', '-D', '-', '-o', '/dev/null', 'http://127.0.0.1/nl-home-probe.php']);
    assert.equal(
      headers.exitCode,
      0,
      'docs/common.md › "The www-data Home Directory": the PHP probe is served by php-fpm; expected curl to succeed (exit 0), got '
        + headers.exitCode + (headers.stderr.trim() === '' ? '' : ` (stderr: ${headers.stderr.trim()})`),
    );
    assert.ok(
      headers.stdout.includes(HOME_HEADER),
      [
        'docs/common.md › "The www-data Home Directory": FPM workers are named in the list of processes that get the writable home /container/work/www-data-home, derived from the www-data passwd entry.',
        `expected the response header ${JSON.stringify(HOME_HEADER)} from the php-fpm probe, got:\n${headers.stdout.slice(0, 2000)}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

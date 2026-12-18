// Builds: nginx
// Spec: docs/nginx.md › "Static Mode In-Depth"
// Spec: docs/nginx.md › "Configuration via Environment Variables" › row NGINX_TRY_FILES
// Spec: docs/nginx.md › "Default index.html"
// Tests: static mode serves NGINX_DOC_ROOT with the default try_files

// Feature contracts for the nginx static mode.
//
// Documentation promises:
// - docs/nginx.md › "Static Mode In-Depth": without PROXY_* variables the image
//   runs as a web server for static files; NGINX_DOC_ROOT defaults to
//   /var/www/html/public.
// - docs/nginx.md › "Default index.html": static files are served from
//   /var/www/html/public — "Simply override this file with your own content by
//   mounting your static files to that path."
// - docs/nginx.md › "Configuration via Environment Variables" (row
//   NGINX_TRY_FILES): the default try_files directive is
//   "$uri $uri/ /index.html /index.htm =404" (the =404 fall-through is part of
//   the documented default).
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

// Boot readiness values are per contract and generous (04-02, "Waiting"):
// the deadline is a timeout, not an expectation; no test asserts durations.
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
    const table = programs(status.stdout);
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

/** The status code of one path, probed with curl inside the container. */
async function httpStatus(c, requestPath) {
  const result = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', `http://127.0.0.1${requestPath}`]);
  return { code: result.stdout.trim(), stderr: result.stderr };
}

/** The response body of one path, probed with curl inside the container. */
async function httpBody(c, requestPath) {
  const result = await exec(c, ['curl', '-s', `http://127.0.0.1${requestPath}`]);
  return result.stdout;
}

/** The full running nginx configuration, one string (nginx -T, merged output). */
async function renderedNginxConfig(c) {
  return exec(c, ['bash', '-c', 'nginx -T 2>&1']);
}

function programs(statusOutput) {
  return statusOutput.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

test('static mode serves NGINX_DOC_ROOT with the default try_files', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // A static file at the documented document root (the consumer's static
  // files mounted to /var/www/html/public, per "Default index.html").
  const setup = createConsumerSetup({
    files: { '/var/www/html/public/nl-static-probe.txt': 'nl-static-content\n' },
    env: {},
  });
  const c = await startDetached({
    image,
    name: 'static-mode-doc-root',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const code = await httpStatus(c, '/nl-static-probe.txt');
    assert.equal(
      code.code,
      '200',
      [
        'docs/nginx.md › "Static Mode In-Depth" / "Default index.html": static mode serves NGINX_DOC_ROOT (/var/www/html/public).',
        `expected HTTP 200 for /nl-static-probe.txt, got "${code.code}"${code.stderr.trim() === '' ? '' : ` (curl stderr: ${code.stderr.trim()})`}`,
      ].join(' '),
    );
    const body = await httpBody(c, '/nl-static-probe.txt');
    assert.ok(
      body.includes('nl-static-content'),
      [
        'docs/nginx.md › "Default index.html": the consumer\'s own static file is served from the document root.',
        'expected the content "nl-static-content" in the response body, got:',
        body.trim() === '' ? '(empty body)' : body.slice(0, 2000),
      ].join(' '),
    );

    const config = await renderedNginxConfig(c);
    assert.equal(
      config.exitCode,
      0,
      'docs/nginx.md › "Static Mode In-Depth": the rendered nginx configuration loads (nginx -T); expected exit code 0, got ' + config.exitCode,
    );
    assert.ok(
      config.stdout.includes('root /var/www/html/public;'),
      [
        'docs/nginx.md › "Static Mode In-Depth": NGINX_DOC_ROOT defaults to /var/www/html/public and is the document root of the static server.',
        'expected "root /var/www/html/public;" in the nginx -T dump, got:\n' + config.stdout.slice(0, 2000),
      ].join(' '),
    );
    assert.ok(
      config.stdout.includes('try_files $uri $uri/ /index.html /index.htm =404;'),
      [
        'docs/nginx.md › "Configuration via Environment Variables" (row NGINX_TRY_FILES): the default try_files directive is "$uri $uri/ /index.html /index.htm =404".',
        'expected the default try_files directive in the nginx -T dump, got:\n' + config.stdout.slice(0, 2000),
      ].join(' '),
    );

    // No documentation promise announces a warning for a static-mode boot
    // without consumer configuration: the warning set (04-03-contracts.md) is
    // empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

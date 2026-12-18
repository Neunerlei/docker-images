// Builds: nginx
// Spec: docs/common.md › "Custom Error Pages"
// Tests: errorPage.html and errorPage.json replace the built-in error pages with substituted variables
// Tests: a dead upstream answers the custom 502 error page

// Feature contract for the custom error pages.
//
// Documentation promises (docs/common.md › "Custom Error Pages"):
// - "Place errorPage.html and/or errorPage.json in nginx/ to replace the
//   built-in error pages for 400, 401, 403, 404, 500, 502, 503, 504."
// - "The templates support variable substitution including ${ERROR_CODE},
//   ${ERROR_TITLE} and ${ERROR_DESCRIPTION}" — the documented example also
//   substitutes ${ENVIRONMENT}.
//
// The rendered error files land in /var/www/errors as <code>.html and
// <code>.json (the docs state the replacement but not the path — the path is
// read from the source, as the rules allow). The replacement is proven two
// ways: the rendered files carry the custom content with the substituted
// variables, and a live request is answered with the custom page.
//
// The statuses are triggered with requests only (no fixed sleep, no retry):
// a missing file answers 404 in static mode, and a dead upstream at
// 127.0.0.1 with the closed port 9 answers 502 in proxy mode (hermetic
// inputs rule 4 — a loopback address with a closed port, never a hostname).
// The error title and description strings of one code are literals the
// documentation does not state (read from the source, as the rules allow).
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

/** HTTP body probe inside the container, returning status code and body. */
function httpGet(c, url) {
  return exec(c, ['bash', '-c', `curl -s -w '\\n%{http_code}' ${url}`]);
}

function bodyOf(probe) {
  const trimmed = probe.stdout.trimEnd();
  const match = /\n(\d{3})$/.exec(trimmed);
  return match === null ? { status: null, body: trimmed } : { status: match[1], body: trimmed.slice(0, match.index) };
}

// The error pages are rendered for 400, 401, 403, 404, 500, 502, 503, 504 —
// the substitution values are read from the source (the docs name the
// variables, not the per-code strings).
const ERROR_ROOT = '/var/www/errors';
const ERROR_TITLES = {
  404: '404 Not Found',
  502: '502 Bad Gateway',
};
const ERROR_DESCRIPTIONS = {
  404: 'The requested resource could not be found on this server.',
  502: 'The server received an invalid response from the upstream server.',
};

function errorPageFiles() {
  return {
    'nginx/errorPage.html': [
      '<h1>nl-test ${ERROR_CODE}</h1>',
      '<p>${ERROR_TITLE}</p>',
      '<p>${ERROR_DESCRIPTION}</p>',
      '<p>Environment: ${ENVIRONMENT}</p>',
      '',
    ].join('\n'),
    'nginx/errorPage.json': [
      '{ "nl-test": true, "code": "${ERROR_CODE}", "title": "${ERROR_TITLE}", "description": "${ERROR_DESCRIPTION}" }',
      '',
    ].join('\n'),
  };
}

test('errorPage.html and errorPage.json replace the built-in error pages with substituted variables', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // NGINX_TRY_FILES is a documented variable (docs/nginx.md › "Configuration
  // via Environment Variables" › row NGINX_TRY_FILES); the default
  // `$uri $uri/ /index.html /index.htm =404` falls back to index.html and
  // answers a missing file with 200. The `$uri =404` setup is the documented
  // way to make a missing file answer 404 — the status whose error page this
  // contract triggers.
  const setup = createConsumerSetup({
    files: errorPageFiles(),
    env: { ENVIRONMENT: 'production', NGINX_TRY_FILES: '$uri =404' },
  });
  const c = await startDetached({
    image,
    name: 'error-pages-404',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    // The missing file answers 404 with the custom page.
    const probe = bodyOf(await httpGet(c, 'http://127.0.0.1/no-such-file.txt'));
    assert.equal(
      probe.status,
      '404',
      'docs/common.md › "Custom Error Pages": the custom pages replace the built-in error pages; '
        + `expected HTTP 404 for a missing file, got ${JSON.stringify(probe.status)}`,
    );
    assert.match(
      probe.body,
      /^<h1>nl-test 404<\/h1>$/m,
      'docs/common.md › "Custom Error Pages": ${ERROR_CODE} substitutes in errorPage.html; '
        + `expected "<h1>nl-test 404</h1>" in the response body, got:\n${probe.body.slice(0, 1000)}`,
    );
    assert.match(
      probe.body,
      /^<p>404 Not Found<\/p>$/m,
      'docs/common.md › "Custom Error Pages": ${ERROR_TITLE} substitutes in errorPage.html; '
        + `expected the 404 title in the response body, got:\n${probe.body.slice(0, 1000)}`,
    );
    assert.match(
      probe.body,
      /^<p>The requested resource could not be found on this server\.<\/p>$/m,
      'docs/common.md › "Custom Error Pages": ${ERROR_DESCRIPTION} substitutes in errorPage.html; '
        + `expected the 404 description in the response body, got:\n${probe.body.slice(0, 1000)}`,
    );
    assert.match(
      probe.body,
      /^<p>Environment: production<\/p>$/m,
      'docs/common.md › "Custom Error Pages": the documented example substitutes ${ENVIRONMENT} as well; '
        + `expected "Environment: production" in the response body, got:\n${probe.body.slice(0, 1000)}`,
    );

    // Both files are rendered with the substitutions — errorPage.json too.
    const renderedJson = await exec(c, ['cat', `${ERROR_ROOT}/404.json`]);
    assert.match(
      renderedJson.stdout,
      /\{ "nl-test": true, "code": "404", "title": "404 Not Found", "description": "The requested resource could not be found on this server\." \}/,
      'docs/common.md › "Custom Error Pages": errorPage.json replaces the built-in error page with the substituted '
        + `variables; expected the substituted JSON at ${ERROR_ROOT}/404.json, got:\n${renderedJson.stdout.slice(0, 1000)}`,
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a dead upstream answers the custom 502 error page', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // Proxy mode with a dead upstream: 127.0.0.1 on the closed port 9 (hermetic
  // inputs rule 4). The proxied request fails upstream and answers the custom
  // 502 page.
  const setup = createConsumerSetup({
    files: errorPageFiles(),
    env: { PROXY_API_CONTAINER: '127.0.0.1', PROXY_API_PORT: '9', PROXY_API_PATH: '/api' },
  });
  const c = await startDetached({
    image,
    name: 'error-pages-502',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    const probe = bodyOf(await httpGet(c, 'http://127.0.0.1/api'));
    assert.equal(
      probe.status,
      '502',
      'docs/common.md › "Custom Error Pages": a dead upstream answers 502 through the custom error page; '
        + `expected HTTP 502, got ${JSON.stringify(probe.status)}`,
    );
    assert.match(
      probe.body,
      /^<h1>nl-test 502<\/h1>$/m,
      'docs/common.md › "Custom Error Pages": the custom page replaces the built-in 502 page; '
        + `expected "<h1>nl-test 502</h1>" in the response body, got:\n${probe.body.slice(0, 1000)}`,
    );
    assert.match(
      probe.body,
      /^<p>502 Bad Gateway<\/p>$/m,
      'docs/common.md › "Custom Error Pages": ${ERROR_TITLE} substitutes for the 502 as well; '
        + `expected the 502 title in the response body, got:\n${probe.body.slice(0, 1000)}`,
    );
    assert.match(
      probe.body,
      /^<p>The server received an invalid response from the upstream server\.<\/p>$/m,
      'docs/common.md › "Custom Error Pages": ${ERROR_DESCRIPTION} substitutes for the 502 as well; '
        + `expected the 502 description in the response body, got:\n${probe.body.slice(0, 1000)}`,
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

// Builds: nginx
// Spec: docs/common.md › "HTTP vs. HTTPS"
// Tests: gateway termination speaks plain http internally without a redirect

// Feature contract for TLS terminated at an outer gateway.
//
// Documentation promises (docs/common.md › "HTTP vs. HTTPS"):
// - "Terminated at an outer gateway (recommended for production): set
//   DOCKER_PROJECT_PROTOCOL=https **and** DOCKER_SERVICE_PROTOCOL=http → the
//   container speaks plain HTTP internally but knows the public side is
//   secure."
// - "DOCKER_SERVICE_PROTOCOL defines how an outer proxy talks to this
//   container. It defaults to DOCKER_PROJECT_PROTOCOL — set it to http when
//   TLS is terminated in front of the container."
//
// The observable: with the project protocol https and the service protocol
// http, the container answers plain HTTP on its standard port with the
// documented default response — no 80→443 redirect, and no TLS listener. The
// negative promise (no TLS listener) is proven with a failing https probe:
// curl cannot speak TLS to a plain HTTP port.
//
// The HTTP probes run inside the container with docker exec against
// localhost (hermetic inputs rule 6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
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

/** HTTP probes run inside the container with docker exec, against localhost. */
function httpStatus(c, url) {
  return exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', url]);
}

function httpBody(c, url) {
  return exec(c, ['curl', '-s', url]);
}

test('gateway termination speaks plain http internally without a redirect', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const c = await startDetached({
    image,
    name: 'tls-gateway-plain-http',
    env: {
      DOCKER_PROJECT_PROTOCOL: 'https',
      DOCKER_SERVICE_PROTOCOL: 'http',
    },
  });
  try {
    await waitUntilReady(c);

    // Plain HTTP on the standard port — with the documented default response,
    // not the 80→443 redirect of the direct-https mode.
    const status = await httpStatus(c, 'http://127.0.0.1/');
    assert.equal(
      status.stdout.trim(),
      '200',
      'docs/common.md › "HTTP vs. HTTPS": with DOCKER_PROJECT_PROTOCOL=https and DOCKER_SERVICE_PROTOCOL=http the '
        + `container speaks plain HTTP internally; expected HTTP 200 on http://127.0.0.1/, got ${JSON.stringify(status.stdout.trim())} (curl exit code ${status.exitCode}${status.stderr.trim() === '' ? '' : `, stderr: ${status.stderr.trim()}`})`,
    );
    const body = await httpBody(c, 'http://127.0.0.1/');
    assert.ok(
      body.stdout.includes('<title>NGINX</title>'),
      [
        'docs/common.md › "HTTP vs. HTTPS": the plain HTTP listener serves the image\'s documented default response '
          + '(no redirect to https).',
        `expected the default page marker "<title>NGINX</title>" in the response body, got:\n${body.stdout.slice(0, 1000)}`,
      ].join(' '),
    );

    // No TLS listener: the outer gateway terminates TLS, the container itself
    // does not speak it. The https probe cannot connect — a negative promise;
    // curl's %{http_code} then prints its 000 no-response marker.
    const tls = await httpStatus(c, 'https://127.0.0.1/');
    assert.notEqual(
      tls.exitCode,
      0,
      'docs/common.md › "HTTP vs. HTTPS": with DOCKER_SERVICE_PROTOCOL=http the container does not terminate TLS '
        + `itself — the https probe must fail; expected a failing curl, got exit code ${tls.exitCode} with status ${JSON.stringify(tls.stdout.trim())}`,
    );
    assert.equal(
      tls.stdout.trim(),
      '000',
      'docs/common.md › "HTTP vs. HTTPS": the container speaks plain HTTP internally — no TLS answer is expected on '
        + `https://127.0.0.1/; expected curl's 000 no-response marker, got ${JSON.stringify(tls.stdout.trim())}`,
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

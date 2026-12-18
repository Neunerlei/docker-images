// Builds: nginx
// Spec: docs/common.md › "HTTP vs. HTTPS"
// Spec: docs/common.md › "SSL Certificates"
// Tests: direct https serves the mounted certificates on port 443 and redirects port 80 to https
// Tests: https without certificates generates self-signed certificates with a warning

// Feature contract for direct TLS termination (DOCKER_PROJECT_PROTOCOL=https,
// the service protocol defaulting to it).
//
// Documentation promises:
// - docs/common.md › "HTTP vs. HTTPS": "Direct HTTPS: set
//   DOCKER_PROJECT_PROTOCOL=https → NGINX listens on 443 and redirects
//   80→443."
// - docs/common.md › "SSL Certificates": "Place cert.pem and key.pem in
//   certs/. When DOCKER_SERVICE_PROTOCOL="https", NGINX uses them … If none
//   are found, self-signed certificates are generated with a warning —
//   development only."
//
// The certificates are declared consumer files (certs/cert.pem +
// certs/key.pem of a consumer setup); the pair below is a fixed throwaway
// test credential generated once for this suite (CN=nl-test-tls-direct) and
// embedded as code, so the input is deterministic. The served certificate is
// asserted with openssl s_client inside the container: the certificate nginx
// serves on 443 carries the test credential's subject — the mounted pair is
// what NGINX uses.
//
// The HTTP probes run inside the container with docker exec against
// localhost (hermetic inputs rule 6); the https probes use curl -k because
// the certificates are not from a public authority. The warning of the
// self-signed boot is the documented phrase of docs/common.md › "SSL
// Certificates"; its literal wording is read from the source, as the rules
// allow.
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

/** The status line and every response header of an HTTP answer (curl -D -). */
function httpHeaders(c, url) {
  return exec(c, ['curl', '-s', '-D', '-', '-o', '/dev/null', url]);
}

function statusCodeOf(headersDump) {
  const match = /^HTTP\/[\d.]+ (\d{3})/m.exec(headersDump);
  return match === null ? null : match[1];
}

const WARNING_SELF_SIGNED = 'WARNING: No custom SSL certificates found in /container/custom/certs. Generating self-signed certificates.';

// Fixed throwaway test credential (EC P-256, self-signed, CN=nl-test-tls-direct),
// generated once for this suite and embedded so the input is deterministic.
const CERT_PEM = [
  '-----BEGIN CERTIFICATE-----',
  'MIIBsjCCAVmgAwIBAgIUFq27a0Sb26IAHF6fnEIKZ6+m1HkwCgYIKoZIzj0EAwIw',
  'LzEbMBkGA1UEAwwSbmwtdGVzdC10bHMtZGlyZWN0MRAwDgYDVQQKDAdOTCBUZXN0',
  'MB4XDTI2MTIxODE4MDUyMFoXDTM2MTIxNTE4MDUyMFowLzEbMBkGA1UEAwwSbmwt',
  'dGVzdC10bHMtZGlyZWN0MRAwDgYDVQQKDAdOTCBUZXN0MFkwEwYHKoZIzj0CAQYI',
  'KoZIzj0DAQcDQgAEQ1PZpUOlzqc/b6HH/LGs3e1SAweauhYMYZoE9uwcmyOcRqPX',
  'JYfWhnspX7URcc+2sMBKSAx7bzD28aWkm6cDd6NTMFEwHQYDVR0OBBYEFIDY2qRU',
  'FsvJtNPCj8UfzpK4hPHvMB8GA1UdIwQYMBaAFIDY2qRUFsvJtNPCj8UfzpK4hPHv',
  'MA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDRwAwRAIgXpIQaIaFiVpZc/kt',
  'T6/hnEiKhv8fxn4tc+9noeDD2ScCIFyPeNhu4aiGfYpOy35JojOsIKD2NQh18UxK',
  '2iiH9t8s',
  '-----END CERTIFICATE-----',
  '',
].join('\n');
const KEY_PEM = [
  '-----BEGIN EC PRIVATE KEY-----',
  'MHcCAQEEIPpJ5HIMzjcxxowG/M1JzH2dDm/VwfkiIO+CxDnTK6rFoAoGCCqGSM49',
  'AwEHoUQDQgAEQ1PZpUOlzqc/b6HH/LGs3e1SAweauhYMYZoE9uwcmyOcRqPXJYfW',
  'hnspX7URcc+2sMBKSAx7bzD28aWkm6cDdw==',
  '-----END EC PRIVATE KEY-----',
  '',
].join('\n');
const CERT_SUBJECT_MARKER = 'nl-test-tls-direct';

test('direct https serves the mounted certificates on port 443 and redirects port 80 to https', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The consumer setup ships the certificate pair the docs name
  // (certs/cert.pem + certs/key.pem in /container/custom).
  const setup = createConsumerSetup({
    files: {
      'certs/cert.pem': CERT_PEM,
      'certs/key.pem': KEY_PEM,
    },
    env: { DOCKER_PROJECT_PROTOCOL: 'https' },
  });
  const c = await startDetached({
    image,
    name: 'tls-direct-certs',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    // NGINX listens on 443 and serves the default page over TLS.
    const tlsStatus = await exec(c, ['curl', '-k', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'https://127.0.0.1/']);
    assert.equal(
      tlsStatus.stdout.trim(),
      '200',
      'docs/common.md › "HTTP vs. HTTPS": with DOCKER_PROJECT_PROTOCOL=https NGINX listens on 443; '
        + `expected HTTP 200 on https://127.0.0.1/, got ${JSON.stringify(tlsStatus.stdout.trim())} (curl exit code ${tlsStatus.exitCode}${tlsStatus.stderr.trim() === '' ? '' : `, stderr: ${tlsStatus.stderr.trim()}`})`,
    );
    const tlsBody = await exec(c, ['curl', '-k', '-s', 'https://127.0.0.1/']);
    assert.ok(
      tlsBody.stdout.includes('<title>NGINX</title>'),
      [
        'docs/common.md › "HTTP vs. HTTPS": the 443 listener serves the image\'s documented default response.',
        `expected the default page marker "<title>NGINX</title>" in the response body, got:\n${tlsBody.stdout.slice(0, 1000)}`,
      ].join(' '),
    );

    // The served certificate is the mounted pair: its subject carries the
    // test credential's name (openssl s_client, inside the container).
    const served = await exec(c, [
      'bash', '-c',
      'echo | openssl s_client -connect 127.0.0.1:443 2>/dev/null | openssl x509 -noout -subject',
    ]);
    assert.ok(
      served.stdout.includes(CERT_SUBJECT_MARKER),
      [
        'docs/common.md › "SSL Certificates": place cert.pem and key.pem in certs/ — NGINX uses them.',
        `expected the mounted certificate's subject (${CERT_SUBJECT_MARKER}) in the served certificate, got:\n${served.stdout.slice(0, 1000)}`,
      ].join(' '),
    );

    // The redirect from port 80: a second probe, answering 301 to the https URL.
    const redirect = await httpHeaders(c, 'http://127.0.0.1/');
    assert.equal(
      statusCodeOf(redirect.stdout),
      '301',
      'docs/common.md › "HTTP vs. HTTPS": NGINX redirects 80→443; '
        + `expected HTTP 301 on http://127.0.0.1/, got ${JSON.stringify(statusCodeOf(redirect.stdout))}:\n${redirect.stdout.slice(0, 1000)}`,
    );
    assert.match(
      redirect.stdout,
      /^Location: https:\/\/127\.0\.0\.1\/$/m,
      'docs/common.md › "HTTP vs. HTTPS": the port 80 answer redirects to the https URL; '
        + `expected "Location: https://127.0.0.1/" in the response headers, got:\n${redirect.stdout.slice(0, 1000)}`,
    );

    // No documentation promise announces a warning when the certificates are
    // found: [] (the "Found custom SSL certificates" line is an information
    // line without a warning marker).
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('https without certificates generates self-signed certificates with a warning', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // No certs/ files shipped: self-signed certificates are generated with the
  // documented warning (docs/common.md › "SSL Certificates").
  const c = await startDetached({
    image,
    name: 'tls-direct-self-signed',
    env: { DOCKER_PROJECT_PROTOCOL: 'https' },
  });
  try {
    await waitUntilReady(c);

    // The self-signed listener answers on 443 as well.
    const tlsStatus = await exec(c, ['curl', '-k', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'https://127.0.0.1/']);
    assert.equal(
      tlsStatus.stdout.trim(),
      '200',
      'docs/common.md › "HTTP vs. HTTPS": without certificates NGINX still listens on 443 with generated '
        + `self-signed certificates; expected HTTP 200 on https://127.0.0.1/, got ${JSON.stringify(tlsStatus.stdout.trim())} (curl exit code ${tlsStatus.exitCode}${tlsStatus.stderr.trim() === '' ? '' : `, stderr: ${tlsStatus.stderr.trim()}`})`,
    );

    // Exactly one classified line: the documented generation warning.
    assertWarningSet(await bootLog(c), [WARNING_SELF_SIGNED]);
  } finally {
    await remove(c);
  }
});

// Builds: nginx
// Spec: docs/common.md › "Basic Authentication"
// Spec: docs/common.md › "Custom snippets and ownership"
// Tests: global basic auth protects the whole server with the configured realm and users
// Tests: empty credential values are ignored and enable nothing
// Tests: a server-level snippet with an enabled auth_basic takes ownership of the global auth
// Tests: a server-level snippet with auth_basic off takes ownership and disables the server-wide auth
// Tests: an auth_basic nested in a location block does not take ownership
// Tests: a malformed credential value aborts the boot
// Tests: a password over 256 characters aborts the boot
// Tests: an invalid realm aborts the boot

// Feature contract for the environment-driven NGINX basic authentication
// (shared runtime behaviour; the reference image nginx, static mode).
//
// Documentation promises:
// - docs/common.md › "Basic Authentication": `NGINX_BASIC_AUTH` protects the
//   whole server in every mode. `NGINX_BASIC_AUTH_1`, `_2`, … add users — any
//   combination of numbered suffixes works, empty values are ignored.
//   `NGINX_BASIC_AUTH_REALM` names the login dialog (default `Restricted`).
//   The value format is `username clear-password` — the first space separates
//   the two. A malformed value (missing password, empty username, a `:` in the
//   username, tabs or line breaks in the password) aborts the boot with an
//   error; a password over 256 characters is rejected at boot (openssl
//   passwd -apr1 would silently truncate it); the realm must not end in a
//   backslash and rejects double quotes, `$`, tabs and line breaks.
// - docs/common.md › "Custom snippets and ownership": a snippet counts as
//   managing basic auth when it contains an `auth_basic` directive — enabled
//   or `off` — at brace depth 0 of the context the snippet is included in.
//   A server-level snippet takes ownership (the entrypoint skips its
//   generated directives; the password files are always written, so the
//   snippet can keep the env-var managed users). An `auth_basic` nested
//   inside a `location { }` block does NOT take ownership: it only changes
//   that location and the generated directives stay in place for everything
//   else. The generated directives live in the always-present snippet
//   /etc/nginx/snippets/basicAuth.nginx.conf, empty when the auth is disabled
//   or owned by a custom snippet.
//
// Literal phrases not stated by the documentation (found in the source, as
// the rules allow): the abort messages of the credential validation
// (src/_common/v1/container/entrypoint/util.d/basic-auth.sh and the abort
// lines of step.d/020-nginx.sh). The ownership info line ("A custom server
// snippet declares its own 'auth_basic' …") contains no warning marker, so it
// is asserted outside the warning set with a plain substring (04-03).
//
// The aborts are attached runs (04-02 "Waiting": abort contracts need no
// poll); the live boots reach supervisor readiness plus HTTP before the
// probes run. The HTTP probes run inside the container with docker exec,
// against localhost (hermetic inputs rule 6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, runAttached, exec, remove } from '../../../lib/containers.mjs';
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

/**
 * HTTP probe inside the container that returns the status line and every
 * response header of the answer (curl -D - dumps them onto stdout).
 */
function httpHeaders(c, url, credentials = null) {
  const args = ['curl', '-s', '-D', '-', '-o', '/dev/null'];
  if (credentials !== null) args.push('-u', credentials);
  args.push(url);
  return exec(c, args);
}

function programs(statusOutput) {
  return statusOutput.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

/** The HTTP status code of a curl -D - dump ("HTTP/1.1 401"). */
function statusCodeOf(headersDump) {
  const match = /^HTTP\/[\d.]+ (\d{3})/m.exec(headersDump);
  return match === null ? null : match[1];
}

// Abort phrases (source literals; the documentation states the behaviour, the
// literal messages are read from the source as the rules allow).
const PHRASE_MALFORMED_UTIL = "Error: Malformed basic auth credential. Expected format: 'username clear-password'";
const PHRASE_MALFORMED_ENTRYPOINT = 'Error: Invalid NGINX_BASIC_AUTH / NGINX_BASIC_AUTH_<n> value. Aborting.';
const PHRASE_PASSWORD_LENGTH = "Error: The password for user 'user' is 257 characters long.";
const PHRASE_REALM_UTIL = 'Error: Invalid basic auth realm';
const PHRASE_REALM_ENTRYPOINT = 'Error: Invalid NGINX_BASIC_AUTH_REALM value. Aborting.';
const PHRASE_OWNERSHIP_SKIPPED = "A custom server snippet declares its own 'auth_basic' — skipping the generated NGINX_BASIC_AUTH directives.";
const GENERATED_SNIPPET_PATH = '/etc/nginx/snippets/basicAuth.nginx.conf';

test('global basic auth protects the whole server with the configured realm and users', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // Numbered users in any combination (here _2 and _3 without _1); the empty
  // _1 value is ignored (docs/common.md › "Basic Authentication").
  const c = await startDetached({
    image,
    name: 'basic-auth-global',
    env: {
      NGINX_BASIC_AUTH: 'admin clear-secret',
      NGINX_BASIC_AUTH_1: '',
      NGINX_BASIC_AUTH_2: 'jane another-secret',
      NGINX_BASIC_AUTH_3: 'bob third-secret',
      NGINX_BASIC_AUTH_REALM: 'My Project',
    },
  });
  try {
    await waitUntilReady(c);

    // Without credentials: 401 with the configured realm in WWW-Authenticate.
    const challenge = await httpHeaders(c, 'http://127.0.0.1/');
    assert.equal(
      statusCodeOf(challenge.stdout),
      '401',
      'docs/common.md › "Basic Authentication": NGINX_BASIC_AUTH protects the whole server; '
        + `expected HTTP 401 without credentials, got ${JSON.stringify(statusCodeOf(challenge.stdout))}:\n${challenge.stdout.slice(0, 1000)}`,
    );
    assert.match(
      challenge.stdout,
      /WWW-Authenticate: Basic realm="My Project"/,
      'docs/common.md › "Basic Authentication": NGINX_BASIC_AUTH_REALM names the login dialog; '
        + `expected the realm "My Project" in the WWW-Authenticate header, got:\n${challenge.stdout.slice(0, 1000)}`,
    );

    // Wrong credentials: still 401.
    const wrong = await httpHeaders(c, 'http://127.0.0.1/', 'admin:wrong-password');
    assert.equal(
      statusCodeOf(wrong.stdout),
      '401',
      'docs/common.md › "Basic Authentication": a wrong password does not grant access; '
        + `expected HTTP 401, got ${JSON.stringify(statusOf(wrong.stdout))}:\n${wrong.stdout.slice(0, 1000)}`,
    );

    // Every documented user grants access — the unprefixed variable and the
    // numbered ones, combined in any order.
    for (const credentials of ['admin:clear-secret', 'jane:another-secret', 'bob:third-secret']) {
      const granted = await httpHeaders(c, 'http://127.0.0.1/', credentials);
      assert.equal(
        statusCodeOf(granted.stdout),
        '200',
        `docs/common.md › "Basic Authentication": every configured user authenticates (numbered suffixes combine in any order); `
          + `expected HTTP 200 for ${credentials.split(':')[0]}, got ${JSON.stringify(statusOf(granted.stdout))}:\n${granted.stdout.slice(0, 1000)}`,
      );
    }

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('empty credential values are ignored and enable nothing', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // An empty NGINX_BASIC_AUTH value is ignored: no user is collected, so no
  // auth is configured and the server answers without credentials.
  const c = await startDetached({
    image,
    name: 'basic-auth-empty',
    env: { NGINX_BASIC_AUTH: '', NGINX_BASIC_AUTH_2: '' },
  });
  try {
    await waitUntilReady(c);
    const open = await httpHeaders(c, 'http://127.0.0.1/');
    assert.equal(
      statusCodeOf(open.stdout),
      '200',
      'docs/common.md › "Basic Authentication": empty credential values are ignored — an empty '
        + `NGINX_BASIC_AUTH enables nothing; expected HTTP 200 without credentials, got ${JSON.stringify(statusOf(open.stdout))}:\n${open.stdout.slice(0, 1000)}`,
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a server-level snippet with an enabled auth_basic takes ownership of the global auth', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The snippet declares auth_basic at brace depth 0 of the server context
  // (nginx/ snippets are included in the server block) — it takes ownership
  // and keeps the env-var managed users via ${NGINX_BASIC_AUTH_FILE}.
  const setup = createOwnershipSetup('auth_basic "Snippet Realm";\nauth_basic_user_file ${NGINX_BASIC_AUTH_FILE};\n');
  const c = await startDetached({
    image,
    name: 'basic-auth-owner-enabled',
    custom: setup,
    env: { ...setup.env, NGINX_BASIC_AUTH: 'admin clear-secret' },
  });
  try {
    await waitUntilReady(c);

    const challenge = await httpHeaders(c, 'http://127.0.0.1/');
    assert.equal(
      statusCodeOf(challenge.stdout),
      '401',
      'docs/common.md › "Custom snippets and ownership": a server-level snippet with auth_basic takes ownership; '
        + `expected HTTP 401 without credentials, got ${JSON.stringify(statusOf(challenge.stdout))}:\n${challenge.stdout.slice(0, 1000)}`,
    );
    assert.match(
      challenge.stdout,
      /WWW-Authenticate: Basic realm="Snippet Realm"/,
      'docs/common.md › "Custom snippets and ownership": the owning snippet\'s users and realm apply; '
        + `expected the snippet realm "Snippet Realm" in the WWW-Authenticate header, got:\n${challenge.stdout.slice(0, 1000)}`,
    );

    // The generated password file is still written, so the owning snippet can
    // keep the env-var managed users (docs/common.md › "Custom snippets and
    // ownership" — situation 2).
    const granted = await httpHeaders(c, 'http://127.0.0.1/', 'admin:clear-secret');
    assert.equal(
      statusCodeOf(granted.stdout),
      '200',
      'docs/common.md › "Custom snippets and ownership": the password files are always written, so an owning snippet '
        + `can keep the env-var managed users; expected HTTP 200 for the env-managed user, got ${JSON.stringify(statusOf(granted.stdout))}:\n${granted.stdout.slice(0, 1000)}`,
    );

    // The entrypoint skips its generated directives: the generated snippet is
    // empty (no auth_basic directive left) — an information line in the boot
    // log says so; it contains no warning marker and is asserted outside the
    // warning set (04-03-contracts.md).
    const log = await bootLog(c);
    assert.ok(
      log.stdout.includes(PHRASE_OWNERSHIP_SKIPPED) || log.stderr.includes(PHRASE_OWNERSHIP_SKIPPED),
      [
        'docs/common.md › "Custom snippets and ownership": the entrypoint skips its generated directives when a custom snippet takes ownership.',
        `expected the info line ${JSON.stringify(PHRASE_OWNERSHIP_SKIPPED)} in the boot log, got:\n${(log.stdout + log.stderr).slice(0, 2000)}`,
      ].join(' '),
    );
    const generated = await exec(c, ['cat', GENERATED_SNIPPET_PATH]);
    assert.doesNotMatch(
      generated.stdout,
      /^auth_basic /m,
      'docs/common.md › "Custom snippets and ownership": the generated directives are skipped — the generated snippet '
        + `${GENERATED_SNIPPET_PATH} stays empty when a custom snippet owns the auth; expected no auth_basic directive, got:\n${generated.stdout.slice(0, 1000)}`,
    );
    assertWarningSet(log, []);
  } finally {
    await remove(c);
  }
});

test('a server-level snippet with auth_basic off takes ownership and disables the server-wide auth', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // "auth_basic off;" at brace depth 0 takes ownership as well: the auth is
  // off server-wide (docs/common.md › "Custom snippets and ownership",
  // situation 3).
  const setup = createOwnershipSetup('auth_basic off;\n');
  const c = await startDetached({
    image,
    name: 'basic-auth-owner-off',
    custom: setup,
    env: { ...setup.env, NGINX_BASIC_AUTH: 'admin clear-secret' },
  });
  try {
    await waitUntilReady(c);
    const open = await httpHeaders(c, 'http://127.0.0.1/');
    assert.equal(
      statusCodeOf(open.stdout),
      '200',
      'docs/common.md › "Custom snippets and ownership": a server-level snippet with a top-level auth_basic off takes '
        + `ownership and switches the auth off server-wide; expected HTTP 200 without credentials, got ${JSON.stringify(statusOf(open.stdout))}:\n${open.stdout.slice(0, 1000)}`,
    );
    const generated = await exec(c, ['cat', GENERATED_SNIPPET_PATH]);
    assert.doesNotMatch(
      generated.stdout,
      /^auth_basic /m,
      'docs/common.md › "Custom snippets and ownership": the generated directives are skipped when a snippet owns the auth; '
        + `expected no auth_basic directive in ${GENERATED_SNIPPET_PATH}, got:\n${generated.stdout.slice(0, 1000)}`,
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('an auth_basic nested in a location block does not take ownership', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The snippet is included in the server context (a server-level snippet in
  // nginx/); its auth_basic sits inside a nested location block — brace depth
  // 1 of the server context — so it does not take ownership: it only changes
  // that location, and the generated directives stay in place for everything
  // else (docs/common.md › "Custom snippets and ownership", situation 4).
  const setup = createConsumerSetup({
    files: {
      'nginx/01-health-override.conf': [
        'location = /health {',
        '    auth_basic off;',
        '    return 200 "nl-test-health-ok\\n";',
        '}',
        '',
      ].join('\n'),
    },
    env: {},
  });
  const c = await startDetached({
    image,
    name: 'basic-auth-nested-location',
    custom: setup,
    env: { ...setup.env, NGINX_BASIC_AUTH: 'admin clear-secret' },
  });
  try {
    await waitUntilReady(c);

    // Everything else stays protected: the generated directives remain.
    const challenge = await httpHeaders(c, 'http://127.0.0.1/');
    assert.equal(
      statusCodeOf(challenge.stdout),
      '401',
      'docs/common.md › "Custom snippets and ownership": an auth_basic nested in a location block does not take '
        + `ownership — the generated directives stay in place; expected HTTP 401 on / without credentials, got ${JSON.stringify(statusOf(challenge.stdout))}:\n${challenge.stdout.slice(0, 1000)}`,
    );
    const generated = await exec(c, ['cat', GENERATED_SNIPPET_PATH]);
    assert.match(
      generated.stdout,
      /auth_basic "Restricted"/,
      'docs/common.md › "Custom snippets and ownership": the generated directives stay in place when the auth_basic '
        + `only sits inside a location block; expected the generated directive in ${GENERATED_SNIPPET_PATH}, got:\n${generated.stdout.slice(0, 1000)}`,
    );

    // The nested opt-out changes only its own location.
    const health = await exec(c, ['curl', '-s', 'http://127.0.0.1/health']);
    assert.match(
      health.stdout,
      /^nl-test-health-ok$/m,
      'docs/common.md › "Custom snippets and ownership": the nested auth_basic off changes only that location — '
        + `expected the health location to answer without credentials, got:\n${health.stdout.slice(0, 1000)}`,
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a malformed credential value aborts the boot', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // A value without a space has no password part: "a malformed value (missing
  // password, …) aborts the boot with an error, so a typo can never silently
  // disable the protection" (docs/common.md › "Basic Authentication").
  const run = await runAttached({
    image,
    name: 'basic-auth-abort-malformed',
    cmd: ['true'],
    env: { NGINX_BASIC_AUTH: 'no-password-here' },
  });
  assert.equal(
    run.exitCode,
    1,
    'docs/common.md › "Basic Authentication": a malformed credential value aborts the boot; expected exit code 1, got '
      + run.exitCode,
  );
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, [
    PHRASE_MALFORMED_UTIL,
    PHRASE_MALFORMED_ENTRYPOINT,
  ]);
});

test('a password over 256 characters aborts the boot', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // "Passwords longer than 256 characters are rejected at boot. openssl
  // passwd -apr1 silently truncates after 256 characters" (docs/common.md ›
  // "Basic Authentication").
  const run = await runAttached({
    image,
    name: 'basic-auth-abort-password-length',
    cmd: ['true'],
    env: { NGINX_BASIC_AUTH: `user ${'x'.repeat(257)}` },
  });
  assert.equal(
    run.exitCode,
    1,
    'docs/common.md › "Basic Authentication": a password over 256 characters is rejected at boot; expected exit code 1, got '
      + run.exitCode,
  );
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, [
    PHRASE_PASSWORD_LENGTH,
    PHRASE_MALFORMED_ENTRYPOINT,
  ]);
});

test('an invalid realm aborts the boot', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // "The realm must not end in a backslash (a trailing \ would escape the
  // closing quote of the generated auth_basic "…"; directive …). Double
  // quotes, $, tabs and line breaks are rejected as well." (docs/common.md ›
  // "Basic Authentication"). The trailing backslash is the case the docs
  // explain.
  const run = await runAttached({
    image,
    name: 'basic-auth-abort-realm',
    cmd: ['true'],
    env: {
      NGINX_BASIC_AUTH: 'admin clear-secret',
      NGINX_BASIC_AUTH_REALM: 'Bad Realm\\',
    },
  });
  assert.equal(
    run.exitCode,
    1,
    'docs/common.md › "Basic Authentication": an invalid realm aborts the boot; expected exit code 1, got '
      + run.exitCode,
  );
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, [
    PHRASE_REALM_UTIL,
    PHRASE_REALM_ENTRYPOINT,
  ]);
});

// --- local helpers ---------------------------------------------------------

/** The 401/200 status code of a curl -D - dump (alias kept for message brevity). */
function statusOf(headersDump) {
  return statusCodeOf(headersDump);
}

/**
 * A server-level snippet setup: the given directives in one nginx/ snippet —
 * included in the server context, where the generated directives land.
 */
function createOwnershipSetup(snippetBody) {
  return createConsumerSetup({
    files: { 'nginx/01-auth-owner.conf': snippetBody },
    env: {},
  });
}

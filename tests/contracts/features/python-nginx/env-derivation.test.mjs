// Builds: python-nginx
// Spec: docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation"
// Tests: APP_ENV and FLASK_ENV derive from ENVIRONMENT and an explicit APP_ENV always wins
// Tests: APP_DEBUG derives from ENVIRONMENT and APP_ENV and an explicit value always wins

// Feature contract for the python-nginx APP_ENV / FLASK_ENV / APP_DEBUG
// derivations (area 3.2). docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and
// `FLASK_ENV` Derivation":
// - "If `ENVIRONMENT` is set to `production` or `prod`, `APP_ENV` defaults to
//   `prod` and `FLASK_ENV` defaults to `production`."
// - "If `ENVIRONMENT` is set to `development` or `dev`, `APP_ENV` defaults to
//   `dev` and `FLASK_ENV` defaults to `development`."
// - "If you set `APP_ENV` explicitly, **your value will always take
//   precedence**. This allows you to run in a `production` container
//   `ENVIRONMENT` (with optimized NGINX settings) while having `APP_ENV` set
//   to `staging`, for example."
// - APP_DEBUG: "It is set to `1` when `ENVIRONMENT` or `APP_ENV` is
//   `development` or `dev`. It is set to `0` otherwise. You can override it by
//   setting `APP_DEBUG` explicitly."
// - The default of `ENVIRONMENT` itself is `production` (docs/common.md ›
//   "The ENVIRONMENT Switch"), so a boot without it derives prod/production/0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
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

async function printEnv(c, name) {
  const out = await exec(c, ['bash', '-c', `printenv ${name} || true`]);
  return out.stdout.trim();
}

test('APP_ENV and FLASK_ENV derive from ENVIRONMENT and an explicit APP_ENV always wins', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  // One boot per documented case; each container asserts its derived pair.
  const cases = [
    { label: 'a boot without ENVIRONMENT (the default is production)', env: {}, appEnv: 'prod', flaskEnv: 'production' },
    { label: 'ENVIRONMENT=production', env: { ENVIRONMENT: 'production' }, appEnv: 'prod', flaskEnv: 'production' },
    { label: 'ENVIRONMENT=prod (the documented alias)', env: { ENVIRONMENT: 'prod' }, appEnv: 'prod', flaskEnv: 'production' },
    { label: 'ENVIRONMENT=development', env: { ENVIRONMENT: 'development' }, appEnv: 'dev', flaskEnv: 'development' },
    { label: 'ENVIRONMENT=dev (the documented alias)', env: { ENVIRONMENT: 'dev' }, appEnv: 'dev', flaskEnv: 'development' },
  ];
  for (const testCase of cases) {
    const c = await startDetached({ image, name: 'python-env-derivation', env: testCase.env });
    try {
      await waitUntilReady(c);
      const appEnv = await printEnv(c, 'APP_ENV');
      assert.equal(
        appEnv,
        testCase.appEnv,
        'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation": '
          + testCase.label + ' derives APP_ENV=' + testCase.appEnv + '; expected '
          + JSON.stringify(testCase.appEnv) + ', got:\n' + JSON.stringify(appEnv),
      );
      const flaskEnv = await printEnv(c, 'FLASK_ENV');
      assert.equal(
        flaskEnv,
        testCase.flaskEnv,
        'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation": '
          + testCase.label + ' derives FLASK_ENV=' + testCase.flaskEnv + '; expected '
          + JSON.stringify(testCase.flaskEnv) + ', got:\n' + JSON.stringify(flaskEnv),
      );
      assertWarningSet(await bootLog(c), []);
    } finally {
      await remove(c);
    }
  }

  // The documented explicit-wins example: a production container ENVIRONMENT
  // with APP_ENV set to staging. APP_ENV wins; FLASK_ENV still derives from
  // ENVIRONMENT (production).
  const c = await startDetached({
    image,
    name: 'python-env-explicit',
    env: { ENVIRONMENT: 'production', APP_ENV: 'staging' },
  });
  try {
    await waitUntilReady(c);
    const appEnv = await printEnv(c, 'APP_ENV');
    assert.equal(
      appEnv,
      'staging',
      'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation": an explicit APP_ENV always takes precedence over the value derived from ENVIRONMENT=production; expected "staging", got:\n'
        + JSON.stringify(appEnv),
    );
    const flaskEnv = await printEnv(c, 'FLASK_ENV');
    assert.equal(
      flaskEnv,
      'production',
      'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation": the explicit APP_ENV does not change the FLASK_ENV derived from ENVIRONMENT=production; expected "production", got:\n'
        + JSON.stringify(flaskEnv),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('APP_DEBUG derives from ENVIRONMENT and APP_ENV and an explicit value always wins', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  // "It is set to 1 when ENVIRONMENT or APP_ENV is development or dev. It is
  // set to 0 otherwise." One boot per documented case.
  const cases = [
    { label: 'ENVIRONMENT=production', env: { ENVIRONMENT: 'production' }, expected: '0' },
    { label: 'ENVIRONMENT=development', env: { ENVIRONMENT: 'development' }, expected: '1' },
    { label: 'ENVIRONMENT=production with APP_ENV=development (the APP_ENV branch)', env: { ENVIRONMENT: 'production', APP_ENV: 'development' }, expected: '1' },
  ];
  for (const testCase of cases) {
    const c = await startDetached({ image, name: 'python-env-debug', env: testCase.env });
    try {
      await waitUntilReady(c);
      const appDebug = await printEnv(c, 'APP_DEBUG');
      assert.equal(
        appDebug,
        testCase.expected,
        'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation": '
          + testCase.label + ' derives APP_DEBUG=' + testCase.expected + '; expected '
          + JSON.stringify(testCase.expected) + ', got:\n' + JSON.stringify(appDebug),
      );
      assertWarningSet(await bootLog(c), []);
    } finally {
      await remove(c);
    }
  }

  // An explicit APP_DEBUG overrides the derived value.
  const c = await startDetached({
    image,
    name: 'python-env-debug-explicit',
    env: { ENVIRONMENT: 'development', APP_DEBUG: '0' },
  });
  try {
    await waitUntilReady(c);
    const appDebug = await printEnv(c, 'APP_DEBUG');
    assert.equal(
      appDebug,
      '0',
      'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation": an explicit APP_DEBUG overrides the value derived from ENVIRONMENT=development; expected "0", got:\n'
        + JSON.stringify(appDebug),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

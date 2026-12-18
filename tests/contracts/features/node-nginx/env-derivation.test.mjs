// Builds: node-nginx
// Spec: docs/node-nginx.md › "ENVIRONMENT and `NODE_ENV` Derivation"
// Tests: NODE_ENV derives from ENVIRONMENT
// Tests: an explicit NODE_ENV always wins over the derived value

// Feature contract for the node-nginx NODE_ENV derivation (area 3.2).
// docs/node-nginx.md › "ENVIRONMENT and `NODE_ENV` Derivation":
// - "If `ENVIRONMENT` is set to `production` or `prod`, `NODE_ENV` defaults to
//   `production`."
// - "If `ENVIRONMENT` is set to `development` or `dev`, `NODE_ENV` defaults to
//   `development`."
// - "If you set `NODE_ENV` explicitly, **your value will always take
//   precedence**. This allows you to run in a `production` container
//   `ENVIRONMENT` (with optimized NGINX settings) while having `NODE_ENV` set
//   to `staging`, for example."
// - The default of `ENVIRONMENT` itself is `production` (the shared switch,
//   docs/common.md › "The ENVIRONMENT Switch"), so a boot without it derives
//   NODE_ENV=production.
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

test('NODE_ENV derives from ENVIRONMENT', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // One boot per documented case; each container asserts its derived NODE_ENV.
  const cases = [
    { label: 'a boot without ENVIRONMENT (the default is production)', env: {}, expected: 'production' },
    { label: 'ENVIRONMENT=production', env: { ENVIRONMENT: 'production' }, expected: 'production' },
    { label: 'ENVIRONMENT=prod (the documented alias)', env: { ENVIRONMENT: 'prod' }, expected: 'production' },
    { label: 'ENVIRONMENT=development', env: { ENVIRONMENT: 'development' }, expected: 'development' },
    { label: 'ENVIRONMENT=dev (the documented alias)', env: { ENVIRONMENT: 'dev' }, expected: 'development' },
  ];
  for (const testCase of cases) {
    const c = await startDetached({ image, name: 'node-env-derivation', env: testCase.env });
    try {
      await waitUntilReady(c);
      const nodeEnv = await printEnv(c, 'NODE_ENV');
      assert.equal(
        nodeEnv,
        testCase.expected,
        'docs/node-nginx.md › "ENVIRONMENT and `NODE_ENV` Derivation": '
          + testCase.label + ' derives NODE_ENV=' + testCase.expected + '; expected '
          + JSON.stringify(testCase.expected) + ', got:\n' + JSON.stringify(nodeEnv),
      );
      assertWarningSet(await bootLog(c), []);
    } finally {
      await remove(c);
    }
  }
});

test('an explicit NODE_ENV always wins over the derived value', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // The documented example: a production container ENVIRONMENT with NODE_ENV
  // set to staging. The explicit NODE_ENV wins; ENVIRONMENT itself stays
  // production (a production-tuned container with a staging app config).
  const c = await startDetached({
    image,
    name: 'node-env-explicit',
    env: { ENVIRONMENT: 'production', NODE_ENV: 'staging' },
  });
  try {
    await waitUntilReady(c);
    const nodeEnv = await printEnv(c, 'NODE_ENV');
    assert.equal(
      nodeEnv,
      'staging',
      'docs/node-nginx.md › "ENVIRONMENT and `NODE_ENV` Derivation": an explicit NODE_ENV always takes precedence over the value derived from ENVIRONMENT=production; expected "staging", got:\n'
        + JSON.stringify(nodeEnv),
    );
    const environment = await printEnv(c, 'ENVIRONMENT');
    assert.equal(
      environment,
      'production',
      'docs/node-nginx.md › "ENVIRONMENT and `NODE_ENV` Derivation": the explicit NODE_ENV does not change the container ENVIRONMENT itself; expected "production", got:\n'
        + JSON.stringify(environment),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

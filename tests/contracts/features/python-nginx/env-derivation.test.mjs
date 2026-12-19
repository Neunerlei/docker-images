// Builds: python-nginx
// Spec: docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation"
// Spec: docs/common.md › "The ENVIRONMENT Switch"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Markers"
// Tests: APP_ENV and FLASK_ENV derive from ENVIRONMENT and an explicit APP_ENV always wins
// Tests: APP_DEBUG derives from ENVIRONMENT and APP_ENV and an explicit value always wins
// Tests: an env-file ENVIRONMENT=dev re-derives APP_ENV, APP_DEBUG and FLASK_ENV and ENVIRONMENT is normalized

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
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, remove } from '../../../lib/containers.mjs';
import { envOf, waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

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
      const appEnv = await envOf(c, 'APP_ENV');
      assert.equal(
        appEnv,
        testCase.appEnv,
        'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation": '
          + testCase.label + ' derives APP_ENV=' + testCase.appEnv + '; expected '
          + JSON.stringify(testCase.appEnv) + ', got:\n' + JSON.stringify(appEnv),
      );
      const flaskEnv = await envOf(c, 'FLASK_ENV');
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
    const appEnv = await envOf(c, 'APP_ENV');
    assert.equal(
      appEnv,
      'staging',
      'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation": an explicit APP_ENV always takes precedence over the value derived from ENVIRONMENT=production; expected "staging", got:\n'
        + JSON.stringify(appEnv),
    );
    const flaskEnv = await envOf(c, 'FLASK_ENV');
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
      const appDebug = await envOf(c, 'APP_DEBUG');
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
    const appDebug = await envOf(c, 'APP_DEBUG');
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

test('an env-file ENVIRONMENT=dev re-derives APP_ENV, APP_DEBUG and FLASK_ENV and ENVIRONMENT is normalized', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  // docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on
  // Rebuild" (the security note): an env file with ENVIRONMENT=development
  // was previously ignored for every derived application variable — APP_DEBUG
  // stayed 0; since the pipeline rebuild it applies for real. The file
  // carries the documented short form dev; the guide's "Markers" section
  // promises the pipeline normalizes it to development.
  const setup = createConsumerSetup({ files: { 'env/10-env.env': 'ENVIRONMENT=dev\n' }, env: {} });
  const c = await startDetached({ image, name: 'python-env-file-dev', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);
    const appEnv = await envOf(c, 'APP_ENV');
    assert.equal(
      appEnv,
      'dev',
      'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation" (env-file case, docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"): an env-file ENVIRONMENT=dev re-derives APP_ENV; expected "dev", got:\n'
        + JSON.stringify(appEnv),
    );
    const flaskEnv = await envOf(c, 'FLASK_ENV');
    assert.equal(
      flaskEnv,
      'development',
      'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation" (env-file case, docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"): an env-file ENVIRONMENT=dev re-derives FLASK_ENV; expected "development", got:\n'
        + JSON.stringify(flaskEnv),
    );
    const appDebug = await envOf(c, 'APP_DEBUG');
    assert.equal(
      appDebug,
      '1',
      'docs/python-nginx.md › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation" (env-file case, docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"): an env-file ENVIRONMENT=dev re-derives APP_DEBUG (the security note: it previously stayed 0); expected "1", got:\n'
        + JSON.stringify(appDebug),
    );
    const environment = await envOf(c, 'ENVIRONMENT');
    assert.equal(
      environment,
      'development',
      'docs/migration/2026-11-17-environment-pipeline.md › "Markers": an env-file ENVIRONMENT=dev is normalized to development during the pipeline; expected "development", got:\n'
        + JSON.stringify(environment),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

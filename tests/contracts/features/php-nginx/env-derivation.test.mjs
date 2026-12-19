// Builds: php-nginx
// Spec: docs/php-nginx.md › "ENVIRONMENT, `APP_ENV` and `APP_DEBUG` Derivation"
// Spec: docs/common.md › "The ENVIRONMENT Switch"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Markers"
// Tests: APP_ENV derives from ENVIRONMENT and explicit values win
// Tests: APP_DEBUG derives from ENVIRONMENT, PHP_PROD_DEBUG and APP_ENV; explicit values win
// Tests: an env-file ENVIRONMENT=dev re-derives APP_ENV and APP_DEBUG and ENVIRONMENT is normalized

// Feature contract for the php-nginx APP_ENV / APP_DEBUG derivations (area
// 3.2). docs/php-nginx.md › "ENVIRONMENT, `APP_ENV` and `APP_DEBUG` Derivation":
// - "If `ENVIRONMENT` is set to `development` or `dev`, `APP_ENV` defaults to
//   `dev`." / "Otherwise, `APP_ENV` defaults to `prod`."
// - "If you set `APP_ENV` explicitly, **your value will always take
//   precedence**. This allows you to run in a `production` container
//   `ENVIRONMENT` (with optimized NGINX settings) while having `APP_ENV` set
//   to `staging`, for example."
// - APP_DEBUG derivation logic:
//   - "If `ENVIRONMENT` is `development` or `dev`, `APP_DEBUG` defaults to `1`."
//   - "If `ENVIRONMENT` is `production` or `prod` and `PHP_PROD_DEBUG` is set
//     to `true`, `APP_DEBUG` defaults to `1` (true)."
//   - "If `APP_ENV` is manually set to `development` or `dev`, `APP_DEBUG`
//     defaults to `1` (true)."
//   - "If none of the above conditions are met, `APP_DEBUG` defaults to `0`."
//   - "If you set `APP_DEBUG` explicitly, **your value will always take
//     precedence**."
// - The default of `ENVIRONMENT` itself is `production` (docs/common.md ›
//   "The ENVIRONMENT Switch"), so a boot without it derives prod/0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, remove } from '../../../lib/containers.mjs';
import { envOf, waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

test('APP_ENV derives from ENVIRONMENT and explicit values win', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  // One boot per documented case; each container asserts its derived APP_ENV.
  const cases = [
    { label: 'a boot without ENVIRONMENT (the default is production)', env: {}, expected: 'prod' },
    { label: 'ENVIRONMENT=production (the otherwise branch)', env: { ENVIRONMENT: 'production' }, expected: 'prod' },
    { label: 'ENVIRONMENT=prod (the otherwise branch, documented alias)', env: { ENVIRONMENT: 'prod' }, expected: 'prod' },
    { label: 'ENVIRONMENT=development', env: { ENVIRONMENT: 'development' }, expected: 'dev' },
    { label: 'ENVIRONMENT=dev (the documented alias)', env: { ENVIRONMENT: 'dev' }, expected: 'dev' },
  ];
  for (const testCase of cases) {
    const c = await startDetached({ image, name: 'php-env-derivation', env: testCase.env });
    try {
      await waitUntilReady(c);
      const appEnv = await envOf(c, 'APP_ENV');
      assert.equal(
        appEnv,
        testCase.expected,
        'docs/php-nginx.md › "ENVIRONMENT, `APP_ENV` and `APP_DEBUG` Derivation": '
          + testCase.label + ' derives APP_ENV=' + testCase.expected + '; expected '
          + JSON.stringify(testCase.expected) + ', got:\n' + JSON.stringify(appEnv),
      );
      assertWarningSet(await bootLog(c), []);
    } finally {
      await remove(c);
    }
  }

  // The documented explicit-wins example: a production container ENVIRONMENT
  // with APP_ENV set to staging.
  const c = await startDetached({
    image,
    name: 'php-env-explicit',
    env: { ENVIRONMENT: 'production', APP_ENV: 'staging' },
  });
  try {
    await waitUntilReady(c);
    const appEnv = await envOf(c, 'APP_ENV');
    assert.equal(
      appEnv,
      'staging',
      'docs/php-nginx.md › "ENVIRONMENT, `APP_ENV` and `APP_DEBUG` Derivation": an explicit APP_ENV always takes precedence over the value derived from ENVIRONMENT=production; expected "staging", got:\n'
        + JSON.stringify(appEnv),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('APP_DEBUG derives from ENVIRONMENT, PHP_PROD_DEBUG and APP_ENV; explicit values win', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  // One boot per documented derivation branch.
  const cases = [
    { label: 'ENVIRONMENT=production (none of the 1-branches)', env: { ENVIRONMENT: 'production' }, expected: '0' },
    { label: 'ENVIRONMENT=development', env: { ENVIRONMENT: 'development' }, expected: '1' },
    { label: 'ENVIRONMENT=production with PHP_PROD_DEBUG=true', env: { ENVIRONMENT: 'production', PHP_PROD_DEBUG: 'true' }, expected: '1' },
    { label: 'ENVIRONMENT=production with APP_ENV manually set to development', env: { ENVIRONMENT: 'production', APP_ENV: 'development' }, expected: '1' },
  ];
  for (const testCase of cases) {
    const c = await startDetached({ image, name: 'php-env-debug', env: testCase.env });
    try {
      await waitUntilReady(c);
      const appDebug = await envOf(c, 'APP_DEBUG');
      assert.equal(
        appDebug,
        testCase.expected,
        'docs/php-nginx.md › "ENVIRONMENT, `APP_ENV` and `APP_DEBUG` Derivation": '
          + testCase.label + ' derives APP_DEBUG=' + testCase.expected + '; expected '
          + JSON.stringify(testCase.expected) + ', got:\n' + JSON.stringify(appDebug),
      );
      assertWarningSet(await bootLog(c), []);
    } finally {
      await remove(c);
    }
  }

  // An explicit APP_DEBUG overrides every derivation.
  const c = await startDetached({
    image,
    name: 'php-env-debug-explicit',
    env: { ENVIRONMENT: 'development', APP_DEBUG: '0' },
  });
  try {
    await waitUntilReady(c);
    const appDebug = await envOf(c, 'APP_DEBUG');
    assert.equal(
      appDebug,
      '0',
      'docs/php-nginx.md › "ENVIRONMENT, `APP_ENV` and `APP_DEBUG` Derivation": an explicit APP_DEBUG always takes precedence over the value derived from ENVIRONMENT=development; expected "0", got:\n'
        + JSON.stringify(appDebug),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('an env-file ENVIRONMENT=dev re-derives APP_ENV and APP_DEBUG and ENVIRONMENT is normalized', async (t) => {
  const image = targetOrSkip(t, 'php-nginx');
  if (image === null) return;
  // docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on
  // Rebuild" (the security note): an env file with ENVIRONMENT=development
  // was previously ignored for every derived application variable — APP_DEBUG
  // stayed 0 and error output stayed suppressed; since the pipeline rebuild
  // it applies for real. The file carries the documented short form dev; the
  // guide's "Markers" section promises the pipeline normalizes it to
  // development.
  const setup = createConsumerSetup({ files: { 'env/10-env.env': 'ENVIRONMENT=dev\n' }, env: {} });
  const c = await startDetached({ image, name: 'php-env-file-dev', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);
    const appEnv = await envOf(c, 'APP_ENV');
    assert.equal(
      appEnv,
      'dev',
      'docs/php-nginx.md › "ENVIRONMENT, `APP_ENV` and `APP_DEBUG` Derivation" (env-file case, docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"): an env-file ENVIRONMENT=dev re-derives APP_ENV; expected "dev", got:\n'
        + JSON.stringify(appEnv),
    );
    const appDebug = await envOf(c, 'APP_DEBUG');
    assert.equal(
      appDebug,
      '1',
      'docs/php-nginx.md › "ENVIRONMENT, `APP_ENV` and `APP_DEBUG` Derivation" (env-file case, docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"): an env-file ENVIRONMENT=dev re-derives APP_DEBUG (the security note: it previously stayed 0); expected "1", got:\n'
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

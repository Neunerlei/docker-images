// Builds: node-nginx
// Spec: docs/node-nginx.md › "ENVIRONMENT and `NODE_ENV` Derivation"
// Spec: docs/common.md › "The ENVIRONMENT Switch"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Markers"
// Tests: NODE_ENV derives from ENVIRONMENT
// Tests: an explicit NODE_ENV always wins over the derived value
// Tests: an env-file ENVIRONMENT=dev re-derives NODE_ENV and ENVIRONMENT is normalized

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
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, remove } from '../../../lib/containers.mjs';
import { envOf, waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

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
      const nodeEnv = await envOf(c, 'NODE_ENV');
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
    const nodeEnv = await envOf(c, 'NODE_ENV');
    assert.equal(
      nodeEnv,
      'staging',
      'docs/node-nginx.md › "ENVIRONMENT and `NODE_ENV` Derivation": an explicit NODE_ENV always takes precedence over the value derived from ENVIRONMENT=production; expected "staging", got:\n'
        + JSON.stringify(nodeEnv),
    );
    const environment = await envOf(c, 'ENVIRONMENT');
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

test('an env-file ENVIRONMENT=dev re-derives NODE_ENV and ENVIRONMENT is normalized', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on
  // Rebuild" (the security note): an env file with ENVIRONMENT=development
  // was previously ignored for every derived application variable; since the
  // pipeline rebuild it applies for real — the runtime family derives again.
  // The file carries the documented short form dev; the guide's "Markers"
  // section promises the pipeline normalizes it to development.
  const setup = createConsumerSetup({ files: { 'env/10-env.env': 'ENVIRONMENT=dev\n' }, env: {} });
  const c = await startDetached({ image, name: 'node-env-file-dev', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);
    const nodeEnv = await envOf(c, 'NODE_ENV');
    assert.equal(
      nodeEnv,
      'development',
      'docs/node-nginx.md › "ENVIRONMENT and `NODE_ENV` Derivation" (env-file case, docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"): an env-file ENVIRONMENT=dev re-derives NODE_ENV; expected "development", got:\n'
        + JSON.stringify(nodeEnv),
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

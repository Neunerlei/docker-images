// Builds: node-nginx
// Guide: docs/migration/2026-11-17-environment-pipeline.md
// Tests: the 015 and 017 step overrides run with the documented deprecation warnings and the 017 override replaces the env-file loads
// Tests: the 015 override runs before the image defaults and its exported values count as user-set

// Migration contract for the environment pipeline reordering (2026-11-17).
//
// Documentation promises (docs/migration/2026-11-17-environment-pipeline.md):
// - "An image that OVERRIDES them (its own COPY container /container ships a
//   file with the same name) keeps working: the compatibility layer detects
//   the file by its existence, logs a deprecation warning, and runs it exactly
//   where the step used to run."
// - "A `015-image-vars.sh` override runs *before* the base image's own
//   `image_env_features`/`image_env_defaults`, and its exported values count
//   as user-set — the base fills in only what is still missing."
// - "A `017-custom-env.sh` override replaces **both** env-file loads
//   (`*.env` and `*.env.sh`)."
// - The env-pipeline guide derives NODE_ENV from ENVIRONMENT ("the APP_ENV
//   family ... derived from ENVIRONMENT"), so a 015-exported NODE_ENV must
//   survive where a derived default would have overwritten it.
//
// Consumer setups (04-04): image form — a downstream image ships
// container/entrypoint/step.d/015-image-vars.sh and/or
// step.d/017-custom-env.sh (written inside the Dockerfile, BuildKit heredoc),
// plus a custom env file the 017 override must replace. A second consumer
// image ships only 015-image-vars.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { buildConsumerImage } from '../../lib/image-build.mjs';
import { startDetached, exec, remove } from '../../lib/containers.mjs';
import { pollUntil } from '../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../lib/boot-log.mjs';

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

function suiteLabel() {
  return process.env.NL_TEST_LABEL || 'local';
}

const WARNING_PHRASE_015 = "WARNING: A custom 'step.d/015-image-vars.sh' was found in this image.";
const WARNING_PHRASE_017 = "WARNING: A custom 'step.d/017-custom-env.sh' was found in this image.";
const GUIDE_URL = 'https://github.com/Neunerlei/docker-images/blob/main/docs/migration/2026-11-17-environment-pipeline.md';

// The downstream 015 override the guide describes: it exports its own value
// for NODE_ENV (the image derives NODE_ENV from ENVIRONMENT — with
// ENVIRONMENT=production the derived value would be "production").
const OVERRIDE_015 = [
  '# downstream image-vars override (the legacy step.d/015-image-vars.sh)',
  'export MY_LEGACY_VAR=legacy-value',
  'export NODE_ENV=legacy-env-value',
  '',
].join('\n');
const OVERRIDE_017 = [
  '# downstream custom-env override (the legacy step.d/017-custom-env.sh)',
  'export MY_017_OVERRIDE_VAR=loaded-by-override',
  '',
].join('\n');

test('the 015 and 017 step overrides run with the documented deprecation warnings and the 017 override replaces the env-file loads', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'env-pipeline-overrides',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      // BuildKit heredoc COPY: the override files ship inside the consumer
      // image, exactly like a downstream "COPY container /container" would.
      `COPY <<'EOF' /container/entrypoint/step.d/015-image-vars.sh\n${OVERRIDE_015}EOF`,
      `COPY <<'EOF' /container/entrypoint/step.d/017-custom-env.sh\n${OVERRIDE_017}EOF`,
      // The custom env file the 017 override must replace.
      "COPY <<'EOF' /container/custom/env/10-test.env\nMY_ENV_FILE_VAR=from-env-file\nEOF",
      '',
    ].join('\n'),
  });
  const c = await startDetached({ image: consumer, name: 'env-pipeline-overrides' });
  try {
    await waitUntilReady(c);

    // Exactly two classified lines: the deprecation warning of each override.
    assertWarningSet(await bootLog(c), [WARNING_PHRASE_015, WARNING_PHRASE_017]);
    const log = await bootLog(c);
    assert.ok(
      log.stderr.includes(GUIDE_URL) || log.stdout.includes(GUIDE_URL),
      [
        'migration guide 2026-11-17-environment-pipeline.md: the deprecation warnings point at the migration guide URL.',
        `expected ${JSON.stringify(GUIDE_URL)} in the boot log`,
      ].join(' '),
    );

    // The 017 override RAN (its own export is visible at runtime).
    const override = await exec(c, ['bash', '-c', 'printenv MY_017_OVERRIDE_VAR']);
    assert.equal(
      override.stdout.trim(),
      'loaded-by-override',
      'migration guide 2026-11-17-environment-pipeline.md: the 017 override is detected by existence and runs — its own exported value is visible in the container; expected "loaded-by-override", got:\n'
        + JSON.stringify(override.stdout.trim()),
    );

    // ... and it replaced BOTH env-file loads: the custom env file is not
    // loaded, so its variable never exists.
    const envFileVar = await exec(c, ['bash', '-c', 'printenv MY_ENV_FILE_VAR || true']);
    assert.equal(
      envFileVar.stdout.trim(),
      '',
      'migration guide 2026-11-17-environment-pipeline.md: the 017 override replaces both env-file loads — the env file is not loaded and MY_ENV_FILE_VAR does not exist; expected an empty value, got:\n'
        + JSON.stringify(envFileVar.stdout.trim()),
    );

    // The 015 override ran too, where the old step used to run.
    const legacyVar = await exec(c, ['bash', '-c', 'printenv MY_LEGACY_VAR']);
    assert.equal(
      legacyVar.stdout.trim(),
      'legacy-value',
      'migration guide 2026-11-17-environment-pipeline.md: the 015 override is detected by existence and runs — its exported value is visible in the container; expected "legacy-value", got:\n'
        + JSON.stringify(legacyVar.stdout.trim()),
    );
  } finally {
    await remove(c);
  }
});

test('the 015 override runs before the image defaults and its exported values count as user-set', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'env-pipeline-015',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      `COPY <<'EOF' /container/entrypoint/step.d/015-image-vars.sh\n${OVERRIDE_015}EOF`,
      '',
    ].join('\n'),
  });
  // ENVIRONMENT arrives as container environment (docker -e form), so the
  // image's own defaults would derive NODE_ENV=production from it — unless
  // the 015 value counts as user-set, as the guide promises.
  const c = await startDetached({ image: consumer, name: 'env-pipeline-015', env: { ENVIRONMENT: 'production' } });
  try {
    await waitUntilReady(c);

    // Exactly one classified line: the 015 deprecation warning (this image
    // ships no 017 override).
    assertWarningSet(await bootLog(c), [WARNING_PHRASE_015]);

    const nodeEnv = await exec(c, ['bash', '-c', 'printenv NODE_ENV']);
    assert.equal(
      nodeEnv.stdout.trim(),
      'legacy-env-value',
      'migration guide 2026-11-17-environment-pipeline.md: the 015 override runs before the image defaults and its values count as user-set — NODE_ENV=legacy-env-value survives where the derived default (ENVIRONMENT=production) would have been; expected "legacy-env-value", got:\n'
        + JSON.stringify(nodeEnv.stdout.trim()),
    );

    const legacyVar = await exec(c, ['bash', '-c', 'printenv MY_LEGACY_VAR']);
    assert.equal(
      legacyVar.stdout.trim(),
      'legacy-value',
      'migration guide 2026-11-17-environment-pipeline.md: the 015 override\'s exports are visible in the container; expected "legacy-value", got:\n'
        + JSON.stringify(legacyVar.stdout.trim()),
    );
  } finally {
    await remove(c);
  }
});

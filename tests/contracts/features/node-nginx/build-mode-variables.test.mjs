// Builds: node-nginx
// Spec: docs/common.md › "Variables in Later `RUN` Steps"
// Tests: a separate shell-form RUN after init-build-env sees the production variables through the bash wrapper
// Tests: an exec-form RUN receives the variables through the wrapped binaries
// Tests: a chained same-line RUN does not reach the outer shell
// Tests: the snapshot takes precedence over ENV lines declared after it and HOME is not part of the snapshot
// Tests: the exec form re-runs after an ENV change

// Feature contract for the build-mode variables in later RUN steps (area 3.9,
// task 3.9.1).
//
// Documentation promises (docs/common.md › "Variables in Later `RUN` Steps"):
// - "Later `RUN` steps see exactly the variables production will have — same
//   paths, same derived values."
// - "Shell-form RUN (the usual RUN pnpm build) runs through /bin/sh, which
//   links to the bash wrapper and sources the container-vars.sh snapshot the
//   build-mode run wrote."
// - "Exec-form RUN ["…"] only receives the variables through the env-wrapped
//   binaries (node, python, pip, php, …) — start the exec form with a wrapped
//   binary."
// - "Run your build commands in a separate RUN after init-build-env. Chaining
//   in the same line (RUN init-build-env && npm run build) only gives the
//   variables to env-wrapped child processes — the outer shell started before
//   the snapshot existed, so $NODE_ENV in the RUN line itself is empty."
// - "The file is a snapshot taken at the build-mode run: it takes precedence
//   over ENV lines declared after it."
// - "to re-run after changing ENV, use the exec form RUN ["init-build-env"] —
//   the shell form goes through the bash wrapper, which sources the old
//   snapshot and would override the new ENV."
// - "HOME is deliberately not part of the snapshot."
//
// Consumer-image builds are the assertions: every builder stage is a separate
// stage FROM the image under test (the documented multi-stage builder
// pattern), runs init-build-env, and its later RUN steps bake their evidence
// into files. A later RUN step that prints a variable into a file fails the
// build when the variable is missing (the RUN steps carry an explicit
// guard), so a passing build already proves the variables arrived; the final
// stage copies the evidence files out of the builders and the contract reads
// them at runtime. The builder stages are never booted — exactly the
// documented workflow — so a plain init-build-env (which writes the build
// mode marker) is used everywhere.
//
// The derived variable NODE_ENV (not a Dockerfile ENV) is the discriminator
// for the chained-run case: it only exists because the build-mode run derived
// it, so an outer shell that started before the snapshot existed sees it as
// unset. NODE_ENV=production comes from the default ENVIRONMENT (docs/
// node-nginx.md › "ENVIRONMENT and `NODE_ENV` Derivation").
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { buildConsumerImage } from '../../../lib/image-build.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

function suiteLabel() {
  return process.env.NL_TEST_LABEL || 'local';
}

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
    const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    return http.exitCode === 0 && /^\d{3}$/.test(http.stdout.trim());
  }, { deadlineMs: BOOT_DEADLINE_MS, intervalMs: BOOT_INTERVAL_MS });
}

/** Boots a consumer image and returns the handle. */
async function bootConsumer(consumer, name) {
  const c = await startDetached({ image: consumer, name });
  await waitUntilReady(c);
  return c;
}

/** Reads one baked evidence file inside the booted consumer. */
async function readEvidence(c, file) {
  const out = await exec(c, ['bash', '-c', `cat /nl-test/${file}`]);
  return out.stdout.trim();
}

test('a separate shell-form RUN after init-build-env sees the production variables through the bash wrapper', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-shell-form',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image} AS builder`,
      'RUN init-build-env',
      // The guard makes the build fail when the variable is missing — the
      // passing build is the assertion.
      'RUN test -n "$NODE_ENV" || { echo "build-mode-variables: NODE_ENV is empty in the later shell-form RUN" >&2; exit 1; }',
      'RUN printf \'%s\' "$NODE_ENV" > /tmp/nl-shell-node-env.txt',
      'RUN test -n "$DOCKER_SERVICE_ABS_PATH" || { echo "build-mode-variables: DOCKER_SERVICE_ABS_PATH is empty in the later shell-form RUN" >&2; exit 1; }',
      'RUN printf \'%s\' "$DOCKER_SERVICE_ABS_PATH" > /tmp/nl-shell-abs-path.txt',
      `FROM ${image}`,
      'COPY --from=builder /tmp/nl-shell-node-env.txt /nl-test/shell-node-env.txt',
      'COPY --from=builder /tmp/nl-shell-abs-path.txt /nl-test/shell-abs-path.txt',
      '',
    ].join('\n'),
  });
  const c = await bootConsumer(consumer, 'build-mode-shell-form');
  try {
    const nodeEnv = await readEvidence(c, 'shell-node-env.txt');
    assert.equal(
      nodeEnv,
      'production',
      [
        'docs/common.md › "Variables in Later `RUN` Steps": a separate shell-form RUN after init-build-env sources the container-vars.sh snapshot through the bash wrapper and sees exactly the variables production will have.',
        `expected the derived NODE_ENV "production" in the shell-form RUN's baked evidence, got: ${JSON.stringify(nodeEnv)}`,
      ].join(' '),
    );
    const absPath = await readEvidence(c, 'shell-abs-path.txt');
    assert.notEqual(
      absPath,
      '',
      [
        'docs/common.md › "Variables in Later `RUN` Steps": later RUN steps see "same paths, same derived values" — the derived DOCKER_SERVICE_ABS_PATH reaches the shell-form RUN.',
        `expected a non-empty DOCKER_SERVICE_ABS_PATH in the shell-form RUN's baked evidence, got: ${JSON.stringify(absPath)}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('an exec-form RUN receives the variables through the wrapped binaries', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-exec-form',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image} AS builder`,
      'RUN init-build-env',
      'RUN ["node", "-e", "const fs=require(\'fs\'); if(!process.env.NODE_ENV){console.error(\'build-mode-variables: NODE_ENV is missing in the exec-form RUN\');process.exit(1);} fs.writeFileSync(\'/tmp/nl-exec-node-env.txt\', String(process.env.NODE_ENV));"]',
      `FROM ${image}`,
      'COPY --from=builder /tmp/nl-exec-node-env.txt /nl-test/exec-node-env.txt',
      '',
    ].join('\n'),
  });
  const c = await bootConsumer(consumer, 'build-mode-exec-form');
  try {
    const nodeEnv = await readEvidence(c, 'exec-node-env.txt');
    assert.equal(
      nodeEnv,
      'production',
      [
        'docs/common.md › "Variables in Later `RUN` Steps": an exec-form RUN only receives the variables through the env-wrapped binaries — the wrapped node started after init-build-env sources the snapshot.',
        `expected the derived NODE_ENV "production" via the wrapped node in the exec-form RUN, got: ${JSON.stringify(nodeEnv)}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a chained same-line RUN does not reach the outer shell', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-chained',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image} AS builder`,
      // The outer shell of this RUN starts before the snapshot exists, so
      // ${NODE_ENV} is empty in the RUN line itself (the documentation's own
      // example). NODE_ENV is a derived variable, not a Dockerfile ENV, so
      // the sentinel proves the snapshot did not reach the outer shell.
      'RUN init-build-env && printf \'%s\' "${NODE_ENV:-UNSET}" > /tmp/nl-chained-node-env.txt',
      `FROM ${image}`,
      'COPY --from=builder /tmp/nl-chained-node-env.txt /nl-test/chained-node-env.txt',
      '',
    ].join('\n'),
  });
  const c = await bootConsumer(consumer, 'build-mode-chained');
  try {
    const chained = await readEvidence(c, 'chained-node-env.txt');
    assert.equal(
      chained,
      'UNSET',
      [
        'docs/common.md › "Variables in Later `RUN` Steps": chaining in the same line only gives the variables to env-wrapped child processes — the outer shell started before the snapshot existed, so $NODE_ENV in the RUN line itself is empty.',
        `expected the sentinel "UNSET" in the chained RUN's baked evidence, got: ${JSON.stringify(chained)}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('the snapshot takes precedence over ENV lines declared after it and HOME is not part of the snapshot', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-snapshot-precedence',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image} AS builder`,
      'RUN init-build-env',
      'ENV NODE_ENV=development',
      'ENV HOME=/nl-test/home-after',
      // Shell-form RUN: the wrapper sources the snapshot taken at the
      // build-mode run, which wins over the ENV lines above.
      'RUN printf \'%s\' "$NODE_ENV" > /tmp/nl-shell-after-env.txt',
      // HOME is deliberately not part of the snapshot: the wrapper does not
      // override it, so the ENV value survives into the shell.
      'RUN printf \'%s\' "$HOME" > /tmp/nl-shell-home.txt',
      `FROM ${image}`,
      'COPY --from=builder /tmp/nl-shell-after-env.txt /nl-test/shell-after-env.txt',
      'COPY --from=builder /tmp/nl-shell-home.txt /nl-test/shell-home.txt',
      '',
    ].join('\n'),
  });
  const c = await bootConsumer(consumer, 'build-mode-snapshot-precedence');
  try {
    const nodeEnv = await readEvidence(c, 'shell-after-env.txt');
    assert.equal(
      nodeEnv,
      'production',
      [
        'docs/common.md › "Variables in Later `RUN` Steps": the snapshot takes precedence over ENV lines declared after it — the shell-form RUN sees the snapshot\'s NODE_ENV=production, not the later ENV NODE_ENV=development.',
        `expected "production" in the shell-form RUN's baked evidence, got: ${JSON.stringify(nodeEnv)}`,
      ].join(' '),
    );
    const home = await readEvidence(c, 'shell-home.txt');
    assert.equal(
      home,
      '/nl-test/home-after',
      [
        'docs/common.md › "Variables in Later `RUN` Steps": HOME is deliberately not part of the snapshot — the wrapper does not override it, so the ENV value declared after the build-mode run applies.',
        `expected the ENV HOME value "/nl-test/home-after" in the shell-form RUN's baked evidence, got: ${JSON.stringify(home)}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('the exec form re-runs after an ENV change', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-exec-rerun',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image} AS builder`,
      'RUN init-build-env',
      'ENV NODE_ENV=development',
      // The exec form does not go through the bash wrapper, so the re-run
      // regenerates the snapshot from the new ENV values.
      'RUN ["init-build-env"]',
      'RUN printf \'%s\' "$NODE_ENV" > /tmp/nl-after-rerun-shell.txt',
      'RUN ["node", "-e", "require(\'fs\').writeFileSync(\'/tmp/nl-after-rerun-exec.txt\', String(process.env.NODE_ENV));"]',
      `FROM ${image}`,
      'COPY --from=builder /tmp/nl-after-rerun-shell.txt /nl-test/after-rerun-shell.txt',
      'COPY --from=builder /tmp/nl-after-rerun-exec.txt /nl-test/after-rerun-exec.txt',
      '',
    ].join('\n'),
  });
  const c = await bootConsumer(consumer, 'build-mode-exec-rerun');
  try {
    const shell = await readEvidence(c, 'after-rerun-shell.txt');
    assert.equal(
      shell,
      'development',
      [
        'docs/common.md › "Variables in Later `RUN` Steps": to re-run after changing ENV, use the exec form RUN ["init-build-env"] — the regenerated snapshot carries the new value, and the later shell-form RUN sees it.',
        `expected "development" after the exec-form re-run (shell-form evidence), got: ${JSON.stringify(shell)}`,
      ].join(' '),
    );
    const execForm = await readEvidence(c, 'after-rerun-exec.txt');
    assert.equal(
      execForm,
      'development',
      [
        'docs/common.md › "Variables in Later `RUN` Steps": after the exec-form re-run the wrapped binaries see the regenerated snapshot too.',
        `expected "development" after the exec-form re-run (wrapped node evidence), got: ${JSON.stringify(execForm)}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

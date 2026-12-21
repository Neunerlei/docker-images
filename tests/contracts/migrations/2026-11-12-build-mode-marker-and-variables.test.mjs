// Builds: node-nginx
// Guide: docs/migration/2026-11-12-build-mode-marker-and-variables.md
// Tests: an image built with init-build-env refuses to boot with the documented error
// Tests: an image built with init-build-env --allow-boot boots with no deprecation warning
// Tests: the legacy build-mode invocation warns, stays bootable, and keeps the variables for later RUN steps
// Tests: work-data changes of a later RUN step survive boots after init-build-env --allow-boot
// Tests: repeated build-mode runs in one stage keep working and --allow-boot removes an earlier refusal marker

// Migration contract for the build mode marker and variables (2026-11-12).
//
// Documentation promises (docs/migration/2026-11-12-build-mode-marker-and-
// variables.md):
// - "What Changed": `init-build-env` writes the marker file
//   /container/build-mode.marker; booting an image that contains the marker
//   aborts with exit 1 and an explanatory error. `init-build-env --allow-boot`
//   runs the same build mode without writing the marker (the image stays
//   bootable), and no deprecation warning is promised for it.
// - "Who Is Affected": consumers using the legacy invocation
//   (`RUN /container/entrypoint/entrypoint.sh` without a command) keep
//   working — the image stays bootable — and every build-mode run logs a
//   deprecation warning pointing at the guide.
// - "Fixed": later `RUN` steps receive the container variables again — the
//   guide names `NODE_ENV` and `DOCKER_SERVICE_ABS_PATH` among them. Shell-form
//   `RUN` receives the variables via the bash wrapper
//   ("Notes": /bin/sh → wrapper → container-vars.sh), and `ENV` lines must be
//   declared before the build-mode run (the variables are a snapshot).
//
// Consumer setups (04-04): image form, three variants — `RUN init-build-env`;
// `RUN init-build-env --allow-boot`; the legacy invocation without a command;
// the legacy variant carries a later shell-form `RUN` step whose output proves
// the variables arrived.
//
// The deprecation warning of the legacy invocation is a property of the
// build-mode run itself, so it is observable wherever that invocation runs.
// The suite cannot capture `docker build` output (no recorded output, and the
// helper surface has no build-log capture), so the contract exercises the same
// no-command invocation at runtime: a container command of
// `/container/entrypoint/entrypoint.sh` makes the image's entrypoint run
// without a command — the exact invocation the guide deprecates. The run is
// attached; its streams carry the boot log before the command output and the
// warning lines (match lines, never whole streams).
//
// Literal phrases not stated by the documentation (found in the source, as
// the rules allow): none beyond the guide's own sentences — the abort phrase,
// the two deprecation warnings and the variable names come from the guide and
// the plan's 04-04 table; the NODE_ENV derivation from ENVIRONMENT is
// documented in docs/migration/2026-11-17-environment-pipeline.md ("the
// APP_ENV family ... derived from ENVIRONMENT").
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { buildConsumerImage } from '../../lib/image-build.mjs';
import { startDetached, runAttached, exec, remove } from '../../lib/containers.mjs';
import { waitUntilReady } from '../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../lib/boot-log.mjs';

function suiteLabel() {
  return process.env.NL_TEST_LABEL || 'local';
}

const ABORT_PHRASE = "Error: this image ran 'init-build-env' (build mode) during its build.";
const WARNING_PHRASE_INVOCATION = 'Warning: build mode was invoked by running the entrypoint without a command.';
const WARNING_PHRASE_DEPRECATED = "Warning: this is deprecated and will fail in a future release. Use the 'init-build-env' command instead.";
const GUIDE_URL = 'https://github.com/Neunerlei/docker-images/blob/main/docs/migration/2026-11-12-build-mode-marker-and-variables.md';
// The refusal marker, from the guide's "What Changed" ("writes a marker file,
// /container/build-mode.marker, into the image").
const REFUSAL_MARKER = '/container/build-mode.marker';

test('an image built with init-build-env refuses to boot with the documented error', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-marker',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      'RUN init-build-env',
      '',
    ].join('\n'),
  });
  const run = await runAttached({ image: consumer, name: 'build-mode-marker', cmd: ['true'] });
  assert.equal(
    run.exitCode,
    1,
    "migration guide 2026-11-12-build-mode-marker-and-variables.md: booting an image whose build ran 'init-build-env' aborts with exit 1; expected exit code 1, got "
      + run.exitCode,
  );
  assert.ok(
    run.stderr.includes(ABORT_PHRASE),
    [
      "migration guide 2026-11-12-build-mode-marker-and-variables.md: the refusal to boot prints the explanatory error.",
      `expected the phrase ${JSON.stringify(ABORT_PHRASE)} in the boot log, got:\n${run.stderr.slice(0, 2000)}`,
    ].join(' '),
  );
  assert.ok(
    run.stderr.includes(GUIDE_URL),
    [
      'migration guide 2026-11-12-build-mode-marker-and-variables.md: the refusal to boot points at the migration guide URL.',
      `expected ${JSON.stringify(GUIDE_URL)} in the boot log, got:\n${run.stderr.slice(0, 2000)}`,
    ].join(' '),
  );
});

test('an image built with init-build-env --allow-boot boots with no deprecation warning', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-allow-boot',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      'RUN init-build-env --allow-boot',
      '',
    ].join('\n'),
  });
  const c = await startDetached({ image: consumer, name: 'build-mode-allow-boot' });
  try {
    await waitUntilReady(c);
    // The guide promises the boot works and no deprecation warning is printed
    // for it: the warning set (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('the legacy build-mode invocation warns, stays bootable, and keeps the variables for later RUN steps', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // The consumer setup the guide documents: the legacy invocation as a RUN
  // without a command, with all ENV lines declared before it (the variables
  // are a snapshot), followed by a shell-form RUN step that receives the
  // variables via the bash wrapper. The later RUN step's output is baked into
  // the image and asserted at runtime: if the variables were missing from the
  // snapshot, the consumer image build itself would fail.
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-legacy',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      'ENV ENVIRONMENT=production',
      'RUN /container/entrypoint/entrypoint.sh',
      'RUN echo "$NODE_ENV" > /nl-test-build-vars.txt',
      '',
    ].join('\n'),
  });

  // (c) stays bootable: a normal boot of the legacy-built image reaches
  // readiness and prints no warning of its own.
  const c = await startDetached({ image: consumer, name: 'build-mode-legacy-boot' });
  try {
    await waitUntilReady(c);
    assertWarningSet(await bootLog(c), []);
    const varsFile = await exec(c, ['bash', '-c', 'cat /nl-test-build-vars.txt']);
    assert.equal(
      varsFile.stdout.trim(),
      'production',
      [
        'migration guide 2026-11-12-build-mode-marker-and-variables.md "Fixed": later shell-form RUN steps receive the container variables again — NODE_ENV (derived from ENVIRONMENT=production, docs/migration/2026-11-17-environment-pipeline.md) must reach the RUN step after the legacy build-mode run.',
        `expected "production" in /nl-test-build-vars.txt, got:\n${varsFile.stdout.trim()}`,
      ].join(' '),
    );
  } finally {
    await remove(c);
  }

  // The deprecation warning is a property of the build-mode invocation itself
  // (see the file comment): the same no-command invocation, exercised at
  // runtime as the container command, prints it on every run.
  const run = await runAttached({ image: consumer, name: 'build-mode-legacy-run', cmd: ['/container/entrypoint/entrypoint.sh'] });
  assert.equal(
    run.exitCode,
    0,
    'migration guide 2026-11-12-build-mode-marker-and-variables.md: the legacy invocation keeps working (exit 0); expected exit code 0, got '
      + run.exitCode,
  );
  assertWarningSet(
    { stdout: run.stdout, stderr: run.stderr },
    [WARNING_PHRASE_INVOCATION, WARNING_PHRASE_DEPRECATED],
  );
  assert.ok(
    run.stdout.includes(GUIDE_URL) || run.stderr.includes(GUIDE_URL),
    [
      'migration guide 2026-11-12-build-mode-marker-and-variables.md: the deprecation warning points at the migration guide URL.',
      `expected ${JSON.stringify(GUIDE_URL)} in the run output, got:\n${run.stdout.slice(0, 2000)}\n--- stderr:\n${run.stderr.slice(0, 2000)}`,
    ].join(' '),
  );
});

test('work-data changes of a later RUN step survive boots after init-build-env --allow-boot', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // The consumer setup the guide's "Who Is Affected" section describes: build
  // mode with the opt-out flag, then a later RUN step that writes into the
  // work data (/container/work/data). "Writes into the work data ... made by
  // RUN steps after the build-mode run survive boots, because the run syncs
  // the work data back into the pristine staging area and restores the
  // build-time symlink" — the boot resets the work data from the staging
  // area, and the staging area carries the build-time write.
  const buildMarker = '/container/work/data/nl-build-mode-survival-marker.txt';
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-work-data-survival',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      'RUN init-build-env --allow-boot',
      `RUN printf build-time-write > ${buildMarker}`,
      '',
    ].join('\n'),
  });
  const c = await startDetached({ image: consumer, name: 'build-mode-work-data' });
  try {
    // The image boots (not refused): reaching readiness is the proof.
    await waitUntilReady(c);
    const marker = await exec(c, ['bash', '-c', `cat ${buildMarker}; echo`]);
    assert.equal(
      marker.exitCode,
      0,
      'migration guide 2026-11-12-build-mode-marker-and-variables.md "Who Is Affected": the work-data file the later RUN step wrote must exist in the booted container; '
        + `expected cat to succeed (exit 0), got exit code ${marker.exitCode}${marker.stderr.trim() === '' ? '' : ` (stderr: ${marker.stderr.trim()})`}`,
    );
    assert.equal(
      marker.stdout,
      'build-time-write\n',
      [
        'migration guide 2026-11-12-build-mode-marker-and-variables.md "Who Is Affected": writes into the work data (/container/work/data) made by RUN steps after the build-mode run survive boots.',
        'expected the build-time content "build-time-write" in the booted container, got:',
        JSON.stringify(marker.stdout),
      ].join(' '),
    );
    // The boot carries no marker refusal and no deprecation warning: the
    // guide promises a clean boot for --allow-boot images — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('repeated build-mode runs in one stage keep working and --allow-boot removes an earlier refusal marker', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // The guide's "Notes": "Running init-build-env (with or without
  // --allow-boot) multiple times in the same stage keeps working; the marker
  // is simply rewritten or stays absent." The consumer image runs plain
  // build mode first (the marker is written), a later RUN step, then
  // init-build-env --allow-boot — the build succeeding is the first half of
  // the promise (buildConsumerImage fails the test when a RUN fails).
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'build-mode-repeated-runs',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      'RUN init-build-env',
      'RUN printf between-runs > /container/work/data/nl-between-runs.txt',
      'RUN init-build-env --allow-boot',
      '',
    ].join('\n'),
  });
  // The second half: the image boots — the refusal marker of the first run is
  // gone (an image with the marker aborts with exit 1 before the entrypoint
  // changes anything, per "What Changed").
  const c = await startDetached({ image: consumer, name: 'build-mode-repeated' });
  try {
    await waitUntilReady(c);
    const marker = await exec(c, ['bash', '-c', `test -e ${REFUSAL_MARKER}; echo "exit=$?"`]);
    assert.equal(
      marker.stdout.trim(),
      'exit=1',
      [
        `migration guide 2026-11-12-build-mode-marker-and-variables.md "Notes": repeated build-mode runs in one stage keep working, and the --allow-boot run leaves no refusal marker (the marker "is simply rewritten or stays absent").`,
        `expected test -e ${REFUSAL_MARKER} to fail in the booted image (exit=1, the marker of the plain run is gone), got:\n${marker.stdout.trim()}`,
      ].join(' '),
    );
    // The boot carries no deprecation warning: the last build-mode run of the
    // stage was an --allow-boot run, which the guide promises warning-free — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

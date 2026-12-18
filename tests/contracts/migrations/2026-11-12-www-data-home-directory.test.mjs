// Builds: nginx
// Guide: docs/migration/2026-11-12-www-data-home-directory.md
// Tests: a legacy dotfile at /var/www is bridged into the www-data home with the documented warning
// Tests: the www-data home is not part of the per-boot work-data reset

// Migration contract for the www-data home directory (2026-11-12).
//
// Documentation promises (docs/migration/2026-11-12-www-data-home-directory.md):
// - "What Changed": every process running as www-data gets the writable home
//   /container/work/www-data-home (CONTAINER_WWW_DATA_HOME_DIR), and the home
//   "is not part of the per-boot work-data reset, so caches and dotfiles
//   survive restarts".
// - "Dotfiles under /var/www": each dot-entry in /var/www that does not exist
//   in the new home is bridged as a symlink at boot, with a deprecation
//   warning, and stays readable through it.
//
// Consumer setups (04-04): run form — one file copied into the container at
// /var/www/.npmrc before the boot (a copy, never a bind mount); image form —
// a consumer image that bakes a file into the home at build time, whose
// presence at runtime proves the home sits outside the per-boot work-data
// reset (docs/migration/2026-11-12-build-mode-marker-and-variables.md: every
// boot resets work/data from the pristine build-time staging area).
//
// Literal phrases not stated by the documentation (found in the source, as
// the rules allow): the boot log prints the literal line
// "Resetting work data from the staging area" on every boot — asserted as the
// control that the reset ran in the very boot the baked file survived.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { buildConsumerImage } from '../../lib/image-build.mjs';
import { createConsumerSetup } from '../../lib/consumer-setup.mjs';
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

const WARNING_PHRASE_BRIDGE = "Warning: bridging legacy '/var/www/.npmrc' into the www-data home. Deprecated — move it to '/container/work/www-data-home'.";
const GUIDE_URL = 'https://github.com/Neunerlei/docker-images/blob/main/docs/migration/2026-11-12-www-data-home-directory.md';
const NPMRC_CONTENT = 'registry=https://registry.example\n';

test('a legacy dotfile at /var/www is bridged into the www-data home with the documented warning', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = createConsumerSetup({
    files: { '/var/www/.npmrc': NPMRC_CONTENT },
  });
  const c = await startDetached({
    image,
    name: 'www-home-bridge',
    custom: setup,
  });
  try {
    await waitUntilReady(c);

    // The home exists on boot (docs/common.md › "The www-data Home Directory";
    // the guide states the path /container/work/www-data-home).
    const home = await exec(c, ['bash', '-c', 'test -d /container/work/www-data-home']);
    assert.equal(
      home.exitCode,
      0,
      'migration guide 2026-11-12-www-data-home-directory.md "What Changed": the www-data home /container/work/www-data-home exists on boot; expected exit code 0, got '
        + home.exitCode,
    );

    // The dotfile is bridged as a symlink and stays readable through it.
    const symlink = await exec(c, ['bash', '-c', 'test -L /container/work/www-data-home/.npmrc']);
    assert.equal(
      symlink.exitCode,
      0,
      'migration guide 2026-11-12-www-data-home-directory.md "Dotfiles under /var/www": the legacy dotfile /var/www/.npmrc is bridged as a symlink into the www-data home; expected exit code 0, got '
        + symlink.exitCode,
    );
    const readable = await exec(c, ['bash', '-c', 'cat /container/work/www-data-home/.npmrc']);
    assert.equal(
      readable.stdout,
      NPMRC_CONTENT,
      'migration guide 2026-11-12-www-data-home-directory.md: the bridged dotfile stays readable through the home; expected the .npmrc content, got:\n'
        + JSON.stringify(readable.stdout),
    );

    assertWarningSet(await bootLog(c), [WARNING_PHRASE_BRIDGE]);
    assert.ok(
      (await bootLog(c)).stderr.includes(GUIDE_URL) || (await bootLog(c)).stdout.includes(GUIDE_URL),
      [
        'migration guide 2026-11-12-www-data-home-directory.md: the bridge warning points at the migration guide URL.',
        `expected ${JSON.stringify(GUIDE_URL)} in the boot log`,
      ].join(' '),
    );
  } finally {
    await remove(c);
  }
});

test('the www-data home is not part of the per-boot work-data reset', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // Content baked into the home at image build time must still exist at
  // runtime: the per-boot work-data reset (which runs on every boot) wipes
  // work/data from the staging area, and the home sits outside it.
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'www-home-reset',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      'RUN mkdir -p /container/work/www-data-home && printf \'baked-home-content\' > /container/work/www-data-home/baked-home.txt',
      '',
    ].join('\n'),
  });
  const c = await startDetached({ image: consumer, name: 'www-home-reset' });
  try {
    await waitUntilReady(c);
    // The control: the reset ran in this very boot (the literal boot-log line,
    // found in the source — the docs do not print it).
    const log = await bootLog(c);
    assert.ok(
      log.stdout.includes('Resetting work data from the staging area') || log.stderr.includes('Resetting work data from the staging area'),
      [
        'migration guide 2026-11-12-www-data-home-directory.md "What Changed": the per-boot work-data reset must have run in this boot for the survival assertion below to be meaningful.',
        'expected the boot log line "Resetting work data from the staging area", got:\n'
          + log.stdout.slice(0, 2000),
      ].join(' '),
    );
    const baked = await exec(c, ['bash', '-c', 'cat /container/work/www-data-home/baked-home.txt']);
    assert.equal(
      baked.stdout,
      'baked-home-content',
      'migration guide 2026-11-12-www-data-home-directory.md "What Changed": the home "is not part of the per-boot work-data reset, so caches and dotfiles survive restarts" — content baked into the home at build time survives the boot; expected "baked-home-content", got:\n'
        + JSON.stringify(baked.stdout),
    );
    // No documentation promise announces a warning for this boot: the warning
    // set (04-03-contracts.md) is empty — [].
    assertWarningSet(log, []);
  } finally {
    await remove(c);
  }
});

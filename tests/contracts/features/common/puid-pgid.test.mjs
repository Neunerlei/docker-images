// Builds: nginx
// Spec: docs/nginx.md › "Configuration via Environment Variables"
// Spec: docs/common.md › "Running on a Read-Only Filesystem"
// Tests: PUID and PGID remap the www-data user to the given ids
// Tests: PUID and PGID with a read-only root filesystem abort with the documented sentence
// Tests: PUID=33 and PGID=33 keep booting on a read-only root filesystem

// Feature contract for PUID/PGID (area 3.6, shared behaviour on the reference
// image nginx). Documentation promises:
// - docs/nginx.md › "Configuration via Environment Variables" › rows `PUID` /
//   `PGID`: "The user ID to run processes as (`www-data`). Useful for matching
//   host file permissions." (default 33 each) — the remap changes the ids of
//   the www-data user.
// - docs/common.md › "Running on a Read-Only Filesystem" (PUID/PGID
//   limitation): "the `PUID`/`PGID` user remapping ... is **not supported** on
//   a read-only root filesystem — the remap rewrites `/etc/passwd`/`/etc/group`
//   ..., which cannot be written there. The boot detects this in the user-setup
//   step and aborts cleanly — `[ENTRYPOINT.user-setup] Error: PUID/PGID are not
//   supported with a read-only root filesystem (cannot update /etc/passwd and
//   /etc/group). Aborting.` (exit 1) ... The exception: `PUID=33`/`PGID=33`
//   (the ids `www-data` already has) needs no write at all and keeps booting."
//
// The read-only boots follow the documented Docker command: the root
// filesystem read-only, the runtime directories (/run, /tmp, /var/lib/nginx,
// /var/log/nginx) as tmpfs, and a writable named volume at /container/work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, runAttached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

// Boot readiness values are per contract and generous (04-02, "Waiting").
const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

// The abort sentence, quoted verbatim from docs/common.md › "Running on a
// Read-Only Filesystem" (PUID/PGID limitation).
const ABORT_SENTENCE = '[ENTRYPOINT.user-setup] Error: PUID/PGID are not supported with a read-only root filesystem (cannot update /etc/passwd and /etc/group). Aborting.';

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

/** The mounts of the documented read-only boot: tmpfs runtime dirs + work volume. */
function readOnlyMounts() {
  return [
    { type: 'tmpfs', target: '/run' },
    { type: 'tmpfs', target: '/tmp' },
    { type: 'tmpfs', target: '/var/lib/nginx' },
    { type: 'tmpfs', target: '/var/log/nginx' },
    { type: 'volume', name: 'work', target: '/container/work' },
  ];
}

test('PUID and PGID remap the www-data user to the given ids', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The documented use: match host file permissions. 1000/1000 differs from
  // the built-in 33/33, so the remap must have rewritten the passwd/group
  // entries of www-data.
  const c = await startDetached({ image, name: 'puid-pgid-remap', env: { PUID: '1000', PGID: '1000' } });
  try {
    await waitUntilReady(c);
    const uid = await exec(c, ['bash', '-c', 'id -u www-data']);
    assert.equal(
      uid.stdout.trim(),
      '1000',
      'docs/nginx.md › "Configuration via Environment Variables" › row PUID: the user ID to run processes as — www-data is remapped to PUID=1000; expected "1000", got:\n'
        + JSON.stringify(uid.stdout.trim()),
    );
    const gid = await exec(c, ['bash', '-c', 'id -g www-data']);
    assert.equal(
      gid.stdout.trim(),
      '1000',
      'docs/nginx.md › "Configuration via Environment Variables" › row PGID: the group ID to run processes as — the www-data group is remapped to PGID=1000; expected "1000", got:\n'
        + JSON.stringify(gid.stdout.trim()),
    );
    // No documentation promise announces a warning for this boot (the
    // remapped ids collide with no existing user or group): [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('PUID and PGID with a read-only root filesystem abort with the documented sentence', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // An attached run: the entrypoint aborts (exit 1) in the user-setup step —
  // the remap cannot rewrite /etc/passwd and /etc/group on the read-only root.
  const run = await runAttached({
    image,
    name: 'puid-pgid-ro-abort',
    cmd: ['true'],
    env: { PUID: '1000', PGID: '1000' },
    readOnly: true,
    mounts: readOnlyMounts(),
  });
  assert.equal(
    run.exitCode,
    1,
    'docs/common.md › "Running on a Read-Only Filesystem" (PUID/PGID limitation): a boot with PUID/PGID on a read-only root filesystem aborts with exit code 1; expected exit code 1, got '
      + run.exitCode,
  );
  // The abort prints exactly one classified line — the documented sentence
  // (it carries the Error marker). The warning-set bijection
  // (04-03-contracts.md) asserts it, like the sibling abort contracts do.
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, [ABORT_SENTENCE]);
});

test('PUID=33 and PGID=33 keep booting on a read-only root filesystem', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The documented exception: the ids www-data already has need no write to
  // /etc, so the read-only boot keeps working — readiness and HTTP prove it.
  const c = await startDetached({
    image,
    name: 'puid-pgid-ro-33',
    env: { PUID: '33', PGID: '33' },
    readOnly: true,
    mounts: readOnlyMounts(),
  });
  try {
    await waitUntilReady(c);
    const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    assert.equal(
      http.stdout.trim(),
      '200',
      'docs/common.md › "Running on a Read-Only Filesystem" (PUID/PGID limitation): PUID=33/PGID=33 needs no write at all and keeps booting on a read-only root filesystem — the container serves HTTP; expected "200", got "'
        + http.stdout.trim() + '" (curl exit code ' + http.exitCode + ')',
    );
    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

// Builds: nginx
// Spec: docs/nginx.md › "Configuration via Environment Variables"
// Tests: missing USER_OWNED_DIRECTORIES entries are created and owned by www-data
// Tests: an existing USER_OWNED_DIRECTORIES entry is given to www-data

// Feature contract for USER_OWNED_DIRECTORIES (area 3.6, shared behaviour on
// the reference image nginx). docs/nginx.md › "Configuration via Environment
// Variables" › row `USER_OWNED_DIRECTORIES`: "Additional directories (space
// separated) that should be owned by the `www-data` user, e.g. for mounted
// volumes the application writes into. They are created when missing."
//
// Ownership is read with `stat -c '%u:%g'`: the ids www-data already has are
// 33/33 (docs/common.md › "Running on a Read-Only Filesystem" names 33/33 as
// the ids of www-data; the PUID/PGID rows of the same table default to 33).
// The pre-existing case mounts a tmpfs at the declared path — the suite-created
// directory the row's "mounted volumes" example stands in for (root-owned
// until the entrypoint hands it over).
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

test('missing USER_OWNED_DIRECTORIES entries are created and owned by www-data', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // Two space-separated paths, neither of which exists in the image: both must
  // be created ("They are created when missing") and owned by www-data (ids
  // 33/33).
  const c = await startDetached({
    image,
    name: 'user-owned-dirs',
    env: { USER_OWNED_DIRECTORIES: '/srv/app-uploads /srv/app-data' },
  });
  try {
    await waitUntilReady(c);
    const stat = await exec(c, ['bash', '-c', 'stat -c "%n %u:%g %F" /srv/app-uploads /srv/app-data']);
    assert.equal(
      stat.exitCode,
      0,
      'docs/nginx.md › "Configuration via Environment Variables" › row USER_OWNED_DIRECTORIES: missing entries are created; expected exit code 0 from stat over both paths, got '
        + stat.exitCode + (stat.stderr.trim() === '' ? '' : `, stderr: ${stat.stderr.trim()}`),
    );
    for (const path of ['/srv/app-uploads', '/srv/app-data']) {
      const line = stat.stdout.split('\n').find((entry) => entry.startsWith(path + ' '));
      assert.ok(
        line !== undefined,
        'docs/nginx.md › "Configuration via Environment Variables" › row USER_OWNED_DIRECTORIES: the created directory '
          + path + ' is reported by stat; expected a stat line, got:\n' + stat.stdout,
      );
      assert.match(
        line,
        new RegExp('^' + path.replace(/\//g, '\\/') + ' 33:33 directory$'),
        'docs/nginx.md › "Configuration via Environment Variables" › row USER_OWNED_DIRECTORIES: '
          + path + ' is created when missing and owned by www-data (33:33); expected "33:33 directory", got:\n'
          + JSON.stringify(line),
      );
    }
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('an existing USER_OWNED_DIRECTORIES entry is given to www-data', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The row's use case: a mounted directory the application writes into. The
  // tmpfs at /srv/app-data exists before the entrypoint runs (owned by
  // root) — listing it must hand ownership to www-data.
  const c = await startDetached({
    image,
    name: 'user-owned-dirs-existing',
    env: { USER_OWNED_DIRECTORIES: '/srv/app-data' },
    mounts: [{ type: 'tmpfs', target: '/srv/app-data' }],
  });
  try {
    await waitUntilReady(c);
    const stat = await exec(c, ['bash', '-c', 'stat -c "%n %u:%g %F" /srv/app-data']);
    assert.match(
      stat.stdout,
      /^\/srv\/app-data 33:33 directory$/m,
      'docs/nginx.md › "Configuration via Environment Variables" › row USER_OWNED_DIRECTORIES: an existing directory that should be owned by www-data (a mounted directory the application writes into) is given to www-data (33:33); expected "33:33 directory", got:\n'
        + JSON.stringify(stat.stdout.trim()),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

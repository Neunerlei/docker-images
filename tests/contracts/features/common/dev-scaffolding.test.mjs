// Builds: nginx
// Spec: docs/common.md › "The ENVIRONMENT Switch"
// Spec: docs/common.md › "The Custom Directory"
// Spec: docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)"
// Tests: development scaffolds the customization skeleton on an empty custom mount
// Tests: a production boot leaves an empty custom mount empty

// Feature contract for the dev-mode custom-directory scaffolding.
//
// Documentation promises:
// - docs/common.md › "The ENVIRONMENT Switch": ENVIRONMENT drives "the dev-mode
//   scaffolding described below"; "In development, mounting an empty
//   /container/custom directory is enough to get the full customization
//   skeleton created for you on boot, so you can discover the available
//   directories by looking at them." The customization skeleton is the tree of
//   docs/common.md › "The Custom Directory": env/, nginx/ with global/ and
//   location/, certs/, entrypoint/, plus the image-specific part the nginx
//   documentation adds for this image: nginx/proxy/ (docs/nginx.md › "1.2
//   Per-Service Snippets (Proxy Mode Only)").
// - The negative case: the scaffolding is the dev-mode scaffolding, so a
//   production boot (ENVIRONMENT unset) leaves an empty custom mount empty.
//
// The empty /container/custom directory is a suite-created volume (the mounts
// field of the container helpers creates it under the suite namespace and
// registers it for cleanup): the scaffolder writes into the mount as root, so a
// bind mount of a suite temporary directory would leave root-owned files the
// runner's cleanup cannot remove. A fresh volume is an empty mounted directory,
// which is what the documentation promises.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

// Boot readiness values are per contract and generous (04-02, "Waiting"):
// the deadline is a timeout, not an expectation; no test asserts durations.
const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

/** Readiness: every supervisord program RUNNING and the HTTP probe answering. */
async function waitUntilReady(c) {
  let lastStatus = null;
  await pollUntil(async () => {
    const status = await exec(c, ['supervisorctl', 'status']);
    if (/is not running/i.test(status.stderr)) {
      // Fail at once with a named reason when the container died during boot;
      // the last supervisord status table rides along in the message.
      // retryable === false makes pollUntil rethrow instead of retrying until
      // the deadline.
      const stopped = `the container ${c.name} stopped during boot: ${status.stderr.trim()}`;
      throw Object.assign(
        new Error(lastStatus === null ? stopped : `${stopped}\nlast supervisord status table:\n${lastStatus}`),
        { retryable: false },
      );
    }
    const table = programs(status.stdout);
    if (table.length === 0) return false; // supervisord is not answering yet; keep polling
    if (!table.every((line) => /\bRUNNING\b/.test(line))) {
      // Not every program is RUNNING: the whole status table rides in the
      // message. pollUntil records the error and retries it, so the deadline
      // error carries it. A program in a terminal state (FATAL, EXITED or
      // STOPPED) never recovers, so that error is rethrown at once
      // (retryable === false); STARTING, BACKOFF and UNKNOWN keep polling.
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

/** The directories /container/custom contains, sorted, one per line. */
async function customDirectoryEntries(c) {
  const listing = await exec(c, ['bash', '-c', 'find /container/custom -mindepth 1 -maxdepth 2 -type d | sort']);
  return listing.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

function programs(statusOutput) {
  return statusOutput.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

test('development scaffolds the customization skeleton on an empty custom mount', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // An empty custom directory: a fresh suite-created volume at
  // /container/custom (the mount itself provides the empty directory).
  const c = await startDetached({
    image,
    name: 'dev-scaffolding',
    env: { ENVIRONMENT: 'development' },
    mounts: [{ type: 'volume', name: 'custom-skeleton', target: '/container/custom' }],
  });
  try {
    await waitUntilReady(c);

    // The documented customization skeleton (docs/common.md › "The Custom
    // Directory"), plus the image-specific nginx/proxy/ of docs/nginx.md ›
    // "1.2 Per-Service Snippets (Proxy Mode Only)".
    const expected = [
      '/container/custom/certs',
      '/container/custom/entrypoint',
      '/container/custom/env',
      '/container/custom/nginx',
      '/container/custom/nginx/global',
      '/container/custom/nginx/location',
      '/container/custom/nginx/proxy',
    ];
    const actual = await customDirectoryEntries(c);
    const missing = expected.filter((dir) => !actual.includes(dir));
    assert.deepEqual(
      missing,
      [],
      [
        'docs/common.md › "The ENVIRONMENT Switch" / "The Custom Directory": in development, an empty /container/custom mount is enough to get the full customization skeleton created on boot, so the available directories can be discovered by looking at them.',
        `expected the skeleton directories ${JSON.stringify(expected)} to exist, missing: ${JSON.stringify(missing)}`,
        `actual directory listing:\n${actual.join('\n')}`,
      ].join('\n'),
    );
    // No documentation promise announces a warning for the dev-mode
    // scaffolding boot: the warning set (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a production boot leaves an empty custom mount empty', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const c = await startDetached({
    image,
    name: 'dev-scaffolding-prod',
    mounts: [{ type: 'volume', name: 'custom-skeleton-prod', target: '/container/custom' }],
  });
  try {
    await waitUntilReady(c);
    const actual = await customDirectoryEntries(c);
    assert.deepEqual(
      actual,
      [],
      [
        'docs/common.md › "The ENVIRONMENT Switch": the scaffolding is the dev-mode scaffolding ("In development, mounting an empty /container/custom directory is enough to get the full customization skeleton created"), so a production boot does not scaffold.',
        'expected an empty /container/custom on a production boot, got:',
        actual.join('\n') === '' ? '(empty)' : actual.join('\n'),
      ].join('\n'),
    );
    // No documentation promise announces a warning for the production boot:
    // the warning set (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

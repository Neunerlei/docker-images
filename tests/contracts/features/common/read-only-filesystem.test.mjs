// Builds: nginx
// Spec: docs/common.md › "Running on a Read-Only Filesystem"
// Spec: docs/common.md › "The www-data Home Directory"
// Spec: docs/nginx.md › "Default index.html"
// Tests: a read-only root with tmpfs runtime directories and a writable work volume boots and serves
// Tests: work data resets to the staging state on every boot and the www-data home survives restarts
// Tests: the www-data home is the HOME of www-data processes

// Feature contract for the read-only root filesystem (area 3.6, shared
// behaviour on the reference image nginx). Documentation promises:
// - docs/common.md › "Running on a Read-Only Filesystem": the images support
//   `docker run --read-only`; everything the container writes at runtime goes
//   to /container/work (mount it writable) and the runtime directories /run,
//   /tmp, /var/lib/nginx, /var/log/nginx (mount them as tmpfs) — the
//   documented Docker command in that section.
// - "the entrypoint seeds it from the image's pristine build state
//   (/container/work-data-staging) on every boot, and resets it to that state
//   on every restart, so stale configuration from a previous boot is always
//   discarded. The writable home of the `www-data` service user
//   (/container/work/www-data-home ...) lives here too; it is **not** reset, so
//   caches and dotfiles survive restarts".
// - docs/common.md › "The www-data Home Directory": "Every process running as
//   `www-data` ... gets the writable home **`/container/work/www-data-home`**
//   (`CONTAINER_WWW_DATA_HOME_DIR` ...)" and "Processes launched via `gosu`
//   ... derive `HOME` from the `www-data` passwd entry automatically".
// - docs/nginx.md › "Default index.html": a static-mode boot serves the
//   default index.html (`<title>NGINX</title>`).
//
// Literals the documentation does not state (read in the source, as the rules
// allow): the boot log announces the reset with the line "Resetting work data
// from the staging area" — asserted as the control that the reset ran in the
// observed boots. The reset replaces the work data (/container/work/data) with
// the staging state.
//
// The reset/survival test needs a work mount that persists across two boots of
// the contract file: a named volume cannot be shared by two containers here
// (the mounts helper creates one volume per declared mount, so two specs with
// the same slug yield two volumes). The suite-legal alternative is a bind
// mount of a suite-created directory under the operating system's temporary
// directory (04-02-build-and-environment.md: "The only bind mounts are
// directories the suite created under its temporary directory") — the same
// class of writable work mount the documentation describes ("it may start
// empty (tmpfs, `emptyDir`)"). The boots-and-serves test and the HOME test use
// the documented named volume.
//
// The bind-mounted work directory ends the contract holding files the
// entrypoint created as root, which the runner's temporary-directory cleanup
// (run as the invoking user) could not unlink. So the test hands the tree back
// before it ends: the last docker exec of the test runs
// `chmod -R a+rwx /container/work` inside the still-running container, on every
// path (an assertion failure included), before the containers are removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

// Boot readiness values are per contract and generous (04-02, "Waiting").
const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

const RESET_CONTROL_LINE = 'Resetting work data from the staging area';
const STALE_WORK_FILE = '/container/work/data/stale-config.txt';
const HOME_CACHE_FILE = '/container/work/www-data-home/.my-cache-file';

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

/** The runtime-directory tmpfs mounts of the documented read-only boot. */
function runtimeTmpfsMounts() {
  return [
    { type: 'tmpfs', target: '/run' },
    { type: 'tmpfs', target: '/tmp' },
    { type: 'tmpfs', target: '/var/lib/nginx' },
    { type: 'tmpfs', target: '/var/log/nginx' },
  ];
}

test('a read-only root with tmpfs runtime directories and a writable work volume boots and serves', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The documented Docker command of docs/common.md › "Running on a Read-Only
  // Filesystem": --read-only, the four runtime directories as tmpfs, and a
  // named volume at /container/work.
  const c = await startDetached({
    image,
    name: 'read-only-boot',
    readOnly: true,
    mounts: [...runtimeTmpfsMounts(), { type: 'volume', name: 'work', target: '/container/work' }],
  });
  try {
    await waitUntilReady(c);
    const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    assert.equal(
      http.stdout.trim(),
      '200',
      'docs/common.md › "Running on a Read-Only Filesystem": a read-only root with tmpfs runtime directories and a writable work volume boots and serves HTTP; expected "200", got "'
        + http.stdout.trim() + '" (curl exit code ' + http.exitCode + ')',
    );
    const body = await exec(c, ['curl', '-s', 'http://127.0.0.1/']);
    assert.ok(
      body.stdout.includes('<title>NGINX</title>'),
      [
        'docs/nginx.md › "Default index.html": on a read-only static-mode boot the image serves its default index.html page.',
        `expected the default page marker "<title>NGINX</title>" in the response body, got:\n${body.stdout.slice(0, 2000)}`,
      ].join(' '),
    );
    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('work data resets to the staging state on every boot and the www-data home survives restarts', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // A writable work mount that persists across two boots of this contract
  // file: a bind mount of a suite-created directory (see the file header for
  // why the named volume of the documented command is not shareable here).
  const workDir = createConsumerSetup({ files: {}, env: {} });
  const mounts = [...runtimeTmpfsMounts(), { type: 'bind', source: workDir.dir, target: '/container/work' }];
  let first = null;
  let second = null;
  try {
    // First boot: stale work data and a home cache file are written into the
    // work mount. Both must be readable right away (the writes landed).
    first = await startDetached({ image, name: 'read-only-reset-1', readOnly: true, mounts });
    await waitUntilReady(first);
    // The control: the reset ran in this very boot (the literal boot-log line,
    // found in the source — the docs do not print it).
    const log = await bootLog(first);
    assert.ok(
      log.stdout.includes(RESET_CONTROL_LINE) || log.stderr.includes(RESET_CONTROL_LINE),
      [
        'docs/common.md › "Running on a Read-Only Filesystem": the entrypoint resets the work data from the staging area on every boot — the control that the reset ran in the observed boots.',
        `expected the boot log line ${JSON.stringify(RESET_CONTROL_LINE)}, got:\n${log.stdout.slice(0, 2000)}`,
      ].join(' '),
    );
    const write = await exec(first, [
      'bash', '-c',
      `printf stale-config > ${STALE_WORK_FILE} && printf cached-home > ${HOME_CACHE_FILE} && cat ${STALE_WORK_FILE} && echo && cat ${HOME_CACHE_FILE} && echo`,
    ]);
    assert.equal(
      write.stdout,
      'stale-config\ncached-home\n',
      'docs/common.md › "Running on a Read-Only Filesystem": the work mount is writable on the read-only root — the stale work-data file and the home cache file were written and read back; expected "stale-config\\ncached-home\\n", got:\n'
        + JSON.stringify(write.stdout) + (write.stderr.trim() === '' ? '' : `, stderr: ${write.stderr.trim()}`),
    );
    assertWarningSet(log, []);

    // Second boot on the same work mount (the first container stays alive
    // until the handback below — it is the only writer that can make the
    // root-owned work files removable again): the stale work-data file is
    // discarded (the reset restored the staging state), the www-data home is
    // not part of the reset and keeps its content.
    second = await startDetached({ image, name: 'read-only-reset-2', readOnly: true, mounts });
    await waitUntilReady(second);
    const stale = await exec(second, ['bash', '-c', `test -e ${STALE_WORK_FILE}; echo "exit=$?"`]);
    assert.equal(
      stale.stdout.trim(),
      'exit=1',
      'docs/common.md › "Running on a Read-Only Filesystem": the work data resets to the staging state on every restart, so stale configuration from a previous boot is always discarded — '
        + STALE_WORK_FILE + ' must not exist in the second boot; expected test -e to fail (exit=1), got:\n'
        + JSON.stringify(stale.stdout.trim()),
    );
    const workData = await exec(second, ['bash', '-c', 'test -d /container/work/data; echo "exit=$?"']);
    assert.equal(
      workData.stdout.trim(),
      'exit=0',
      'docs/common.md › "Running on a Read-Only Filesystem": the reset re-created the work data from the staging area; expected test -d /container/work/data to succeed (exit=0), got:\n'
        + JSON.stringify(workData.stdout.trim()),
    );
    const home = await exec(second, ['bash', '-c', `cat ${HOME_CACHE_FILE}; echo`]);
    assert.equal(
      home.stdout,
      'cached-home\n',
      'docs/common.md › "Running on a Read-Only Filesystem": the www-data home is not reset, so caches and dotfiles survive restarts — the home cache file of the first boot is still there with its content; expected "cached-home\\n", got:\n'
        + JSON.stringify(home.stdout) + (home.stderr.trim() === '' ? '' : `, stderr: ${home.stderr.trim()}`),
    );
    assertWarningSet(await bootLog(second), []);
  } finally {
    // The handback (see the file header): make every root-owned file of the
    // work mount removable for the runner's temporary-directory cleanup, then
    // remove the containers. One container is still running on every path —
    // an assertion failure included.
    for (const c of [second, first]) {
      if (c === null) continue;
      try {
        await exec(c, ['bash', '-c', 'chmod -R a+rwx /container/work']);
      } catch {
        // The container died before the handback; the runner's leftover sweep
        // of the next run is the safety net for the temporary directory.
      }
      await remove(c);
    }
  }
});

test('the www-data home is the HOME of www-data processes', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // docs/common.md › "The www-data Home Directory": every process running as
  // www-data gets the writable home /container/work/www-data-home, and
  // processes launched via gosu derive HOME from the www-data passwd entry —
  // both observables must name the documented path, on the read-only boot
  // where the home lives on the writable work volume.
  const c = await startDetached({
    image,
    name: 'read-only-home',
    readOnly: true,
    mounts: [...runtimeTmpfsMounts(), { type: 'volume', name: 'work', target: '/container/work' }],
  });
  try {
    await waitUntilReady(c);
    const gosuHome = await exec(c, ['bash', '-c', 'gosu www-data printenv HOME']);
    assert.equal(
      gosuHome.stdout.trim(),
      '/container/work/www-data-home',
      'docs/common.md › "The www-data Home Directory": a process launched via gosu as www-data gets HOME=/container/work/www-data-home; expected "/container/work/www-data-home", got:\n'
        + JSON.stringify(gosuHome.stdout.trim()) + (gosuHome.exitCode !== 0 ? ` (exit code ${gosuHome.exitCode})` : ''),
    );
    const passwdHome = await exec(c, ['bash', '-c', 'getent passwd www-data | cut -d: -f6']);
    assert.equal(
      passwdHome.stdout.trim(),
      '/container/work/www-data-home',
      'docs/common.md › "The www-data Home Directory": processes derive HOME from the www-data passwd entry — its home field is the documented home; expected "/container/work/www-data-home", got:\n'
        + JSON.stringify(passwdHome.stdout.trim()),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

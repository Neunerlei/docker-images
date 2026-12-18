// Builds: python-nginx
// Spec: docs/python-nginx.md › "The Shell Environment and the Bash Wrapper"
// Spec: docs/python-nginx.md › "Installing Custom Dependencies"
// Tests: python is env-wrapped and container values take precedence over inline overrides
// Tests: _python is the original binary and keeps an inline override
// Tests: pip always runs as www-data
// Tests: _pip is the original binary and runs as the invoking user

// Feature contract for the python-nginx wrapped CLIs (area 3.10, task 3.10.3).
//
// Documentation promises:
// - docs/python-nginx.md › "The Shell Environment and the Bash Wrapper":
//   "python and pip are env-wrapped the same way (_python/_pip for the
//   originals), so the container values take precedence over inline overrides
//   like FLASK_ENV=testing python … here too. pip additionally always runs as
//   www-data, since the virtual environment belongs to that user."
// - docs/python-nginx.md › "Installing Custom Dependencies": "pip always runs
//   as www-data (the venv belongs to it), so the install needs no gosu."
//
// The variables are observed through the CLIs themselves (python -c). The
// pip www-data promise is observed with a wheel the contract builds inside
// the container (python's own zipfile module, deterministic bytes): pip
// installs it with --target into a fresh directory, and the uid owning the
// installed file is the uid pip ran as — 33 under the documented promise.
// The unified wrapper is the only mechanism behind both the www-data switch
// and the env re-sourcing of pip, so the uid is its observable; the env-wrap
// half alone has no separate observable on pip's own surface (pip exposes no
// container-known variable). docker exec is always called with -i by the
// helper.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

const WHEEL_PATH = '/tmp/whoamiprobe-0.0.1-py3-none-any.whl';
// Builds a minimal valid wheel (dist-info with METADATA, WHEEL and a hash
// RECORD) inside the container, from declared content only.
const WHEEL_BUILDER = `
import hashlib, zipfile
pkg = 'whoamiprobe'
files = {
    pkg + '/__init__.py': '__version__ = "0.0.1"\\n',
    pkg + '.dist-info/METADATA': 'Metadata-Version: 2.1\\nName: whoamiprobe\\nVersion: 0.0.1\\n',
    pkg + '.dist-info/WHEEL': 'Wheel-Version: 1.0\\nGenerator: nl-test\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n',
}
files[pkg + '.dist-info/RECORD'] = '\\n'.join(
    name + ',sha256=' + hashlib.sha256(data.encode()).hexdigest() + ',' + str(len(data))
    for name, data in files.items()
) + '\\n' + pkg + '.dist-info/RECORD,,\\n'
with zipfile.ZipFile('${WHEEL_PATH}', 'w') as z:
    for name, data in files.items():
        z.writestr(name, data)
print('wheel written')
`;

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

/** Installs the probe wheel with the given pip command and returns the uid owning the installed file. */
async function installedFileUid(c, pipCommand) {
  const build = await exec(c, ['python', '-c', WHEEL_BUILDER]);
  assert.equal(
    build.exitCode,
    0,
    `test setup: building the probe wheel inside the container failed: ${build.stderr.trim()}`,
  );
  const install = await exec(c, [...pipCommand, 'install', '--no-index', '--no-deps', '--target', '/tmp/nl-pip-target-probe', WHEEL_PATH]);
  assert.equal(
    install.exitCode,
    0,
    `test setup: ${pipCommand[0]} install of the probe wheel failed: ${install.stderr.trim()}`,
  );
  const stat = await exec(c, ['stat', '-c', '%u', '/tmp/nl-pip-target-probe/whoamiprobe/__init__.py']);
  return stat.stdout.trim();
}

test('python is env-wrapped and container values take precedence over inline overrides', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'wrapped-python' });
  try {
    await waitUntilReady(c);

    const derived = await exec(c, ['python', '-c', 'import os; print(os.environ["DOCKER_SERVICE_ABS_PATH"], end="")']);
    assert.equal(
      derived.stdout.trim(),
      '/',
      [
        'docs/python-nginx.md › "The Shell Environment and the Bash Wrapper": python is env-wrapped — it sources /container/work/container-vars.sh, so docker exec python sees the entrypoint-derived DOCKER_SERVICE_ABS_PATH.',
        `expected "/", got: ${JSON.stringify(derived.stdout.trim())} (exit code ${derived.exitCode})`,
      ].join(' '),
    );

    const overridden = await exec(
      c,
      ['python', '-c', 'import os; print(os.environ["MAX_UPLOAD_SIZE"], end="")'],
      { env: { MAX_UPLOAD_SIZE: '777M' } },
    );
    assert.equal(
      overridden.stdout.trim(),
      '100M',
      [
        'docs/python-nginx.md › "The Shell Environment and the Bash Wrapper": the container values take precedence over inline overrides like FLASK_ENV=testing python … — the wrapped python resets them to the container\'s values.',
        `expected the container value "100M" despite the inline override 777M, got: ${JSON.stringify(overridden.stdout.trim())}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('_python is the original binary and keeps an inline override', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'wrapped-underscore-python' });
  try {
    await waitUntilReady(c);
    const original = await exec(
      c,
      ['_python', '-c', 'import os; print(os.environ["MAX_UPLOAD_SIZE"], end="")'],
      { env: { MAX_UPLOAD_SIZE: '777M' } },
    );
    assert.equal(
      original.stdout.trim(),
      '777M',
      [
        'docs/python-nginx.md › "The Shell Environment and the Bash Wrapper": _python is the original binary — it does not source the container variables, so the inline override survives.',
        `expected the inline override "777M" via _python, got: ${JSON.stringify(original.stdout.trim())}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('pip always runs as www-data', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'wrapped-pip' });
  try {
    await waitUntilReady(c);
    const uid = await installedFileUid(c, ['pip']);
    assert.equal(
      uid,
      '33',
      [
        'docs/python-nginx.md › "Installing Custom Dependencies" / "The Shell Environment and the Bash Wrapper": pip always runs as www-data (the venv belongs to it) — the uid owning the files pip installs is the uid pip ran as.',
        `expected pip to run as www-data (uid 33), got uid ${JSON.stringify(uid)}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('_pip is the original binary and runs as the invoking user', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'wrapped-underscore-pip' });
  try {
    await waitUntilReady(c);
    const uid = await installedFileUid(c, ['_pip']);
    assert.equal(
      uid,
      '0',
      [
        'docs/python-nginx.md › "The Shell Environment and the Bash Wrapper": _pip is the original binary without the user switch — it runs as the invoking user (root in a docker exec session).',
        `expected _pip to run as the invoking user (uid 0), got uid ${JSON.stringify(uid)}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

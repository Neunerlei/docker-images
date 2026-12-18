// Builds: python-nginx
// Spec: docs/python-nginx.md › "Configuration via Environment Variables" › row GUNICORN_STOP_WAIT_SECS
// Spec: docs/common.md › "Behavior Changes"
// Tests: GUNICORN_STOP_WAIT_SECS defaults to GUNICORN_GRACEFUL_TIMEOUT + 10
// Tests: GUNICORN_STOP_WAIT_SECS follows a changed GUNICORN_GRACEFUL_TIMEOUT and an explicit override

// Feature contract for the gunicorn supervisor stop wait (area 3.7, task
// 3.7.4).
//
// Documentation promises:
// - docs/python-nginx.md › "Configuration via Environment Variables" › row
//   GUNICORN_STOP_WAIT_SECS: "Derived, overridable default:
//   GUNICORN_GRACEFUL_TIMEOUT + 10. Seconds Supervisor waits for gunicorn to
//   stop before SIGKILL (stopwaitsecs) — previously 10s."
// - docs/common.md › "Behavior Changes": "One behavior change without its own
//   guide: gunicorn's supervisor stop wait rises from 10s to
//   GUNICORN_GRACEFUL_TIMEOUT + 10 (default 40s, python-nginx)."
//
// The observable is the rendered supervisor configuration (the suite tests
// the boot, the rendered configuration, the HTTP surface and the warnings):
// the gunicorn program renders stopwaitsecs=${GUNICORN_STOP_WAIT_SECS}. The
// file name of the rendered program is not stated by the documentation; the
// gunicorn*.conf glob is read from the shipped template name
// (src/python-nginx/3.13/container/templates/supervisor/conf.d/
// gunicorn.service.mode-web.conf), as the rules allow for names. There is no
// wall-clock assertion anywhere: a stop timing could not be asserted without
// one, so the rendered value is the observable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

/** Reads the rendered stopwaitsecs value of the gunicorn supervisor program. */
async function renderedStopWaitSecs(c) {
  const out = await exec(c, ['bash', '-c', "grep -h '^stopwaitsecs=' /etc/supervisor/conf.d/gunicorn*.conf"]);
  return out.stdout.trim();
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

test('GUNICORN_STOP_WAIT_SECS defaults to GUNICORN_GRACEFUL_TIMEOUT + 10', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'gunicorn-stop-wait-default' });
  try {
    await waitUntilReady(c);
    // GUNICORN_GRACEFUL_TIMEOUT defaults to 30 (docs/python-nginx.md, row
    // GUNICORN_GRACEFUL_TIMEOUT), so the derived stop wait is 30 + 10 = 40 —
    // the value docs/common.md › "Behavior Changes" names as the new default.
    const rendered = await renderedStopWaitSecs(c);
    assert.equal(
      rendered,
      'stopwaitsecs=40',
      [
        'docs/python-nginx.md › "Configuration via Environment Variables" › row GUNICORN_STOP_WAIT_SECS: the derived default is GUNICORN_GRACEFUL_TIMEOUT + 10 (30 + 10 = 40), previously 10s.',
        `expected "stopwaitsecs=40" in the rendered gunicorn supervisor program, got:\n${rendered}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('GUNICORN_STOP_WAIT_SECS follows a changed GUNICORN_GRACEFUL_TIMEOUT and an explicit override', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;

  // The derivation follows a changed graceful timeout: 20 + 10 = 30.
  const derived = await startDetached({
    image,
    name: 'gunicorn-stop-wait-derived',
    env: { GUNICORN_GRACEFUL_TIMEOUT: '20' },
  });
  try {
    await waitUntilReady(derived);
    const rendered = await renderedStopWaitSecs(derived);
    assert.equal(
      rendered,
      'stopwaitsecs=30',
      [
        'docs/python-nginx.md › "Configuration via Environment Variables" › row GUNICORN_STOP_WAIT_SECS: the derivation follows GUNICORN_GRACEFUL_TIMEOUT (20 + 10 = 30).',
        `expected "stopwaitsecs=30" in the rendered gunicorn supervisor program, got:\n${rendered}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(derived), []);
  } finally {
    await remove(derived);
  }

  // An explicit GUNICORN_STOP_WAIT_SECS overrides the derived value.
  const overridden = await startDetached({
    image,
    name: 'gunicorn-stop-wait-override',
    env: { GUNICORN_GRACEFUL_TIMEOUT: '20', GUNICORN_STOP_WAIT_SECS: '55' },
  });
  try {
    await waitUntilReady(overridden);
    const rendered = await renderedStopWaitSecs(overridden);
    assert.equal(
      rendered,
      'stopwaitsecs=55',
      [
        'docs/python-nginx.md › "Configuration via Environment Variables" › row GUNICORN_STOP_WAIT_SECS: the derived default is overridable — an explicit GUNICORN_STOP_WAIT_SECS wins.',
        `expected "stopwaitsecs=55" in the rendered gunicorn supervisor program, got:\n${rendered}`,
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(overridden), []);
  } finally {
    await remove(overridden);
  }
});

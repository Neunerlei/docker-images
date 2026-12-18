// Builds: nginx
// Spec: docs/common.md › "MAX_UPLOAD_SIZE and Friends"
// Spec: docs/common.md › "Path Composition"
// Spec: docs/nginx.md › "Configuration via Environment Variables"
// Tests: MAX_UPLOAD_SIZE_BYTES parses MAX_UPLOAD_SIZE
// Tests: DOCKER_SERVICE_ABS_PATH composes the project and service path
// Tests: NGINX_KEEPALIVE_TIMEOUT is derived from the proxy timeouts

// Feature contract for the boot-time derived variables (area 3.2, shared
// behaviour on the reference image nginx). The inputs are container-environment
// values (docker -e), so the derivations run on pass 1 of the environment
// pipeline. Documentation promises:
// - docs/common.md › "MAX_UPLOAD_SIZE and Friends": "The read-only
//   `MAX_UPLOAD_SIZE_BYTES` variable contains the parsed byte value".
// - docs/common.md › "Path Composition": "`DOCKER_SERVICE_ABS_PATH` | Read-only
//   combination of both" — the documented example composes project
//   `/project-alpha` and service `/api` into `/project-alpha/api`.
// - docs/nginx.md › "Configuration via Environment Variables" › row
//   `NGINX_KEEPALIVE_TIMEOUT`: "If omitted, the value is the sum of the proxy
//   connect, send and read timeouts (`NGINX_PROXY_CONNECT_TIMEOUT` +
//   `NGINX_PROXY_READ_TIMEOUT` + `NGINX_PROXY_SEND_TIMEOUT`), in seconds."
//
// The documented defaults sum to the values the test asserts: 5s + 60s + 60s
// derive 125s on a default boot, the overrides 7s/90s/61s derive 158s. The
// same sentence is mirrored in the skill (skills/neunerlei-docker-images/
// SKILL.md, the NGINX_KEEPALIVE_TIMEOUT row).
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

async function printEnv(c, name) {
  const out = await exec(c, ['bash', '-c', `printenv ${name} || true`]);
  return out.stdout.trim();
}

test('MAX_UPLOAD_SIZE_BYTES parses MAX_UPLOAD_SIZE', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const c = await startDetached({
    image,
    name: 'derived-upload-bytes',
    env: { MAX_UPLOAD_SIZE: '500M' },
  });
  try {
    await waitUntilReady(c);
    // 500M parses to 500 × 1048576 bytes — the guide documents the parse base
    // with the 100M default ⇔ 104857600.
    const bytes = await printEnv(c, 'MAX_UPLOAD_SIZE_BYTES');
    assert.equal(
      bytes,
      '524288000',
      'docs/common.md › "MAX_UPLOAD_SIZE and Friends": MAX_UPLOAD_SIZE_BYTES contains the parsed byte value of MAX_UPLOAD_SIZE=500M; expected "524288000", got:\n'
        + JSON.stringify(bytes),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('DOCKER_SERVICE_ABS_PATH composes the project and service path', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The documented example of docs/common.md › "Path Composition": project at
  // /project-alpha, API at /api → ABS_PATH=/project-alpha/api (join_paths
  // normalizes trailing slashes away).
  const c = await startDetached({
    image,
    name: 'derived-abs-path',
    env: { DOCKER_PROJECT_PATH: '/project-alpha', DOCKER_SERVICE_PATH: '/api' },
  });
  try {
    await waitUntilReady(c);
    const absPath = await printEnv(c, 'DOCKER_SERVICE_ABS_PATH');
    assert.equal(
      absPath,
      '/project-alpha/api',
      'docs/common.md › "Path Composition": DOCKER_SERVICE_ABS_PATH is the read-only combination of DOCKER_PROJECT_PATH=/project-alpha and DOCKER_SERVICE_PATH=/api; expected "/project-alpha/api", got:\n'
        + JSON.stringify(absPath),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('NGINX_KEEPALIVE_TIMEOUT is derived from the proxy timeouts', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // docs/nginx.md › "Configuration via Environment Variables" › row
  // NGINX_KEEPALIVE_TIMEOUT: "If omitted, the value is the sum of the proxy
  // connect, send and read timeouts (…), in seconds." The documented defaults
  // sum to it: 5s + 60s + 60s → 125s; the overrides 7s/90s/61s → 158s.
  const defaultBoot = await startDetached({ image, name: 'derived-keepalive-default' });
  try {
    await waitUntilReady(defaultBoot);
    const keepalive = await printEnv(defaultBoot, 'NGINX_KEEPALIVE_TIMEOUT');
    assert.equal(
      keepalive,
      '125s',
      'docs/nginx.md › "Configuration via Environment Variables" › row NGINX_KEEPALIVE_TIMEOUT: the keepalive timeout is calculated from the proxy timeout defaults (5s + 60s + 60s); expected "125s", got:\n'
        + JSON.stringify(keepalive),
    );
    assertWarningSet(await bootLog(defaultBoot), []);
  } finally {
    await remove(defaultBoot);
  }

  const overridden = await startDetached({
    image,
    name: 'derived-keepalive-override',
    env: {
      NGINX_PROXY_CONNECT_TIMEOUT: '7s',
      NGINX_PROXY_READ_TIMEOUT: '90s',
      NGINX_PROXY_SEND_TIMEOUT: '61s',
    },
  });
  try {
    await waitUntilReady(overridden);
    const keepalive = await printEnv(overridden, 'NGINX_KEEPALIVE_TIMEOUT');
    assert.equal(
      keepalive,
      '158s',
      'docs/nginx.md › "Configuration via Environment Variables" › row NGINX_KEEPALIVE_TIMEOUT: the keepalive timeout follows the overridden proxy timeouts (7s + 90s + 61s); expected "158s", got:\n'
        + JSON.stringify(keepalive),
    );
    assertWarningSet(await bootLog(overridden), []);
  } finally {
    await remove(overridden);
  }
});

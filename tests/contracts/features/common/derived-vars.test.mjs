// Builds: nginx
// Spec: docs/common.md › "MAX_UPLOAD_SIZE and Friends"
// Spec: docs/common.md › "Path Composition"
// Spec: docs/nginx.md › "Configuration via Environment Variables"
// Spec: docs/nginx.md › "Configuration via Environment Variables" › row NGINX_CLIENT_MAX_BODY_SIZE
// Tests: MAX_UPLOAD_SIZE_BYTES parses MAX_UPLOAD_SIZE
// Tests: DOCKER_SERVICE_ABS_PATH composes the project and service path
// Tests: NGINX_KEEPALIVE_TIMEOUT is derived from the proxy timeouts
// Tests: the derived body size renders as client_max_body_size in the running configuration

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
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, remove } from '../../../lib/containers.mjs';
import { envOf, renderedNginxConfig, waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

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
    const bytes = await envOf(c, 'MAX_UPLOAD_SIZE_BYTES');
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
    const absPath = await envOf(c, 'DOCKER_SERVICE_ABS_PATH');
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
    const keepalive = await envOf(defaultBoot, 'NGINX_KEEPALIVE_TIMEOUT');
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
    const keepalive = await envOf(overridden, 'NGINX_KEEPALIVE_TIMEOUT');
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

test('the derived body size renders as client_max_body_size in the running configuration', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // docs/nginx.md › "Configuration via Environment Variables" › row
  // NGINX_CLIENT_MAX_BODY_SIZE: "Sets `client_max_body_size` in NGINX." The
  // input comes from an env file (docs/migration/2026-11-17-environment-
  // pipeline.md › "Behavior Changes on Rebuild": an env-file MAX_UPLOAD_SIZE
  // now reaches NGINX_CLIENT_MAX_BODY_SIZE). The same table's MAX_UPLOAD_SIZE
  // row scopes the body size to proxy mode ("all uploads need to pass through
  // the proxy"), so the boot runs in proxy mode: PROXY_APP_CONTAINER selects
  // the mode (the container environment only — image-env.sh), the backend is
  // the closed loopback port 8080, and the readiness probe tolerates any
  // status code (the dead upstream answers 502).
  const setup = createConsumerSetup({
    files: { 'env/10-upload.env': 'MAX_UPLOAD_SIZE=500M\n' },
    env: { PROXY_APP_CONTAINER: '127.0.0.1', PROXY_APP_PORT: '8080' },
  });
  const c = await startDetached({ image, name: 'derived-body-size-render', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);
    const config = await renderedNginxConfig(c);
    assert.match(
      config,
      /^client_max_body_size 500M;$/m,
      'docs/nginx.md › "Configuration via Environment Variables" › row NGINX_CLIENT_MAX_BODY_SIZE: the derived body size of an env-file MAX_UPLOAD_SIZE=500M renders as client_max_body_size in the running configuration; expected the line "client_max_body_size 500M;", got:\n'
        + config.slice(0, 2000),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

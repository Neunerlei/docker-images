// Builds: nginx
// Spec: docs/common.md › "Environment Files"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Behavior Changes on Rebuild"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Caveats"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Markers"
// Tests: *.env files load in alphabetical order and their assignments are auto-exported
// Tests: *.env.sh files run real shell and must export explicitly
// Tests: an env-file input reaches the derived upload variables
// Tests: a ${VAR} reference in the same .env file sees the load-time pass-1 value
// Tests: a derived variable set to exactly its default counts as not set and is recomputed
// Tests: markers apply per pass and an env-file ENVIRONMENT=dev selects .dev.-marked .env.sh files

// Feature contract for the environment files (area 3.2, shared behaviour on the
// reference image nginx). docs/common.md › "Environment Files":
// - "Place `*.env` (plain key=value, auto-exported, `${VAR}` references expand
//   at load time) or `*.env.sh` (real shell, must `export` explicitly) in
//   `env/`. Files load in alphabetical order before any service configuration
//   runs."
// - "How env-file values reach derived variables. ... In practice:
//   `MAX_UPLOAD_SIZE=500M` in a `.env` now really sets `MAX_UPLOAD_SIZE_BYTES`,
//   `NGINX_CLIENT_MAX_BODY_SIZE`, the PHP upload limits, and so on."
// - Caveat 1: "References see load-time values. A `.env` that sets an input and
//   references the derived value *in the same file* gets the pass-1 value
//   (`UPLOAD_BYTES=${MAX_UPLOAD_SIZE_BYTES}` next to `MAX_UPLOAD_SIZE=500M`
//   expands to the old byte count). The corrected value exists one pass later."
// - Caveat 2: "A derived variable set to exactly its default counts as 'not
//   set'. Setting `NGINX_CLIENT_MAX_BODY_SIZE=100M` (the default) pins nothing
//   — it is recomputed when `MAX_UPLOAD_SIZE` changes. To pin a derived value,
//   set it to something *different* from its default."
// - Caveat 3: "Markers apply per pass. `*.env` files are marker-filtered using
//   the container-environment values; `*.env.sh` files use the values after the
//   `.env` pass. An env-file `ENVIRONMENT=dev` is normalized before the
//   `.env.sh` pass, so `.dev.`-marked `.env.sh` files are selected."
//
// Literals the documentation states only indirectly (the rules allow reading
// the source for them, here they come from the migration guide): the byte
// count of the 100M default is 104857600 (docs/migration/
// 2026-11-17-environment-pipeline.md › "What Changed"), so the MiB parse gives
// 500M → 500 × 1048576 = 524288000. Each env file is announced by the boot log
// line "[ENTRYPOINT.custom-env] Loading: <file>" (the guide's Notes section;
// stdout, so the load order is observable in the stream).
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

/** printenv NAME, trimmed; empty when the variable does not exist. */
async function printEnv(c, name) {
  const out = await exec(c, ['bash', '-c', `printenv ${name} || true`]);
  return out.stdout.trim();
}

test('*.env files load in alphabetical order and their assignments are auto-exported', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The alphabetically later file overrides MY_LOAD_ORDER: the final value
  // proves 20-beta.env loaded after 10-alpha.env. Both assignments must be
  // auto-exported ("plain key=value, auto-exported").
  const setup = createConsumerSetup({
    files: {
      'env/10-alpha.env': 'MY_PROJECT_FLAG=on\nMY_LOAD_ORDER=first\n',
      'env/20-beta.env': 'MY_LOAD_ORDER=second\n',
    },
    env: {},
  });
  const c = await startDetached({ image, name: 'env-files-order', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);

    const flag = await printEnv(c, 'MY_PROJECT_FLAG');
    assert.equal(
      flag,
      'on',
      'docs/common.md › "Environment Files": a *.env assignment is auto-exported and visible in the container; expected "on", got:\n'
        + JSON.stringify(flag),
    );
    const order = await printEnv(c, 'MY_LOAD_ORDER');
    assert.equal(
      order,
      'second',
      'docs/common.md › "Environment Files": *.env files load in alphabetical order — 20-beta.env loads after 10-alpha.env and its value wins; expected "second", got:\n'
        + JSON.stringify(order),
    );

    // The boot log announces every loaded env file (the migration guide's
    // Notes section, stdout): both files, in alphabetical order in the stream.
    const log = await bootLog(c);
    const loadingLines = log.stdout.split('\n').filter((line) => line.includes('[ENTRYPOINT.custom-env] Loading:'));
    const alphaIndex = loadingLines.findIndex((line) => line.includes('env/10-alpha.env'));
    const betaIndex = loadingLines.findIndex((line) => line.includes('env/20-beta.env'));
    assert.ok(
      alphaIndex !== -1 && betaIndex !== -1,
      'docs/migration/2026-11-17-environment-pipeline.md › "Notes": the boot log announces every loaded env file with "[ENTRYPOINT.custom-env] Loading: …"; expected lines for env/10-alpha.env and env/20-beta.env, got:\n'
        + JSON.stringify(loadingLines),
    );
    assert.ok(
      alphaIndex < betaIndex,
      'docs/common.md › "Environment Files": *.env files load in alphabetical order — the Loading line of env/10-alpha.env precedes the one of env/20-beta.env; expected a smaller index than '
        + betaIndex + ', got ' + alphaIndex + ' in:\n' + JSON.stringify(loadingLines),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(log, []);
  } finally {
    await remove(c);
  }
});

test('*.env.sh files run real shell and must export explicitly', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // One .env.sh file with three facets: an explicit export (must reach the
  // container environment), a command substitution (must be evaluated — the
  // file runs real shell), and a bare assignment without export (must NOT
  // reach it).
  //
  // The observable is the environment the services run with: supervisord is
  // PID 1 and its children inherit its environment, so /proc/1/environ is the
  // container environment the env files feed. A `docker exec … printenv` shell
  // cannot make the export distinction: the bash wrapper sources the
  // container-vars.sh snapshot (docs/common.md › "The Shell Environment and
  // the Bash Wrapper"), and the export steps sweep every upper-case shell
  // variable into it — exported or not.
  const setup = createConsumerSetup({
    files: {
      'env/30-dynamic.env.sh': [
        'export MY_EXPORTED_DYNAMIC=shell-exported',
        'MY_UNEXPORTED_SHELL_VAR=raw-no-export',
        'export MY_COMPUTED_DYNAMIC=$(printf computed-%s value)',
        '',
      ].join('\n'),
    },
    env: {},
  });
  const c = await startDetached({ image, name: 'env-files-shell', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);

    const serviceEnv = await exec(c, ['bash', '-c', 'cat /proc/1/environ | tr "\\0" "\\n"']);
    assert.equal(
      serviceEnv.exitCode,
      0,
      'docs/common.md › "Environment Files": the service environment (supervisord, PID 1) is readable; expected exit code 0, got '
        + serviceEnv.exitCode + (serviceEnv.stderr.trim() === '' ? '' : `, stderr: ${serviceEnv.stderr.trim()}`),
    );
    const serviceVars = (name) => serviceEnv.stdout.split('\n').filter((line) => line.startsWith(`${name}=`));

    const exported = serviceVars('MY_EXPORTED_DYNAMIC');
    assert.deepEqual(
      exported,
      ['MY_EXPORTED_DYNAMIC=shell-exported'],
      'docs/common.md › "Environment Files": an explicit export of a *.env.sh file reaches the container environment the services run with; expected ["MY_EXPORTED_DYNAMIC=shell-exported"] in /proc/1/environ, got:\n'
        + JSON.stringify(exported),
    );
    const computed = serviceVars('MY_COMPUTED_DYNAMIC');
    assert.deepEqual(
      computed,
      ['MY_COMPUTED_DYNAMIC=computed-value'],
      'docs/common.md › "Environment Files": a *.env.sh file runs real shell — its command substitution is evaluated and the exported result reaches the service environment; expected ["MY_COMPUTED_DYNAMIC=computed-value"] in /proc/1/environ, got:\n'
        + JSON.stringify(computed),
    );
    const unexported = serviceVars('MY_UNEXPORTED_SHELL_VAR');
    assert.deepEqual(
      unexported,
      [],
      'docs/common.md › "Environment Files": a *.env.sh file "must `export` explicitly" — a bare assignment does not reach the container environment the services run with; expected no MY_UNEXPORTED_SHELL_VAR line in /proc/1/environ, got:\n'
        + JSON.stringify(unexported),
    );

    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('an env-file input reaches the derived upload variables', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // docs/common.md › "Environment Files" ("How env-file values reach derived
  // variables"): MAX_UPLOAD_SIZE=500M in a .env now really sets
  // MAX_UPLOAD_SIZE_BYTES and NGINX_CLIENT_MAX_BODY_SIZE. The byte value is
  // the MiB parse of 500M: 500 × 1048576 = 524288000 (the guide documents
  // 100M ⇔ 104857600).
  const setup = createConsumerSetup({
    files: { 'env/10-upload.env': 'MAX_UPLOAD_SIZE=500M\n' },
    env: {},
  });
  const c = await startDetached({ image, name: 'env-files-derived', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);

    const bytes = await printEnv(c, 'MAX_UPLOAD_SIZE_BYTES');
    assert.equal(
      bytes,
      '524288000',
      'docs/common.md › "Environment Files": an env-file MAX_UPLOAD_SIZE=500M reaches the derived MAX_UPLOAD_SIZE_BYTES (the parsed byte value); expected "524288000", got:\n'
        + JSON.stringify(bytes),
    );
    const bodySize = await printEnv(c, 'NGINX_CLIENT_MAX_BODY_SIZE');
    assert.equal(
      bodySize,
      '500M',
      'docs/common.md › "Environment Files": an env-file MAX_UPLOAD_SIZE=500M reaches the derived NGINX_CLIENT_MAX_BODY_SIZE; expected "500M", got:\n'
        + JSON.stringify(bodySize),
    );

    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a ${VAR} reference in the same .env file sees the load-time pass-1 value', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // docs/common.md › "Environment Files" caveat 1 (and the migration guide's
  // caveat 1): a .env that sets an input and references the derived value in
  // the same file gets the pass-1 value — UPLOAD_BYTES=${MAX_UPLOAD_SIZE_BYTES}
  // next to MAX_UPLOAD_SIZE=500M expands to the pass-1 byte count of the 100M
  // default (104857600, the count the guide names). The corrected value exists
  // one pass later and is what every service uses.
  const setup = createConsumerSetup({
    files: {
      'env/10-reference.env': 'MAX_UPLOAD_SIZE=500M\nMY_UPLOAD_BYTES_PASS1=${MAX_UPLOAD_SIZE_BYTES}\n',
    },
    env: {},
  });
  const c = await startDetached({ image, name: 'env-files-pass1', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);

    const pass1 = await printEnv(c, 'MY_UPLOAD_BYTES_PASS1');
    assert.equal(
      pass1,
      '104857600',
      'docs/common.md › "Environment Files" (caveat 1): a ${VAR} reference in the same .env file expands to the load-time pass-1 value — the byte count of the 100M default; expected "104857600", got:\n'
        + JSON.stringify(pass1),
    );
    const corrected = await printEnv(c, 'MAX_UPLOAD_SIZE_BYTES');
    assert.equal(
      corrected,
      '524288000',
      'docs/common.md › "Environment Files" (caveat 1): the corrected derived value exists one pass later and is what every service uses; expected "524288000", got:\n'
        + JSON.stringify(corrected),
    );

    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a derived variable set to exactly its default counts as not set and is recomputed', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // docs/common.md › "Environment Files" caveat 2: setting a derived variable
  // to exactly its default pins nothing — it is recomputed when the input
  // changes. The contrast boot proves the env file IS honored: a value
  // different from the default pins ("To pin a derived value, set it to
  // something *different* from its default").
  const recomputeSetup = createConsumerSetup({
    files: { 'env/10-default-pin.env': 'MAX_UPLOAD_SIZE=500M\nNGINX_CLIENT_MAX_BODY_SIZE=100M\n' },
    env: {},
  });
  const recompute = await startDetached({ image, name: 'env-files-recompute', custom: recomputeSetup, env: recomputeSetup.env });
  try {
    await waitUntilReady(recompute);
    const recomputed = await printEnv(recompute, 'NGINX_CLIENT_MAX_BODY_SIZE');
    assert.equal(
      recomputed,
      '500M',
      'docs/common.md › "Environment Files" (caveat 2): a derived variable set to exactly its default (NGINX_CLIENT_MAX_BODY_SIZE=100M) counts as not set and is recomputed from MAX_UPLOAD_SIZE=500M; expected "500M", got:\n'
        + JSON.stringify(recomputed),
    );
    assertWarningSet(await bootLog(recompute), []);
  } finally {
    await remove(recompute);
  }

  const pinSetup = createConsumerSetup({
    files: { 'env/10-real-pin.env': 'MAX_UPLOAD_SIZE=500M\nNGINX_CLIENT_MAX_BODY_SIZE=111M\n' },
    env: {},
  });
  const pinned = await startDetached({ image, name: 'env-files-real-pin', custom: pinSetup, env: pinSetup.env });
  try {
    await waitUntilReady(pinned);
    const value = await printEnv(pinned, 'NGINX_CLIENT_MAX_BODY_SIZE');
    assert.equal(
      value,
      '111M',
      'docs/common.md › "Environment Files" (caveat 2): a derived variable set to a value different from its default pins — NGINX_CLIENT_MAX_BODY_SIZE=111M stays 111M next to MAX_UPLOAD_SIZE=500M; expected "111M", got:\n'
        + JSON.stringify(value),
    );
    assertWarningSet(await bootLog(pinned), []);
  } finally {
    await remove(pinned);
  }
});

test('markers apply per pass and an env-file ENVIRONMENT=dev selects .dev.-marked .env.sh files', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // docs/common.md › "Environment Files" caveat 3: *.env files are
  // marker-filtered using the container-environment values; *.env.sh files use
  // the values after the .env pass. So the env-file ENVIRONMENT=dev selects
  // .dev.-marked *.env.sh files (31), but a .dev.-marked *.env file (32) is
  // filtered out by the container-environment values (no ENVIRONMENT there),
  // and a .prod.-marked *.env.sh file (33) is not selected either.
  const setup = createConsumerSetup({
    files: {
      'env/10-env.env': 'ENVIRONMENT=dev\n',
      'env/31-marks.dev.env.sh': 'export MY_FROM_DEV_MARKED_ENVSH=selected\n',
      'env/32-marks.dev.env': 'MY_FROM_DEV_MARKED_ENV=selected\n',
      'env/33-marks.prod.env.sh': 'export MY_FROM_PROD_MARKED_ENVSH=selected\n',
    },
    env: {},
  });
  const c = await startDetached({ image, name: 'env-files-markers', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);

    const devShell = await printEnv(c, 'MY_FROM_DEV_MARKED_ENVSH');
    assert.equal(
      devShell,
      'selected',
      'docs/common.md › "Environment Files" (caveat 3): an env-file ENVIRONMENT=dev is normalized before the .env.sh pass, so the .dev.-marked .env.sh file is selected; expected "selected", got:\n'
        + JSON.stringify(devShell),
    );
    const devStatic = await printEnv(c, 'MY_FROM_DEV_MARKED_ENV');
    assert.equal(
      devStatic,
      '',
      'docs/common.md › "Environment Files" (caveat 3): *.env files are marker-filtered using the container-environment values — the .dev.-marked .env file is not selected by an env-file ENVIRONMENT=dev; expected an empty value, got:\n'
        + JSON.stringify(devStatic),
    );
    const prodShell = await printEnv(c, 'MY_FROM_PROD_MARKED_ENVSH');
    assert.equal(
      prodShell,
      '',
      'docs/common.md › "Environment Files" (caveat 3): the .prod.-marked .env.sh file does not match the development environment; expected an empty value, got:\n'
        + JSON.stringify(prodShell),
    );

    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

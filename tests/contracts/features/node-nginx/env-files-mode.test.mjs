// Builds: node-nginx
// Spec: docs/common.md › "Environment Files"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "Caveats"
// Tests: a NODE_WORKER_COMMAND in a .env file does not switch the container to worker mode

// Feature contract for the env-file caveat 4 (area 3.2, on node-nginx — the
// runtime whose worker variable the caveat names).
// docs/common.md › "Environment Files" (caveat 4): "Mode and features cannot
// come from env files. `PHP_WORKER_COMMAND` & co. decide `CONTAINER_MODE`
// *before* the env files load (they are marker-filtered by it) — set them via
// `docker -e`/compose, not in a `.env`."
// docs/migration/2026-11-17-environment-pipeline.md › "Caveats" (caveat 4):
// "`PYTHON_WORKER_COMMAND`, `NODE_WORKER_COMMAND` or `PHP_WORKER_COMMAND` in a
// `.env` have no effect — `CONTAINER_MODE` is decided before the env files
// load, because the files are marker-filtered by it. That is unchanged
// behavior, not a regression."
//
// Names the documentation does not state (read in the source, as the rules
// allow): the node-nginx supervisor programs are named `nginx` (web server)
// and `node-server` (the web command) in web mode, and the worker program of a
// worker-mode boot is named `app-worker` — asserted absent here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

test('a NODE_WORKER_COMMAND in a .env file does not switch the container to worker mode', async (t) => {
  const image = targetOrSkip(t, 'node-nginx');
  if (image === null) return;
  // The value is shell-quoted: a .env file is a key=value file whose values
  // must be valid shell assignments ("plain key=value", docs/common.md ›
  // "Environment Files").
  const setup = createConsumerSetup({
    files: { 'env/10-worker.env': 'NODE_WORKER_COMMAND="node /var/www/html/worker.js"\n' },
    env: {},
  });
  const c = await startDetached({ image, name: 'env-files-mode', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);

    // CONTAINER_MODE is derived by the entrypoint ("you never set it
    // directly"): a worker command set via the container environment makes it
    // `worker`; from an env file the mode decision was already made — web.
    const mode = await exec(c, ['bash', '-c', 'printenv CONTAINER_MODE || true']);
    assert.equal(
      mode.stdout.trim(),
      'web',
      'docs/common.md › "Environment Files" (caveat 4): mode cannot come from env files — a NODE_WORKER_COMMAND in a .env does not switch CONTAINER_MODE to worker; expected "web", got:\n'
        + JSON.stringify(mode.stdout.trim()),
    );

    // The web stack still runs: the web server and the web command are
    // supervisor programs, and the worker program never exists.
    const status = await exec(c, ['supervisorctl', 'status']);
    const table = status.stdout;
    assert.match(
      table,
      /\bnginx\b.*\bRUNNING\b/,
      'docs/common.md › "Environment Files" (caveat 4): the web server still runs under supervisor — the nginx program is RUNNING; expected an nginx RUNNING line, got:\n'
        + table,
    );
    assert.match(
      table,
      /\bnode-server\b.*\bRUNNING\b/,
      'docs/common.md › "Environment Files" (caveat 4): the web command still runs under supervisor — the node-server program is RUNNING; expected a node-server RUNNING line, got:\n'
        + table,
    );
    assert.doesNotMatch(
      table,
      /\bapp-worker\b/,
      'docs/common.md › "Environment Files" (caveat 4): the worker program does not exist — the env-file NODE_WORKER_COMMAND never became a supervisor program; expected no app-worker line, got:\n'
        + table,
    );

    // The web server answers: the container kept serving HTTP.
    const http = await exec(c, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    assert.equal(
      http.stdout.trim(),
      '200',
      'docs/common.md › "Environment Files" (caveat 4): the container kept its web mode and answers HTTP; expected "200", got "'
        + http.stdout.trim() + '" (curl exit code ' + http.exitCode + ')',
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

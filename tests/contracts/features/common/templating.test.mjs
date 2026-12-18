// Builds: nginx
// Spec: docs/common.md › "Templating"
// Tests: ${VAR} substitution renders every custom file and ignores lowercase and underscore-prefixed names
// Tests: [[DEBUG_VARS]] prints every substitutable variable and stops the boot

// Feature contract for the ${VAR} template engine.
//
// Documentation promises (docs/common.md › "Templating"):
// - "Every config file — built-in templates **and** every file in
//   /container/custom — is rendered with ${VAR} substitution from the
//   exported environment (bash parameter expansion, no external engine).
//   Variables must be UPPERCASE; lowercase and _-prefixed names are ignored."
//   The contract asserts two custom file kinds — an nginx snippet (rendered
//   into /etc/nginx/snippets/custom.d/, the documented target of the
//   "NGINX Snippets" section) and an env file (its ${VAR} reference is the
//   documented load-time expansion of the "Environment Files" section).
// - "Add [[DEBUG_VARS]] on its own line anywhere in a file to make the
//   entrypoint print every substitutable variable with its value and exit."
//   The dump goes to the standard error stream of the attached run; the
//   assertions match lines, never the whole stream.
//
// The variable names a template may use are read with docker exec; the
// rendered snippet path /etc/nginx/snippets/custom.d/ is documented in
// docs/common.md › "NGINX Snippets". The dump format lines
// ("DEBUG_VARS detected in template: …", "  - ${VAR} = value") are literals
// the documentation does not state — read from the source, as the rules
// allow. The default of NGINX_DOC_ROOT (/var/www/html/public) is documented:
// docs/nginx.md › "Configuration via Environment Variables" › row
// NGINX_DOC_ROOT.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, runAttached, exec, remove } from '../../../lib/containers.mjs';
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

const RENDERED_SNIPPET = '/etc/nginx/snippets/custom.d/01-templating.conf';

test('${VAR} substitution renders every custom file and ignores lowercase and underscore-prefixed names', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The uppercase name substitutes; the lowercase and the _-prefixed names
  // are ignored (left as literal ${...} text). The ignored placeholders sit
  // in comment lines: a left-over ${...} in an nginx directive value would
  // make NGINX itself reject the configuration (unknown variable), which is
  // NGINX's behaviour, not the template engine's.
  const setup = createConsumerSetup({
    files: {
      'nginx/01-templating.conf': [
        '# lowercase placeholder: ${lowercase_var}',
        '# underscore placeholder: ${_UNDERSCORE_VAR}',
        'add_header X-Nl-Template-Var "${MY_TEMPLATE_VAR}" always;',
        '',
      ].join('\n'),
      'env/10-templating.env': 'DERIVED_VAR=${MY_TEMPLATE_VAR}\n',
    },
    env: {
      MY_TEMPLATE_VAR: 'rendered-value',
      lowercase_var: 'lower-should-not-render',
      _UNDERSCORE_VAR: 'underscore-should-not-render',
    },
  });
  const c = await startDetached({
    image,
    name: 'templating-custom-files',
    custom: setup,
    env: setup.env,
  });
  try {
    await waitUntilReady(c);

    // The nginx snippet rendered with the substitution.
    const snippet = await exec(c, ['cat', RENDERED_SNIPPET]);
    assert.match(
      snippet.stdout,
      /^add_header X-Nl-Template-Var "rendered-value" always;$/m,
      'docs/common.md › "Templating": every custom file is rendered with ${VAR} substitution from the exported '
        + `environment; expected the substituted header line in ${RENDERED_SNIPPET}, got:\n${snippet.stdout.slice(0, 2000)}`,
    );
    // Lowercase names are ignored: the placeholder stays literal.
    assert.match(
      snippet.stdout,
      /^# lowercase placeholder: \$\{lowercase_var\}$/m,
      'docs/common.md › "Templating": lowercase variable names are ignored — the placeholder must stay literal; '
        + `expected ${JSON.stringify('${lowercase_var')} unsubstituted in ${RENDERED_SNIPPET}, got:\n${snippet.stdout.slice(0, 2000)}`,
    );
    // _-prefixed names are ignored: the placeholder stays literal.
    assert.match(
      snippet.stdout,
      /^# underscore placeholder: \$\{_UNDERSCORE_VAR\}$/m,
      'docs/common.md › "Templating": _-prefixed variable names are ignored — the placeholder must stay literal; '
        + `expected ${JSON.stringify('${_UNDERSCORE_VAR')} unsubstituted in ${RENDERED_SNIPPET}, got:\n${snippet.stdout.slice(0, 2000)}`,
    );

    // The env file rendered at load time: the reference to the container
    // variable expanded to its value (docs/common.md › "Templating" — every
    // file in /container/custom; the load-time expansion is the documented
    // behaviour of the "Environment Files" section).
    const derived = await exec(c, ['bash', '-c', 'printenv DERIVED_VAR']);
    assert.equal(
      derived.stdout.trim(),
      'rendered-value',
      'docs/common.md › "Templating": env files render ${VAR} references from the environment; '
        + `expected DERIVED_VAR="rendered-value", got ${JSON.stringify(derived.stdout.trim())}`,
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('[[DEBUG_VARS]] prints every substitutable variable and stops the boot', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // "Add [[DEBUG_VARS]] on its own line anywhere in a file to make the
  // entrypoint print every substitutable variable with its value and exit"
  // (docs/common.md › "Templating"). The container command is the subject:
  // the run is attached, and the two streams contain the boot log before the
  // command output — the assertions match lines, never the whole stream.
  const setup = createConsumerSetup({
    files: {
      'nginx/01-debug-vars.conf': '[[DEBUG_VARS]]\n',
    },
    env: { MY_TEMPLATE_VAR: 'rendered-value' },
  });
  const run = await runAttached({
    image,
    name: 'templating-debug-vars',
    cmd: ['true'],
    custom: setup,
    env: setup.env,
  });

  // The variable dump: the header names the file, and every substitutable
  // variable appears as "  - ${VAR} = value" — asserted for the consumer
  // variable and for one documented image default.
  assert.match(
    run.stderr,
    /DEBUG_VARS detected in template: '/,
    'docs/common.md › "Templating": [[DEBUG_VARS]] makes the entrypoint print every substitutable variable with its '
      + `value; expected the dump header on stderr, got:\n${run.stderr.slice(0, 2000)}`,
  );
  assert.match(
    run.stderr,
    /^ +- \$\{MY_TEMPLATE_VAR\} = rendered-value$/m,
    'docs/common.md › "Templating": [[DEBUG_VARS]] prints every substitutable variable with its value; '
      + `expected the line "  - \${MY_TEMPLATE_VAR} = rendered-value", got:\n${run.stderr.slice(0, 2000)}`,
  );
  assert.match(
    run.stderr,
    /^ +- \$\{NGINX_DOC_ROOT\} = \/var\/www\/html\/public$/m,
    'docs/common.md › "Templating": [[DEBUG_VARS]] prints every substitutable variable with its value — including '
      + `the documented image defaults; expected the line "  - \${NGINX_DOC_ROOT} = /var/www/html/public", got:\n${run.stderr.slice(0, 2000)}`,
  );

  // "… and exit": the entrypoint stops the boot instead of starting the
  // services; the abort convention of the images is exit code 1.
  assert.equal(
    run.exitCode,
    1,
    'docs/common.md › "Templating": [[DEBUG_VARS]] makes the entrypoint exit (the boot stops); expected exit code 1, got '
      + run.exitCode,
  );

  // The dump lines carry no warning marker, so the warning set is empty (the
  // bijection covers classified lines only, 04-03-contracts.md).
  assertWarningSet({ stdout: run.stdout, stderr: run.stderr }, []);
});

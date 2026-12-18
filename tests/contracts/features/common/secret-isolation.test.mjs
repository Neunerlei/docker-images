// Builds: nginx
// Spec: docs/common.md › "The credentials never leave the entrypoint"
// Tests: the clear-text basic auth credentials are absent from the environment of supervisord and of its children
// Tests: the credentials are excluded from the container-vars snapshot and the boot log reports each exclusion
// Tests: a per-proxy credential is absent from a proxy-mode boot's environments and snapshot like the global one

// Feature contract for secret isolation (area 3.11, task 3.11.1). The nginx
// build is the reference image for this shared behaviour.
//
// Documentation promises (docs/common.md › "The credentials never leave the
// entrypoint"):
// - "NGINX_BASIC_AUTH(_<n>) and PROXY_<KEY>_BASIC_AUTH(_<n>) hold clear-text
//   passwords, so they are read at boot and never exported anywhere else: they
//   are excluded from the /container/work/container-vars.sh snapshot (the file
//   docker exec shells and later RUN steps source — the boot log prints
//   `Not exporting variable: …` for each) and are unset right before the
//   entrypoint execs the container command, so supervisord, nginx, php-fpm
//   (clear_env = no!) and every worker run without them."
// - "The _REALM, _FILE and _DIR companions are not credentials and are
//   exported normally."
//
// Observation notes:
// - The process-environment scan walks /proc/<pid>/environ inside the
//   container. Three documented pitfalls of such a scan are handled:
//   (1) an exec session carries the container's configured environment —
//   including the credentials — so the scan skips its own process ($$);
//   (2) the scan loop only COLLECTS the environments into a file; the matcher
//   runs as a separate exec session afterwards and reads the file, never the
//   loop's stream;
//   (3) the matcher matches the credential names EXACTLY (^NGINX_BASIC_AUTH=),
//   so the legitimately exported companions (NGINX_BASIC_AUTH_REALM,
//   NGINX_BASIC_AUTH_DIR) cannot false-negative the absence assertion.
//   The companions' presence in the collected data doubles as the control
//   that the scan actually collected something.
// - The nginx master's /proc/<pid>/environ is readable as root; only its
//   workers' are not (measured: the workers run as www-data, which clears the
//   process dumpable flag, and the suite's container helper grants no
//   CAP_SYS_PTRACE). The scan counts the unreadable environment files instead
//   of skipping them silently, and the contract asserts the count: the
//   unreadable set is exactly the workers of the one nginx master (resolved
//   with `supervisorctl pid nginx`), and the master's own environment is
//   asserted collected and scanned. supervisord (pid 1) is asserted
//   explicitly, and it is the root of the process tree the entrypoint execs —
//   the services inherit its (clean) environment.
// - `Not exporting variable: …` is an information line, not a warning line
//   (04-03-contracts.md; 07-open-questions.md documentation observations), so
//   it is asserted as a plain substring on the boot log's stdout, outside the
//   warning set. The ` (clear-text` suffix keeps the phrase from matching the
//   numbered sibling's line.
// - docker exec sessions DO see NGINX_BASIC_AUTH — Docker injects the
//   container's configured environment into every exec session, and the
//   documentation calls that deliberate ("a diagnostic window, not a leak
//   path for the services"). The snapshot file itself is the observable for
//   the exclusion, not the exec session's environment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { pollUntil } from '../../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

// The documented credential scheme: the first user on the plain name, an
// additional user on _2. The realm companion is set explicitly so its
// exported line is deterministic.
const CREDENTIAL_ENV = {
  NGINX_BASIC_AUTH: 'user1 secret-pass-one',
  NGINX_BASIC_AUTH_2: 'user2 secret-pass-two',
  NGINX_BASIC_AUTH_REALM: 'Isolation Realm',
};

// The per-proxy credential family (docs/common.md › "Basic Authentication",
// second bullet) on a proxy-mode boot with a dead upstream: the backend
// hostname points at the container itself on a port nothing listens on, so no
// sibling service is needed and the upstream is never requested
// (docs/nginx.md › "Proxy Service Configuration Variables").
const PROXY_CREDENTIAL_ENV = {
  PROXY_API_CONTAINER: '127.0.0.1',
  PROXY_API_PORT: '59999',
  PROXY_API_BASIC_AUTH: 'api-user proxy-secret-pass',
  PROXY_API_BASIC_AUTH_REALM: 'Proxy Isolation Realm',
};

// The credentials each boot's matcher counts, as exact variable names with
// their clear-text values.
const GLOBAL_CREDENTIALS = [
  { name: 'NGINX_BASIC_AUTH', value: 'secret-pass-one' },
  { name: 'NGINX_BASIC_AUTH_2', value: 'secret-pass-two' },
];
const PROXY_CREDENTIALS = [
  { name: 'PROXY_API_BASIC_AUTH', value: 'proxy-secret-pass' },
];

// The scan collects every readable /proc/<pid>/environ (nulls as newlines)
// into a file inside the container. It skips its own process — the exec
// session carries the container's configured environment, credentials
// included. Unreadable environ files (the nginx workers) are not skipped
// silently: their pids land in a second file the matcher reports, so the
// contract can assert the unreadable set.
const COLLECT_SCRIPT = [
  'export LC_ALL=C',
  'out=/tmp/nl-scan-env.txt',
  'unread=/tmp/nl-scan-unread.txt',
  ': > "$out"',
  ': > "$unread"',
  'for d in /proc/[0-9]*; do',
  '  pid=${d##*/}',
  '  [ "$pid" = "$$" ] && continue',
  '  if [ -r "$d/environ" ] && cat "$d/environ" > /tmp/nl-scan-one.txt 2>/dev/null; then',
  '    tr "\\0" "\\n" < /tmp/nl-scan-one.txt >> "$out"',
  '    printf "\\n" >> "$out"',
  '  else',
  '    printf "%s\\n" "$pid" >> "$unread"',
  '  fi',
  'done',
  'echo "collected $(wc -l < "$out") lines, $(wc -l < "$unread") unreadable"',
].join('\n');

/**
 * Readiness: every supervisord program RUNNING and the HTTP probe answering.
 */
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

/**
 * The matcher script: counts the credential names and their clear-text values
 * in the collected data and in /proc/1/environ, counts the exported realm
 * companion, and checks the unreadable set against the workers of the nginx
 * master (resolved with supervisorctl). `realm` is the exported companion the
 * controls count.
 */
function matcherScript(credentials, realm) {
  const lines = [
    'export LC_ALL=C',
    'out=/tmp/nl-scan-env.txt',
    'unread=/tmp/nl-scan-unread.txt',
    'echo "lines=$(wc -l < "$out")"',
    'echo "unreadable=$(wc -l < "$unread")"',
  ];
  for (const { name, value } of credentials) {
    lines.push('echo "' + name + '=$(grep -c \'^' + name + '=\' "$out" || true)"');
    lines.push('echo "value-' + name + '=$(grep -c \'' + value + '\' "$out" || true)"');
    lines.push('echo "pid1-' + name + '=$(cat /proc/1/environ | tr \'\\0\' \'\\n\' | grep -c \'^' + name + '=\' || true)"');
    lines.push('echo "pid1value-' + name + '=$(cat /proc/1/environ | tr \'\\0\' \'\\n\' | grep -c \'' + value + '\' || true)"');
  }
  lines.push('echo "realm=$(grep -c \'^' + realm + '=\' "$out" || true)"');
  lines.push('echo "pid1realm=$(cat /proc/1/environ | tr \'\\0\' \'\\n\' | grep -c \'^' + realm + '=\' || true)"');
  lines.push([
    // The nginx master and its workers: the master pid from supervisorctl,
    // the workers the processes whose parent it is (the comm field of
    // /proc/<pid>/stat can contain spaces, so the parent is parsed after the
    // comm field's closing parenthesis).
    'master=$(supervisorctl pid nginx)',
    'echo "master=$master"',
    ': > /tmp/nl-workers.txt',
    'for d in /proc/[0-9]*; do',
    '  pid=${d##*/}',
    '  [ "$pid" = "$master" ] && continue',
    '  stat=$(cat "$d/stat" 2>/dev/null) || continue',
    '  rest=${stat#*) }',
    '  rest2=${rest#* }',
    '  ppid=${rest2%% *}',
    '  [ "$ppid" = "$master" ] && printf \'%s\\n\' "$pid" >> /tmp/nl-workers.txt',
    'done',
    'sort /tmp/nl-workers.txt > /tmp/nl-workers-sorted.txt',
    'sort "$unread" > /tmp/nl-unread-sorted.txt',
    'echo "workers=$(wc -l < /tmp/nl-workers-sorted.txt)"',
    'echo "unreadable-not-worker=$(comm -13 /tmp/nl-workers-sorted.txt /tmp/nl-unread-sorted.txt | wc -l)"',
    'echo "worker-readable=$(comm -23 /tmp/nl-workers-sorted.txt /tmp/nl-unread-sorted.txt | wc -l)"',
    // The master's environment was collected: every non-empty line of its
    // /proc/<pid>/environ appears in the collected data (nginx rewrites its
    // process title into the environ block, so the lines are whatever the
    // master carries at scan time — matched as fixed strings, not names).
    'total=0; mismatch=0',
    'while IFS= read -r line; do',
    '  [ -n "$line" ] || continue',
    '  total=$((total+1))',
    '  grep -Fqx -- "$line" "$out" || mismatch=$((mismatch+1))',
    'done < <(tr \'\\0\' \'\\n\' < "/proc/$master/environ")',
    'echo "master-lines=$total"',
    'echo "master-missing=$mismatch"',
  ].join('\n'));
  return lines.join('\n');
}

/** Runs the matcher script and returns its labelled output lines as a map. */
async function matchCollectedEnvironments(c, credentials, realm) {
  const out = await exec(c, ['bash', '-c', matcherScript(credentials, realm)]);
  assert.equal(
    out.exitCode,
    0,
    `secret-isolation: the matcher script failed: ${out.stderr.trim()}`,
  );
  const map = {};
  for (const line of out.stdout.split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) map[line.slice(0, eq)] = line.slice(eq + 1).trim();
  }
  return map;
}

/** Control: the scan collected a real, populated set of environments. */
function assertScanCollectedSomething(found, realm) {
  assert.ok(
    Number(found.lines) >= 20,
    `secret-isolation: expected the scan to collect a populated environment set (at least 20 lines), got ${found.lines} lines`,
  );
  assert.ok(
    Number(found.realm) >= 1,
    [
      'docs/common.md › "The credentials never leave the entrypoint": the _REALM companion is exported normally — its presence is the control that the matcher would have found a credential line.',
      `expected at least 1 ${realm} line in the collected environments, got ${found.realm}`,
    ].join(' '),
  );
  assert.ok(
    Number(found.pid1realm) >= 1,
    [
      'docs/common.md › "The credentials never leave the entrypoint": the _REALM companion is exported normally and reaches supervisord\'s environment — the control that the pid-1 matcher would have found a credential.',
      `expected at least 1 ${realm} line in /proc/1/environ, got ${found.pid1realm}`,
    ].join(' '),
  );
}

/**
 * The credentials are absent, by exact name and by value, from every scanned
 * environment (supervisord and every readable child) and from /proc/1.
 */
function assertCredentialsAbsent(found, credentials) {
  for (const { name, value } of credentials) {
    assert.equal(
      found[name],
      '0',
      [
        'docs/common.md › "The credentials never leave the entrypoint": the credentials are unset right before the entrypoint execs the container command, so supervisord and its children run without them.',
        `expected 0 lines matching "^${name}=" in the collected environments, got ${found[name]}`,
      ].join(' '),
    );
    assert.equal(
      found['value-' + name],
      '0',
      [
        'docs/common.md › "The credentials never leave the entrypoint": the clear-text password never appears in any process environment.',
        `expected 0 occurrences of the clear-text value of ${name} in the collected environments, got ${found['value-' + name]}`,
      ].join(' '),
    );
    assert.equal(
      found['pid1-' + name],
      '0',
      [
        'docs/common.md › "The credentials never leave the entrypoint": supervisord (pid 1, the exec\'d container command) runs without the credentials.',
        `expected 0 lines matching "^${name}=" in /proc/1/environ, got ${found['pid1-' + name]}`,
      ].join(' '),
    );
    assert.equal(
      found['pid1value-' + name],
      '0',
      [
        'docs/common.md › "The credentials never leave the entrypoint": the clear-text values never reach supervisord\'s environment.',
        `expected 0 occurrences of the clear-text value of ${name} in /proc/1/environ, got ${found['pid1value-' + name]}`,
      ].join(' '),
    );
  }
}

/**
 * The unreadable environments are asserted, not skipped: the set must be
 * exactly the workers of the one nginx master, and the master's own
 * environment must be inside the collected data.
 */
function assertUnreadableSetIsTheNginxWorkers(found) {
  assert.match(
    found.master,
    /^\d+$/,
    `secret-isolation: expected \`supervisorctl pid nginx\` to resolve the nginx master process id, got: ${JSON.stringify(found.master)}`,
  );
  assert.ok(
    Number(found.workers) >= 1,
    `secret-isolation: expected the nginx master to have worker processes (worker_processes auto), got ${found.workers}`,
  );
  assert.equal(
    found.unreadable,
    found.workers,
    [
      'docs/common.md › "The credentials never leave the entrypoint": the scan asserts over every process environment it can read, and the environments it cannot read (the nginx workers, which run as www-data and clear the process dumpable flag) are counted — the count must be exactly the worker set of the one nginx master.',
      `expected ${found.workers} unreadable environment files (the workers of the nginx master ${found.master}), got ${found.unreadable}`,
    ].join(' '),
  );
  assert.equal(
    found['unreadable-not-worker'],
    '0',
    [
      'secret-isolation: every unreadable environment file must be an nginx worker of the resolved master — an unreadable environment of any other process would mean the scan misses a service.',
      `expected 0 unreadable pids outside the worker set, got ${found['unreadable-not-worker']}`,
    ].join(' '),
  );
  assert.equal(
    found['worker-readable'],
    '0',
    [
      'secret-isolation: every nginx worker must be unreadable — a readable worker would mean the count assertion hides a skipped environment.',
      `expected 0 workers with a readable environment, got ${found['worker-readable']}`,
    ].join(' '),
  );
  assert.ok(
    Number(found['master-lines']) >= 1,
    [
      'secret-isolation: the nginx master\'s /proc/<pid>/environ must be readable and non-empty (measured: nginx rewrites its process title into the environ block) — the control that the master check scans real content.',
      `expected at least 1 non-empty line in the master\'s environment, got ${found['master-lines']}`,
    ].join(' '),
  );
  assert.equal(
    found['master-missing'],
    '0',
    [
      'docs/common.md › "The credentials never leave the entrypoint": the nginx master is part of the scanned set — every line of the master\'s /proc/<pid>/environ must appear in the collected data.',
      `expected all ${found['master-lines']} line(s) of the master\'s environment in the collected data, got ${found['master-missing']} missing`,
    ].join(' '),
  );
}

test('the clear-text basic auth credentials are absent from the environment of supervisord and of its children', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'secret-isolation-env', env: CREDENTIAL_ENV });
  try {
    await waitUntilReady(c);

    // Collect first (exec session 1), match afterwards (exec session 2).
    const collect = await exec(c, ['bash', '-c', COLLECT_SCRIPT]);
    assert.equal(
      collect.exitCode,
      0,
      `secret-isolation: the environment scan failed: ${collect.stderr.trim()}`,
    );
    const found = await matchCollectedEnvironments(c, GLOBAL_CREDENTIALS, 'NGINX_BASIC_AUTH_REALM');

    // Control: the scan collected a real, populated set of environments.
    assertScanCollectedSomething(found, 'NGINX_BASIC_AUTH_REALM');

    // The credentials: absent from every scanned environment and from /proc/1.
    assertCredentialsAbsent(found, GLOBAL_CREDENTIALS);

    // The unreadable environments are asserted, not skipped: exactly the
    // workers of the one nginx master, and the master's environment inside
    // the collected data.
    assertUnreadableSetIsTheNginxWorkers(found);

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('the credentials are excluded from the container-vars snapshot and the boot log reports each exclusion', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'secret-isolation-snapshot', env: CREDENTIAL_ENV });
  try {
    await waitUntilReady(c);

    const check = await exec(c, ['bash', '-c', [
      'snapshot=/container/work/container-vars.sh',
      'echo "cred1=$(grep -c \'^export NGINX_BASIC_AUTH=\' "$snapshot" || true)"',
      'echo "cred2=$(grep -c \'^export NGINX_BASIC_AUTH_2=\' "$snapshot" || true)"',
      'echo "realm=$(grep -c \'^export NGINX_BASIC_AUTH_REALM=\' "$snapshot" || true)"',
      'echo "file=$(grep -c \'^export NGINX_BASIC_AUTH_FILE=\' "$snapshot" || true)"',
      'echo "dir=$(grep -c \'^export NGINX_BASIC_AUTH_DIR=\' "$snapshot" || true)"',
    ].join('\n')]);
    assert.equal(
      check.exitCode,
      0,
      `secret-isolation: the snapshot check failed: ${check.stderr.trim()}`,
    );
    const found = {};
    for (const line of check.stdout.split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) found[line.slice(0, eq)] = line.slice(eq + 1).trim();
    }

    assert.equal(
      found.cred1,
      '0',
      [
        'docs/common.md › "The credentials never leave the entrypoint": NGINX_BASIC_AUTH is excluded from the /container/work/container-vars.sh snapshot that docker exec shells and later RUN steps source.',
        `expected 0 "export NGINX_BASIC_AUTH=" lines in the snapshot, got ${found.cred1}`,
      ].join(' '),
    );
    assert.equal(
      found.cred2,
      '0',
      [
        'docs/common.md › "The credentials never leave the entrypoint": numbered credentials (NGINX_BASIC_AUTH_2) are excluded from the snapshot with the same promise.',
        `expected 0 "export NGINX_BASIC_AUTH_2=" lines in the snapshot, got ${found.cred2}`,
      ].join(' '),
    );
    for (const [name, count] of [['realm', found.realm], ['file', found.file], ['dir', found.dir]]) {
      assert.ok(
        Number(count) >= 1,
        [
          'docs/common.md › "The credentials never leave the entrypoint": the _REALM, _FILE and _DIR companions are not credentials and are exported normally.',
          `expected the ${name} companion line in the snapshot, got ${count} matches`,
        ].join(' '),
      );
    }

    // The boot log reports each excluded variable. Information lines, not
    // warning lines — asserted as plain substrings on stdout, outside the
    // warning set. The ` (clear-text` suffix keeps the first phrase from
    // matching the numbered sibling's line.
    const log = await bootLog(c);
    assert.ok(
      log.stdout.includes('Not exporting variable: NGINX_BASIC_AUTH (clear-text'),
      [
        'docs/common.md › "The credentials never leave the entrypoint": the boot log prints `Not exporting variable: …` for each excluded credential.',
        'expected the exclusion report for NGINX_BASIC_AUTH in the boot log\'s stdout, got:\n' + log.stdout.slice(-3000),
      ].join(' '),
    );
    assert.ok(
      log.stdout.includes('Not exporting variable: NGINX_BASIC_AUTH_2 (clear-text'),
      [
        'docs/common.md › "The credentials never leave the entrypoint": the boot log prints the exclusion report for the numbered credential too.',
        'expected the exclusion report for NGINX_BASIC_AUTH_2 in the boot log\'s stdout, got:\n' + log.stdout.slice(-3000),
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(log, []);
  } finally {
    await remove(c);
  }
});

test("a per-proxy credential is absent from a proxy-mode boot's environments and snapshot like the global one", async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const c = await startDetached({ image, name: 'secret-isolation-proxy', env: PROXY_CREDENTIAL_ENV });
  try {
    await waitUntilReady(c);

    const collect = await exec(c, ['bash', '-c', COLLECT_SCRIPT]);
    assert.equal(
      collect.exitCode,
      0,
      `secret-isolation: the environment scan failed: ${collect.stderr.trim()}`,
    );
    const found = await matchCollectedEnvironments(c, PROXY_CREDENTIALS, 'PROXY_API_BASIC_AUTH_REALM');

    assertScanCollectedSomething(found, 'PROXY_API_BASIC_AUTH_REALM');
    assertCredentialsAbsent(found, PROXY_CREDENTIALS);
    assertUnreadableSetIsTheNginxWorkers(found);

    // The snapshot: the per-proxy credential excluded, the realm companion
    // exported normally.
    const check = await exec(c, ['bash', '-c', [
      'snapshot=/container/work/container-vars.sh',
      'echo "cred=$(grep -c \'^export PROXY_API_BASIC_AUTH=\' "$snapshot" || true)"',
      'echo "realm=$(grep -c \'^export PROXY_API_BASIC_AUTH_REALM=\' "$snapshot" || true)"',
    ].join('\n')]);
    assert.equal(
      check.exitCode,
      0,
      `secret-isolation: the snapshot check failed: ${check.stderr.trim()}`,
    );
    const snapshot = {};
    for (const line of check.stdout.split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) snapshot[line.slice(0, eq)] = line.slice(eq + 1).trim();
    }
    assert.equal(
      snapshot.cred,
      '0',
      [
        'docs/common.md › "The credentials never leave the entrypoint": PROXY_<KEY>_BASIC_AUTH holds a clear-text password like the global credential — it is excluded from the /container/work/container-vars.sh snapshot.',
        `expected 0 "export PROXY_API_BASIC_AUTH=" lines in the snapshot, got ${snapshot.cred}`,
      ].join(' '),
    );
    assert.ok(
      Number(snapshot.realm) >= 1,
      [
        'docs/common.md › "The credentials never leave the entrypoint": the _REALM companion is not a credential and is exported normally.',
        `expected the PROXY_API_BASIC_AUTH_REALM line in the snapshot, got ${snapshot.realm} matches`,
      ].join(' '),
    );

    // The boot log reports the exclusion of the per-proxy credential too.
    const log = await bootLog(c);
    assert.ok(
      log.stdout.includes('Not exporting variable: PROXY_API_BASIC_AUTH (clear-text'),
      [
        'docs/common.md › "The credentials never leave the entrypoint": the boot log prints `Not exporting variable: …` for each excluded credential — the per-proxy credential with the global ones.',
        'expected the exclusion report for PROXY_API_BASIC_AUTH in the boot log\'s stdout, got:\n' + log.stdout.slice(-3000),
      ].join(' '),
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(log, []);
  } finally {
    await remove(c);
  }
});

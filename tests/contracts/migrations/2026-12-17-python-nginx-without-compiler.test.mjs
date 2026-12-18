// Builds: python-nginx
// Guide: docs/migration/2026-12-17-python-nginx-without-compiler.md
// Tests: a build that compiled with the image compiler boots with the documented five-line warning
// Tests: an image whose build compiled nothing boots without the compiler warning and the compiler still works

// Migration contract for python-nginx without a compiler (2026-12-17).
//
// Documentation promises (docs/migration/2026-12-17-python-nginx-without-
// compiler.md):
// - "Until 2027-12-17 the compiler stays and works as before. It is wrapped,
//   so that a build relying on it says so" — and "Every container start of an
//   image whose build compiled something prints the warning again". The boot
//   warning is "the reliable half of the mechanism"; the build-log
//   [DEPRECATION] lines are NOT asserted (accepted limitation of 07-open-
//   questions.md: build tools swallow compiler output).
// - "Not affected: projects that install from wheels only. They see no
//   warning at all."
//
// Consumer setups (04-04): image form — a python-nginx consumer image whose
// build compiles one trivial C file with the image's wrapped compiler (offline
// and deterministic: a source file written inside the Dockerfile, compiled
// with the shipped gcc); a second consumer image variant compiles nothing.
//
// The five warning lines are one per printed line (04-04): the phrases come
// from the guide and the plan's 04-04 table; the last line's leading
// indentation is part of the printed line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../lib/builds.mjs';
import { buildConsumerImage } from '../../lib/image-build.mjs';
import { startDetached, exec, remove } from '../../lib/containers.mjs';
import { pollUntil } from '../../lib/wait.mjs';
import { bootLog, assertWarningSet } from '../../lib/boot-log.mjs';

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

function suiteLabel() {
  return process.env.NL_TEST_LABEL || 'local';
}

const WARNING_PHRASES = [
  "Warning: a build step of this image compiled '",
  'Warning: that compiler is deprecated and will be removed on 2027-12-17',
  'Warning: compiler used: ',
  'Warning: install the compiler in the stage of your Dockerfile that compiles instead, e.g.',
  'Warning:     RUN apt-get update && apt-get install -y --no-install-recommends build-essential && rm -rf /var/lib/apt/lists/*',
];
const GUIDE_URL = 'https://github.com/Neunerlei/docker-images/blob/main/docs/migration/2026-12-17-python-nginx-without-compiler.md';

test('a build that compiled with the image compiler boots with the documented five-line warning', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  // The consumer build compiles one trivial C file with the image's wrapped
  // compiler — offline (no network) and deterministic (a fixed source file).
  // The build succeeding proves the compiler stayed in the image and worked.
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'python-compiler-compiled',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      "RUN mkdir -p /tmp/src-tiny && printf 'int main(void){return 0;}\\n' > /tmp/src-tiny/tiny.c",
      'RUN cd /tmp/src-tiny && gcc tiny.c -o tiny.out',
      '',
    ].join('\n'),
  });
  const c = await startDetached({ image: consumer, name: 'python-compiler-compiled' });
  try {
    await waitUntilReady(c);
    // Every container start of an image whose build compiled something prints
    // the warning again: five lines, five phrases (04-04).
    assertWarningSet(await bootLog(c), WARNING_PHRASES);
    const log = await bootLog(c);
    assert.ok(
      log.stdout.includes(GUIDE_URL) || log.stderr.includes(GUIDE_URL),
      [
        'migration guide 2026-12-17-python-nginx-without-compiler.md: the boot warning points at the migration guide URL.',
        `expected ${JSON.stringify(GUIDE_URL)} in the boot log`,
      ].join(' '),
    );
  } finally {
    await remove(c);
  }
});

test('an image whose build compiled nothing boots without the compiler warning and the compiler still works', async (t) => {
  const image = targetOrSkip(t, 'python-nginx');
  if (image === null) return;
  const consumer = await buildConsumerImage({
    base: image,
    slug: 'python-compiler-clean',
    label: suiteLabel(),
    dockerfile: [
      `FROM ${image}`,
      'RUN test -d /opt',
      '',
    ].join('\n'),
  });
  const c = await startDetached({ image: consumer, name: 'python-compiler-clean' });
  try {
    await waitUntilReady(c);
    // A build that compiled nothing shows no warning: the warning set
    // (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);

    // The compiler stays in the image and works as before (the guide's
    // compatibility promise): the shipped gcc answers and compiles the same
    // trivial file at runtime.
    const version = await exec(c, ['bash', '-c', 'gcc --version']);
    assert.equal(
      version.exitCode,
      0,
      'migration guide 2026-12-17-python-nginx-without-compiler.md: the compiler stays in the image; expected gcc --version to exit 0, got '
        + version.exitCode,
    );
    const compile = await exec(c, ['bash', '-c', "printf 'int main(void){return 0;}\\n' > /tmp/nl-tiny.c && cd /tmp && gcc nl-tiny.c -o nl-tiny.out"]);
    assert.equal(
      compile.exitCode,
      0,
      'migration guide 2026-12-17-python-nginx-without-compiler.md: the compiler works as before; expected an offline compile of a trivial C file to exit 0, got '
        + compile.exitCode,
    );
  } finally {
    await remove(c);
  }
});

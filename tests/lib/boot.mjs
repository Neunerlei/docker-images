// Boot readiness and the shared in-container reads of the contracts.
//
// Boot readiness has one definition (04-02-build-and-environment.md "Waiting"
// rule 3): `docker exec ... supervisorctl status` reports every program
// RUNNING, and — for an image with a web server — the HTTP probe on / inside
// the container answers with any status code. The probe runs inside the
// container against localhost (04-02 "Hermetic inputs" rule 6), so readiness
// never depends on the host network. A container that stopped during boot, or
// a program in a terminal state (FATAL, EXITED, STOPPED), fails at once with
// a named reason; STARTING, BACKOFF and UNKNOWN keep polling. Every failure
// path carries the last supervisord status table in its message, so the
// deadline error names what the boot was doing when it went wrong.
//
// `http: false` is the readiness of worker mode: with the web server disabled
// (docs/common.md › "Worker Mode") there is nothing to probe on HTTP, so the
// poll waits for the supervisord table alone.
//
// envOf reads one environment variable as a docker exec shell sees it: the
// images wrap bash and the wrapper sources the container variables, so a
// variable the entrypoint derived is visible to the shell. An unset variable
// reads as ''.
//
// renderedNginxConfig returns the text of nginx -T inside the container: the
// full running configuration, with one "# configuration file <path>:" header
// per included file. The exit code of nginx -T must be 0 — anything else
// throws with the exit code and the nginx error output, so a broken rendered
// configuration fails with a named reason instead of a content assertion.
//
// The two output streams stay separate everywhere; no helper merges them
// (04-02, "Streams"): renderedNginxConfig captures stdout and stderr
// separately and joins them afterwards in a fixed order — stdout first, then
// stderr, one newline at the boundary, the same order the discovery diff of
// the compare mode joins its dumps with — so the text is deterministic no
// matter how the two streams interleave.
//
// Stable surface (01-01-contracts-and-stability.md, "The helper surface"):
// this module exports exactly waitUntilReady(container, options), envOf
// (container, name) and renderedNginxConfig(container).

import { exec } from './containers.mjs';
import { pollUntil } from './wait.mjs';

// Boot readiness values are generous (04-02, "Waiting"): the deadline is a
// timeout, not an expectation; no test asserts durations. The values were
// per-contract constants before this module existed, and every contract
// carried the same ones.
const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

/**
 * Waits until the container is boot-ready: every supervisord program reports
 * RUNNING, and — when `http` is true — the HTTP probe on / inside the
 * container answers with any status code. `http: false` is the readiness of
 * worker mode (no web server to probe).
 *
 * A container that stopped during boot fails at once with a named reason; a
 * program in a terminal state (FATAL, EXITED, STOPPED) fails at once too,
 * because it never recovers. STARTING, BACKOFF and UNKNOWN keep polling.
 * Every failure path carries the last supervisord status table in the
 * message.
 *
 * @param {{ name: string } | string} container - a startDetached() handle or a container name
 * @param {{ http?: boolean }} [options]
 * @returns {Promise<true>} resolves when the container is boot-ready
 * @throws {Error} when the deadline passes before the container is ready
 */
export async function waitUntilReady(container, { http = true } = {}) {
  let lastStatus = null;
  return pollUntil(async () => {
    const status = await exec(container, ['supervisorctl', 'status']);
    if (/is not running/i.test(status.stderr)) {
      // Fail at once with a named reason when the container died during boot;
      // retryable === false makes pollUntil rethrow instead of retrying until
      // the deadline. The last supervisord status table rides along.
      const stopped = `the container ${containerName(container)} stopped during boot: ${status.stderr.trim()}`;
      throw Object.assign(
        new Error(lastStatus === null ? stopped : `${stopped}\nlast supervisord status table:\n${lastStatus}`),
        { retryable: false },
      );
    }
    const table = status.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
    if (table.length === 0) return false; // supervisord is not answering yet; keep polling
    if (!table.every((line) => /\bRUNNING\b/.test(line))) {
      // Not every program is RUNNING: the whole status table rides in the
      // message, so the deadline error carries it. A program in a terminal
      // state (FATAL, EXITED or STOPPED) never recovers, so that error is
      // rethrown at once; STARTING, BACKOFF and UNKNOWN keep polling.
      lastStatus = table.join('\n');
      const error = new Error(`a supervisord program is not RUNNING on boot; supervisord status table:\n${lastStatus}`);
      if (table.some((line) => /\b(FATAL|EXITED|STOPPED)\b/.test(line))) error.retryable = false;
      throw error;
    }
    lastStatus = table.join('\n');
    if (!http) return true; // worker mode has no web server to probe
    // The probe answers with any status code — a 404 or a 500 is a boot that
    // reached the web server; what the server answers is the contracts' job.
    const probe = await exec(container, ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1/']);
    return probe.exitCode === 0 && /^\d{3}$/.test(probe.stdout.trim());
  }, { deadlineMs: BOOT_DEADLINE_MS, intervalMs: BOOT_INTERVAL_MS });
}

/**
 * The value of one environment variable as a docker exec shell sees it: the
 * images wrap bash and the wrapper sources the container variables, so a
 * variable the entrypoint derived is visible to the shell. An unset variable
 * reads as ''.
 *
 * @param {{ name: string } | string} container - a startDetached() handle or a container name
 * @param {string} name - the name of the environment variable
 * @returns {Promise<string>} the value with surrounding whitespace trimmed; '' when unset
 */
export async function envOf(container, name) {
  const out = await exec(container, ['bash', '-c', `printenv ${name} || true`]);
  return out.stdout.trim();
}

/**
 * The text of nginx -T inside the container: the full running configuration.
 * The exit code of nginx -T must be 0 — anything else throws with the exit
 * code and the nginx error output.
 *
 * stdout and stderr are captured separately and joined in a fixed order
 * (stdout first, then stderr, one newline at the boundary) — no helper merges
 * the streams; the join happens after both were captured separately.
 *
 * @param {{ name: string } | string} container - a startDetached() handle or a container name
 * @returns {Promise<string>} the nginx -T output as one string
 * @throws {Error} when nginx -T exits with a non-zero code
 */
export async function renderedNginxConfig(container) {
  const dump = await exec(container, ['bash', '-c', 'nginx -T']);
  if (dump.exitCode !== 0) {
    throw new Error(`nginx -T failed inside ${containerName(container)} (exit code ${dump.exitCode}):\n${(dump.stderr || dump.stdout).trim()}`);
  }
  // The fixed-order join (see the module header): nginx writes the
  // configuration dump to stdout and its notices to stderr, so stdout first
  // keeps the dump readable; the boundary newline keeps line-based
  // assertions stable when stdout does not end with one.
  const stdout = dump.stdout;
  const stderr = dump.stderr;
  return stdout + (stdout !== '' && !stdout.endsWith('\n') ? '\n' : '') + stderr;
}

/** The container name of a handle, for failure messages (handle or name). */
function containerName(container) {
  return typeof container === 'string' ? container : container?.name;
}

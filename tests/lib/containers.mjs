// Container lifecycle helpers (04-02-build-and-environment.md "Container
// lifecycle" and "Consumer setups").
//
// Every container the suite creates carries the label nl-test.suite=<label> and
// a name that starts with nl-test- (01-01-contracts-and-stability.md "The label
// and tag namespace"). Helpers register every container they create with the
// runner (NL_TEST_REGISTRY); the runner removes all registered containers when
// the contract file ends, including after an assertion failure. --keep spares
// the containers of failed contracts.
//
// The two output streams stay separate everywhere; no helper merges them
// (docker logs merges the streams, so no helper uses it). startDetached and
// runAttached use one sequence for every start: docker create, then the copy of
// the consumer setup, then docker start --attach (background for startDetached,
// foreground for runAttached), always through child_process.spawn with two
// pipes. The exit code of runAttached is read with docker inspect — the
// authoritative value, read before the runner removes the container.
//
// Containers that need no network start with --network none (hermetic inputs
// rule 5); the `network` field selects a dedicated Docker network instead.
//
// The optional `mounts` field (04-02-build-and-environment.md "Mounts") is an
// array of { type: 'bind', source, target, readOnly? },
// { type: 'volume', name, target, readOnly? } or
// { type: 'tmpfs', target, sizeBytes?, readOnly? }. A bind source must be a
// directory the suite created under its temporary directory (a path under the
// operating system's temporary directory whose name carries the suite's
// nl-test- prefix — the createConsumerSetup() directory is such a directory);
// a source inside the repository checkout is rejected: a bind mount from the
// checkout leaks the host user id and umask, and lets a chown change the
// checkout. For a volume the helper creates the volume when it does not
// exist, registers it for cleanup, and gives it the suite label
// nl-test.suite=<label> and the name nl-test-vol-<file id>-<slug>
// (01-01-contracts-and-stability.md "The label and tag namespace"). Within
// one contract file the same slug always maps to the same volume — a
// contract that replaces a container and needs the same volume declares the
// same mount again — and different slugs give different volumes. A tmpfs
// entry mounts a tmpfs at an absolute path inside the container; a sizeBytes
// of a positive integer bounds it. The `readOnly` spec field makes the root
// filesystem of the container read-only (--read-only); the read-only
// filesystem contract pairs it with tmpfs mounts for the writable paths.
//
// The optional `network` field of a spec takes the name createNetwork(slug)
// returned: a dedicated bridge network nl-test-net-<label>-f<file id>-<slug>-<n>
// carrying the suite label, registered for cleanup. On a user-defined network
// /etc/resolv.conf names the embedded DNS 127.0.0.11.
//
// The optional `dns` field of a spec is an array of DNS server addresses —
// the nameservers of the container; every entry becomes one --dns argument
// of docker create. Without a `network` (the container starts with
// --network none) Docker writes the servers into /etc/resolv.conf directly,
// exactly and in order — the multi-nameserver case of the resolver-area
// contracts, which use `dns` deliberately without a network; on a
// user-defined network the embedded DNS forwards external queries to these
// servers instead.
//
// Stable surface (01-01-contracts-and-stability.md): this module exports
// exactly startDetached(spec), runAttached(spec), exec(handle, cmd, options),
// stateOf(handle), stop(handle, options), createNetwork(slug), remove(handle)
// and removeLeftovers(label).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pollUntil } from './wait.mjs';

const CONTAINER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Resolved, because os.tmpdir() can itself be reached through a symlink; the
// comparison below must not depend on that.
const TEMP_ROOT = fs.realpathSync(os.tmpdir());
const slugCounters = new Map();
const volumesBySlug = new Map();
const networkCounters = new Map();

/**
 * Starts a container in the background and returns a handle.
 *
 * @param {{ image: string, name: string, cmd?: string[], env?: Record<string, string>,
 *           custom?: unknown, network?: string, mounts?: MountSpec[],
 *           readOnly?: boolean, dns?: string[] }} spec
 *   - `cmd` is the container command as an argument array; without `cmd` the
 *     image command runs.
 *   - `env` adds environment variables.
 *   - `custom` is a createConsumerSetup() result; its files are copied into the
 *     created container before it starts.
 *   - `network` selects a Docker network; without it the container starts with
 *     --network none.
 *   - `mounts` adds bind mounts of suite-created directories, suite volumes
 *     and tmpfs mounts (see "Mounts" below and 04-02-build-and-environment.md).
 *   - `readOnly` makes the root filesystem of the container read-only.
 *   - `dns` adds one --dns argument per entry: the nameservers of the
 *     container. Without a `network` Docker writes them into /etc/resolv.conf
 *     directly (the multi-nameserver case of the resolver contract); on a
 *     user-defined network the embedded DNS forwards to them.
 * @returns {Promise<{ name: string, image: string }>} the handle; bootLog()
 *   reads the collected streams from it.
 */
export async function startDetached(spec) {
  const mountArgs = await resolveMountArgs(spec?.mounts);
  const { args, name, image } = createArgs(spec, mountArgs);
  await dockerOrThrow(['create', ...args], `docker create failed for ${name}`);
  register({ kind: 'container', name });
  if (spec.custom !== undefined) await copyIn(name, spec.custom);
  const child = spawn('docker', ['start', '--attach', name], { stdio: ['ignore', 'pipe', 'pipe'] });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  // The attach client keeps the two pipes open for bootLog for as long as the
  // container runs — but it must not keep the contract file's node process
  // alive: node --test has to be able to exit while a container (a kept one,
  // or one a test relies on the runner to remove) is still running. Unref the
  // client and its pipes: they keep collecting while the event loop has other
  // work, and when the node process exits the client dies of EPIPE or when the
  // container is removed.
  child.unref();
  child.stdout.unref();
  child.stderr.unref();
  // The handle is returned only once the container has started (state running,
  // or exited when the container ran to a fast exit), so a first `docker exec`
  // cannot race the start: an exec against a container that is still being
  // started fails with "is not running", which a contract would otherwise
  // mistake for a container that died during boot.
  try {
    await pollUntil(async () => {
      const inspect = await runDocker(['inspect', '-f', '{{.State.Status}}', name]);
      return inspect.exitCode === 0 && ['running', 'exited'].includes(inspect.stdout.trim());
    }, { deadlineMs: 30000, intervalMs: 100 });
  } catch (error) {
    const startError = Buffer.concat(stderr).toString('utf8').trim();
    throw new Error(`docker start failed for ${name}: ${startError !== '' ? startError : error.message}`);
  }
  return { name, image, _proc: child, _stdout: stdout, _stderr: stderr };
}

/**
 * Runs a container to exit and returns the exit code and the two streams.
 * `cmd` is required (the container command is the subject of these runs).
 *
 * @param {{ image: string, name: string, cmd: string[], env?: Record<string, string>,
 *           custom?: unknown, network?: string, mounts?: MountSpec[],
 *           readOnly?: boolean, dns?: string[] }} spec
 * @returns {Promise<{ exitCode: number, stdout: string, stderr: string }>}
 */
export async function runAttached(spec) {
  if (spec?.cmd === undefined) throw new TypeError('runAttached: cmd is required (the container command as an argument array)');
  const mountArgs = await resolveMountArgs(spec?.mounts);
  const { args, name } = createArgs(spec, mountArgs);
  await dockerOrThrow(['create', ...args], `docker create failed for ${name}`);
  register({ kind: 'container', name });
  if (spec.custom !== undefined) await copyIn(name, spec.custom);
  const result = await runDocker(['start', '--attach', name]);
  // docker start --attach normally forwards the container exit code; docker
  // inspect is the authoritative value, read while the container still exists.
  const exitCode = await readExitCode(name, result.exitCode);
  return { exitCode, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Runs a command inside a running container. Always uses `docker exec -i`
 * (never -t: a TTY would merge the streams). The two streams stay separate.
 *
 * @param {{ name: string } | string} handle - a startDetached() handle or a container name
 * @param {string[]} cmd - the command as an argument array
 * @param {{ env?: Record<string, string>, user?: string, workdir?: string }} [options]
 * @returns {Promise<{ exitCode: number, stdout: string, stderr: string }>}
 */
export async function exec(handle, cmd, options = {}) {
  const name = containerNameOf(handle);
  if (!Array.isArray(cmd) || cmd.length === 0) {
    throw new TypeError('exec: cmd must be a non-empty argument array');
  }
  const args = ['exec', '-i'];
  if (options.user !== undefined) args.push('-u', String(options.user));
  if (options.workdir !== undefined) args.push('-w', String(options.workdir));
  for (const [key, value] of Object.entries(options.env ?? {})) args.push('-e', `${key}=${value}`);
  args.push(name, ...cmd.map((part) => String(part)));
  return runDocker(args);
}

/**
 * Returns the state of the container of a handle: `{ status, exitCode }`.
 * `status` is the Docker state (for example `running` or `exited`); `exitCode`
 * is the container's exit code and `null` while the container runs. A contract
 * uses it to observe that a container stopped and with which code.
 *
 * @param {{ name: string } | string} handle - a startDetached() handle or a container name
 * @returns {Promise<{ status: string, exitCode: number | null }>}
 */
export async function stateOf(handle) {
  const name = containerNameOf(handle);
  const inspect = await runDocker(['inspect', '-f', '{{json .State}}', name]);
  if (inspect.exitCode !== 0) {
    throw new Error(`docker inspect failed for ${name}:\n${inspect.stderr.trim()}`);
  }
  let state;
  try {
    state = JSON.parse(inspect.stdout.trim());
  } catch {
    throw new Error(`could not parse the state of ${name}: ${inspect.stdout.trim()}`);
  }
  return {
    status: state.Status,
    exitCode: state.Status === 'running' ? null : state.ExitCode,
  };
}

/**
 * Stops the container of a handle gracefully: a `docker stop` with `-t` and
 * the timeout (default 10 seconds), then it waits until the container is
 * stopped and returns the container's exit code, read with `docker inspect`
 * as stateOf() does. The container stays until remove() is called; stop
 * registers nothing new — it works on a container the runner already tracks.
 *
 * @param {{ name: string } | string} handle - a startDetached() handle or a container name
 * @param {{ timeoutSeconds?: number }} [options]
 * @returns {Promise<{ exitCode: number }>} the exit code of the stopped container
 */
export async function stop(handle, { timeoutSeconds = 10 } = {}) {
  const name = containerNameOf(handle);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new TypeError('stop: timeoutSeconds must be a positive integer number of seconds');
  }
  await dockerOrThrow(['stop', '-t', String(timeoutSeconds), name], `docker stop failed for ${name}`);
  // docker stop returns once the container stopped; the poll below is the
  // wait until the state is no longer running, so the exit code read after it
  // is the exit code of the stopped container (04-02, "Waiting": every wait
  // is a poll with a deadline).
  let state = null;
  await pollUntil(async () => {
    state = await stateOf(name);
    return state.status !== 'running';
  }, { deadlineMs: timeoutSeconds * 1000 + 30000, intervalMs: 100 });
  return { exitCode: state.exitCode };
}

/**
 * Stops and removes the container of a handle in one step. Removing an already
 * removed container is a no-op.
 */
export async function remove(handle) {
  const name = containerNameOf(handle);
  const result = await runDocker(['rm', '-f', name]);
  if (result.exitCode !== 0 && !/no such container/i.test(result.stderr)) {
    throw new Error(`docker rm -f failed for ${name}:\n${result.stderr.trim()}`);
  }
  if (handle && handle._proc && handle._proc.exitCode === null) {
    try { handle._proc.kill(); } catch { /* the attach client is already gone */ }
  }
}

/**
 * Creates a dedicated bridge network for contracts that need one (proxy
 * contracts with sibling containers, the resolver contract): the network is
 * named nl-test-net-<label>-f<file id>-<slug>-<n> (the same counting as
 * container names, f0 without NL_TEST_FILE_ID), carries the suite label
 * nl-test.suite=<label>, and is registered for cleanup. The `network` field of
 * a startDetached()/runAttached() spec takes the returned name.
 *
 * @param {string} slug - a name-safe slug of the contract's choosing
 * @returns {Promise<string>} the network name
 */
export async function createNetwork(slug) {
  if (typeof slug !== 'string' || !CONTAINER_NAME_RE.test(slug)) {
    throw new TypeError(`createNetwork: slug must match ${CONTAINER_NAME_RE.source}`);
  }
  const label = suiteLabel();
  const next = (networkCounters.get(slug) ?? 0) + 1;
  networkCounters.set(slug, next);
  const name = `nl-test-net-${label}-f${fileIdOf()}-${slug}-${next}`;
  await dockerOrThrow(
    ['network', 'create', '--driver', 'bridge', '--label', `nl-test.suite=${label}`, name],
    `docker network create failed for ${name}`,
  );
  register({ kind: 'network', name });
  return name;
}

/**
 * Removes leftover containers, volumes and networks that carry the suite label
 * nl-test.suite=<label>. Called by the runner before a run starts; a crashed
 * earlier run leaves nothing behind. Resources without the exact label —
 * including leftovers of a previous suite generation — are left alone.
 */
export async function removeLeftovers(label) {
  const removed = { containers: 0, volumes: 0, networks: 0 };
  const containers = await runDocker(['ps', '-aq', '--filter', `label=nl-test.suite=${label}`]);
  for (const id of lines(containers.stdout)) {
    const result = await runDocker(['rm', '-f', id]);
    if (result.exitCode === 0) removed.containers += 1;
  }
  const volumes = await runDocker(['volume', 'ls', '-q', '--filter', `label=nl-test.suite=${label}`]);
  for (const name of lines(volumes.stdout)) {
    const result = await runDocker(['volume', 'rm', name]);
    if (result.exitCode === 0) removed.volumes += 1;
  }
  const networks = await runDocker(['network', 'ls', '--filter', `label=nl-test.suite=${label}`, '--format', '{{.Name}}']);
  for (const name of lines(networks.stdout)) {
    const result = await runDocker(['network', 'rm', name]);
    if (result.exitCode === 0) removed.networks += 1;
  }
  return removed;
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

function createArgs(spec, mountArgs = []) {
  if (!spec || typeof spec.image !== 'string' || spec.image === '') {
    throw new TypeError('startDetached/runAttached: spec.image is required');
  }
  if (typeof spec.name !== 'string' || !CONTAINER_NAME_RE.test(spec.name)) {
    throw new TypeError(`startDetached/runAttached: spec.name must match ${CONTAINER_NAME_RE.source}`);
  }
  if (spec.cmd !== undefined && (!Array.isArray(spec.cmd) || spec.cmd.length === 0)) {
    throw new TypeError('startDetached/runAttached: cmd must be a non-empty argument array when given');
  }
  const label = suiteLabel();
  const name = nextContainerName(spec.name, label);
  const args = [
    '--name', name,
    '--label', `nl-test.suite=${label}`,
    '--network', spec.network ?? 'none',
    // Never pull: every image reference in the suite resolves to a local
    // build or an explicit --image override; a missing image must fail fast.
    '--pull', 'never',
  ];
  if (spec.readOnly !== undefined) {
    if (typeof spec.readOnly !== 'boolean') {
      throw new TypeError('startDetached/runAttached: readOnly must be a boolean');
    }
    if (spec.readOnly) args.push('--read-only');
  }
  if (spec.dns !== undefined) {
    if (!Array.isArray(spec.dns) || spec.dns.some((server) => typeof server !== 'string' || server.trim() === '')) {
      throw new TypeError('startDetached/runAttached: dns must be an array of DNS server address strings');
    }
    // Every entry becomes one --dns argument of docker create.
    for (const server of spec.dns) args.push('--dns', server);
  }
  args.push(...mountArgs);
  for (const [key, value] of Object.entries(spec.env ?? {})) args.push('-e', `${key}=${value}`);
  args.push(spec.image);
  if (spec.cmd !== undefined) args.push(...spec.cmd.map((part) => String(part)));
  return { args, name, image: spec.image };
}

// ---------------------------------------------------------------------------
// mounts (04-02-build-and-environment.md "Mounts")
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} MountSpec
 * @property {'bind'|'volume'|'tmpfs'} type
 * @property {string} [source] - bind: an absolute path of a directory the
 *   suite created under its temporary directory (never inside the checkout)
 * @property {string} [name] - volume: the slug of the suite volume; the helper
 *   mounts it as nl-test-vol-<file id>-<slug> and creates the volume with
 *   the suite label when it does not exist — the same slug always resolves to
 *   the same volume within one contract file
 * @property {string} target - the mount point inside the container
 *   (absolute; for tmpfs: the tmpfs mount point)
 * @property {number} [sizeBytes] - tmpfs: the tmpfs size bound in bytes
 * @property {boolean} [readOnly]
 */

/**
 * Validates the declared mounts and turns them into `--mount` arguments,
 * creating declared volumes that do not exist yet (registered for cleanup).
 * Must run before `docker create`, so a rejected mount or a failed volume
 * creation fails the contract before any container exists.
 *
 * @param {MountSpec[]|undefined} mounts
 * @returns {Promise<string[]>} the `--mount` argument pairs (possibly empty)
 */
async function resolveMountArgs(mounts) {
  if (mounts === undefined) return [];
  if (!Array.isArray(mounts)) {
    throw new TypeError('mounts must be an array of { type, source|name, target, readOnly? }');
  }
  const args = [];
  for (const [index, mount] of mounts.entries()) {
    if (!mount || typeof mount !== 'object' || Array.isArray(mount)) {
      throw new TypeError(`mounts[${index}] must be an object of { type, source|name|target, target, sizeBytes?, readOnly? }`);
    }
    if (mount.readOnly !== undefined && typeof mount.readOnly !== 'boolean') {
      throw new TypeError(`mounts[${index}]: readOnly must be a boolean`);
    }
    const readOnly = mount.readOnly === true ? ',readonly' : '';
    if (mount.type === 'bind') {
      const source = bindSourceToMount(mount.source, index);
      assertTarget(mount.target, index);
      args.push('--mount', `type=bind,source=${source},target=${mount.target}${readOnly}`);
    } else if (mount.type === 'volume') {
      assertVolumeSlug(mount.name, index);
      assertTarget(mount.target, index);
      const volume = await ensureVolume(mount.name);
      args.push('--mount', `type=volume,source=${volume},target=${mount.target}${readOnly}`);
    } else if (mount.type === 'tmpfs') {
      assertTarget(mount.target, index);
      const options = [];
      if (mount.readOnly === true) options.push('ro');
      if (mount.sizeBytes !== undefined) {
        if (!Number.isInteger(mount.sizeBytes) || mount.sizeBytes <= 0) {
          throw new TypeError(`mounts[${index}]: sizeBytes must be a positive integer, got ${JSON.stringify(mount.sizeBytes)}`);
        }
        options.push(`size=${mount.sizeBytes}`);
      }
      args.push('--tmpfs', options.length > 0 ? `${mount.target}:${options.join(',')}` : mount.target);
    } else {
      throw new TypeError(`mounts[${index}]: type must be "bind", "volume" or "tmpfs", got ${JSON.stringify(mount.type)}`);
    }
  }
  return args;
}

/**
 * Validates a bind source: an absolute path of an existing directory under
 * the operating system's temporary directory whose name carries the suite's
 * nl-test- prefix — the namespace every suite-created temporary directory
 * uses (createConsumerSetup() dirs, the runner's run dir). A source inside
 * the repository checkout is rejected: a bind mount from the checkout leaks
 * the host user id and umask, and lets a chown change the checkout itself.
 */
function bindSourceToMount(source, index) {
  if (typeof source !== 'string' || source === '') {
    throw new TypeError(`mounts[${index}]: a bind mount needs a source path`);
  }
  if (!path.isAbsolute(source)) {
    throw new TypeError(`mounts[${index}]: bind source ${JSON.stringify(source)} must be an absolute path`);
  }
  let real;
  try {
    real = fs.realpathSync(path.resolve(source));
  } catch {
    throw new TypeError(`mounts[${index}]: bind source ${JSON.stringify(source)} does not exist (the suite must create the directory before it declares the mount)`);
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new TypeError(`mounts[${index}]: bind source ${JSON.stringify(real)} must be a directory`);
  }
  if (real === REPO_ROOT || real.startsWith(REPO_ROOT + path.sep)) {
    throw new TypeError(`mounts[${index}]: bind source ${JSON.stringify(real)} is inside the repository checkout — files enter containers as a copy (the custom field), the only bind mounts are directories the suite created under its temporary directory`);
  }
  if (real === TEMP_ROOT || !real.startsWith(TEMP_ROOT + path.sep)) {
    throw new TypeError(`mounts[${index}]: bind source ${JSON.stringify(real)} must be a directory the suite created under its temporary directory (${TEMP_ROOT})`);
  }
  if (!path.basename(real).startsWith('nl-test-')) {
    throw new TypeError(`mounts[${index}]: bind source ${JSON.stringify(real)} must carry the suite's nl-test- temporary-directory prefix (the createConsumerSetup() directory is such a directory)`);
  }
  return real;
}

function assertTarget(target, index) {
  if (typeof target !== 'string' || !target.startsWith('/')) {
    throw new TypeError(`mounts[${index}]: target must be an absolute container path, got ${JSON.stringify(target)}`);
  }
}

function assertVolumeSlug(name, index) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) {
    throw new TypeError(`mounts[${index}]: a volume mount needs a name (slug) matching [A-Za-z0-9][A-Za-z0-9_.-]*, got ${JSON.stringify(name)}`);
  }
}

/**
 * Returns the suite volume for a slug, creating it with the suite label when
 * it does not exist, and registering it for cleanup — once, on the first call
 * for the slug. The name follows the namespace table of
 * 01-01-contracts-and-stability.md: nl-test-vol-<file id>-<slug>, without a
 * counter: within one contract file the same slug always returns the same
 * volume, so a contract that replaces a container and needs the same volume
 * declares the same mount again; different slugs give different volumes. The
 * volume lives for the whole contract file and is removed with the file's
 * other registered resources.
 */
async function ensureVolume(slug) {
  const known = volumesBySlug.get(slug);
  if (known !== undefined) return known;
  const label = suiteLabel();
  const name = `nl-test-vol-${fileIdOf()}-${slug}`;
  const inspect = await runDocker(['volume', 'inspect', name]);
  if (inspect.exitCode !== 0) {
    await dockerOrThrow(
      ['volume', 'create', '--label', `nl-test.suite=${label}`, name],
      `docker volume create failed for ${name}`,
    );
  }
  volumesBySlug.set(slug, name);
  register({ kind: 'volume', name });
  return name;
}

/** The suite file id of this contract file: NL_TEST_FILE_ID, or 0. */
function fileIdOf() {
  const fileId = process.env.NL_TEST_FILE_ID ?? '0';
  if (!/^\d+$/.test(fileId)) {
    throw new Error(`invalid NL_TEST_FILE_ID: ${JSON.stringify(fileId)} (expected a non-negative integer)`);
  }
  return fileId;
}

function nextContainerName(slug, label) {
  const next = (slugCounters.get(slug) ?? 0) + 1;
  slugCounters.set(slug, next);
  // The file id namespaces the names per contract file (NL_TEST_FILE_ID, set
  // by the runner to the file's index): two contract files that use the same
  // slug cannot collide under --parallel greater than 1. A file run directly
  // with node --test has no file id and uses f0.
  return `nl-test-${label}-f${fileIdOf()}-${slug}-${next}`;
}

function containerNameOf(handle) {
  const name = typeof handle === 'string' ? handle : handle?.name;
  if (typeof name !== 'string' || name === '') {
    throw new TypeError('expected a startDetached() handle or a container name');
  }
  return name;
}

async function readExitCode(name, startExitCode) {
  const inspect = await runDocker(['inspect', '-f', '{{.State.ExitCode}}', name]);
  if (inspect.exitCode === 0) {
    const parsed = Number.parseInt(inspect.stdout.trim(), 10);
    if (Number.isInteger(parsed)) return parsed;
  }
  if (Number.isInteger(startExitCode)) return startExitCode;
  throw new Error(`could not read the exit code of ${name}:\n${inspect.stderr.trim()}`);
}

async function copyIn(name, custom) {
  if (!custom || !Array.isArray(custom.entries)) {
    throw new TypeError('custom must be the return value of createConsumerSetup()');
  }
  const tar = buildTar(custom.entries);
  const result = await runDocker(['cp', '-', `${name}:/`], { input: tar });
  if (result.exitCode !== 0) {
    throw new Error(`docker cp failed for ${name}:\n${result.stderr.trim()}`);
  }
}

function lines(text) {
  return text.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

async function dockerOrThrow(args, message) {
  const result = await runDocker(args);
  if (result.exitCode !== 0) {
    throw new Error(`${message}:\n${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result;
}

function runDocker(args, { input } = {}) {
  const child = spawn('docker', args, {
    stdio: input === undefined ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({
      exitCode: code,
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
    }));
    if (input !== undefined) child.stdin.end(input);
  });
}

/**
 * Builds one ustar tar stream (no third-party package) holding every declared
 * file. The stream is extracted by `docker cp - <container>:/`; missing parent
 * directories are created by the copy. Entries carry uid/gid 0, so the copied
 * files are owned by root — the default of the copy.
 */
function buildTar(entries) {
  const chunks = [];
  for (const { source, target } of entries) {
    const content = fs.readFileSync(source);
    const { name, prefix } = splitUstarName(target);
    chunks.push(tarBlock({ name, prefix, size: content.length }));
    chunks.push(content);
    const padding = (512 - (content.length % 512)) % 512;
    if (padding > 0) chunks.push(Buffer.alloc(padding, 0));
  }
  chunks.push(Buffer.alloc(1024, 0)); // end-of-archive marker
  return Buffer.concat(chunks);
}

function tarBlock({ name, prefix, size, mode = 0o644 }) {
  const block = Buffer.alloc(512, 0);
  block.write(name, 0, 100, 'utf8');
  writeOctal(block, 100, 8, mode);
  writeOctal(block, 108, 8, 0); // uid 0 -> root
  writeOctal(block, 116, 8, 0); // gid 0 -> root
  writeOctal(block, 124, 12, size);
  writeOctal(block, 136, 12, 0); // mtime 0 -> a deterministic stream
  block.write('        ', 148, 8, 'utf8'); // checksum placeholder: 8 spaces
  block.write('0', 156, 1, 'utf8'); // typeflag: regular file
  block.write('ustar\0', 257, 6, 'utf8');
  block.write('00', 263, 2, 'utf8');
  if (prefix !== '') block.write(prefix, 345, 155, 'utf8');
  let checksum = 0;
  for (const byte of block) checksum += byte;
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'utf8');
  return block;
}

function writeOctal(block, offset, length, value) {
  block.write(`${value.toString(8).padStart(length - 1, '0')}\0`, offset, length, 'utf8');
}

/** Splits a path into the ustar name/prefix fields (100 + 155 bytes). */
function splitUstarName(target) {
  if (Buffer.byteLength(target, 'utf8') <= 100) return { name: target, prefix: '' };
  const slashes = [...target].flatMap((char, index) => (char === '/' ? [index] : []));
  for (const index of slashes.reverse()) {
    const name = target.slice(index + 1);
    const prefix = target.slice(0, index);
    if (Buffer.byteLength(name, 'utf8') <= 100 && Buffer.byteLength(prefix, 'utf8') <= 155) {
      return { name, prefix };
    }
  }
  throw new Error(`tar entry name is too long for ustar: ${JSON.stringify(target)}`);
}

function suiteLabel() {
  const label = process.env.NL_TEST_LABEL || 'local';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(label)) {
    throw new Error(`invalid suite label: ${JSON.stringify(label)} (NL_TEST_LABEL must match [A-Za-z0-9][A-Za-z0-9_.-]*)`);
  }
  return label;
}

/**
 * Appends one cleanup entry to the runner registry (NL_TEST_REGISTRY).
 * Duplicated deliberately small in each helper module: the helper surface of
 * 01-01-contracts-and-stability.md is closed, so there is no shared registry
 * module.
 */
function register(entry) {
  const registryFile = process.env.NL_TEST_REGISTRY;
  if (!registryFile) return;
  try {
    fs.appendFileSync(registryFile, `${JSON.stringify(entry)}\n`);
  } catch {
    // A registry write must never fail a test; the runner sweeps the suite
    // label at the start of the next run as the safety net.
  }
}

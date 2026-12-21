// Consumer setups in run form (04-02-build-and-environment.md "Consumer setups").
//
// A consumer setup is declared in code: an object with files and environment
// variables. Nothing is read from the machine. The declared files are written
// into a fresh temporary directory outside the repository checkout; the
// directory is registered with the runner (NL_TEST_REGISTRY), which removes it
// when the contract file ends.
//
// The returned setup is passed to startDetached()/runAttached() as `custom`.
// The container helpers copy the files into a created, not started, container
// with one tar stream through `docker cp - <container>:/` — never as a bind
// mount from the checkout.
//
// Stable surface (01-01-contracts-and-stability.md): this module exports
// exactly createConsumerSetup({files, env}).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Writes the declared files into a fresh temporary directory and returns the
 * setup.
 *
 * @param {{ files?: Record<string, string>, env?: Record<string, string> }} declaration
 *   - a `files` key starting with "/" is an absolute path in the container;
 *     any other key is relative to /container/custom.
 *   - `env` is returned unchanged as the environment of the setup; contracts
 *     pass it on as the `env` field of startDetached()/runAttached().
 * @returns {{ dir: string, env: Record<string, string>, entries: Array<{ source: string, target: string }> }}
 *   `entries` maps each temporary file (source) to its container path
 *   (target, relative to /) — internal plumbing consumed by the container
 *   helpers; contracts treat the setup object as opaque.
 */
export function createConsumerSetup({ files = {}, env = {} } = {}) {
  if (files === null || typeof files !== 'object' || Array.isArray(files)) {
    throw new TypeError('createConsumerSetup: files must be an object of container path -> file content');
  }
  if (env === null || typeof env !== 'object' || Array.isArray(env)) {
    throw new TypeError('createConsumerSetup: env must be an object of variable name -> value');
  }
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== 'string') {
      throw new TypeError(`createConsumerSetup: env value for ${JSON.stringify(name)} must be a string`);
    }
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-test-consumer-'));
  register({ kind: 'dir', path: dir });

  const entries = [];
  const pathsByTarget = new Map();
  let index = 0;
  for (const [key, content] of Object.entries(files)) {
    if (typeof content !== 'string') {
      throw new TypeError(`createConsumerSetup: file content for ${JSON.stringify(key)} must be a string`);
    }
    if (key === '' || key === '/') {
      throw new TypeError('createConsumerSetup: a file key must not be empty');
    }
    const target = key.startsWith('/') ? key.slice(1) : `container/custom/${key}`;
    assertSafeTarPath(target, key);
    if (pathsByTarget.has(target)) {
      throw new TypeError(
        `createConsumerSetup: file keys ${JSON.stringify(pathsByTarget.get(target))} and ${JSON.stringify(key)} both map to the container path ${JSON.stringify(`/${target}`)}`,
      );
    }
    pathsByTarget.set(target, key);
    // Temporary file names are indexed (file-<n>), not derived from the key:
    // two keys like "x/a" and "x__a" would otherwise flatten to the same
    // temporary file name. The container path travels in the tar entry.
    const source = path.join(dir, `file-${index}`);
    index += 1;
    fs.writeFileSync(source, content, { encoding: 'utf8', mode: 0o644 });
    entries.push({ source, target });
  }

  return { dir, env, entries };
}

/** Rejects paths that would escape the tar extraction root. */
function assertSafeTarPath(target, key) {
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new TypeError(`createConsumerSetup: unsafe file key ${JSON.stringify(key)}`);
    }
  }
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

// Image builds with release parity (04-02-build-and-environment.md "Release
// parity"). The suite builds every image under test with the same build as the
// release tooling: build context src/<image>/<version>, named context
// common=src/_common plus image-common=src/<image>/_common when that directory
// exists, build argument SOURCE_IMAGE=<base image reference>, platform
// linux/amd64, tag nl-test/<build>:<label>.
//
// The suite never creates a tag that starts with neunerlei/ and never pushes.
// Each named context is added only when its directory exists, mirroring the
// release build.
//
// Stable surface (01-01-contracts-and-stability.md): this module exports
// buildImage(build, {label}) and buildConsumerImage({base, dockerfile, slug,
// label}). buildUnitImage(build, {label}) is added by phase 2b (task 2b.1).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBuild } from './builds.mjs';

/** Repository root, resolved from this file's location (tests/lib/). */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Builds the image under test for one build and returns its tag.
 *
 * The SOURCE_IMAGE build argument comes from the builds table, or from
 * NL_TEST_SOURCE_IMAGE when the runner set it (`--source-image <ref>`; the
 * runner validates that exactly one build is selected).
 *
 * @param {string} build - a build name of the builds table
 * @param {{ label: string }} options
 * @returns {Promise<string>} the image tag, `nl-test/<build>:<label>`
 * @throws {Error} when the build name is unknown or docker build fails
 */
export async function buildImage(build, { label } = {}) {
  const entry = resolveBuild(build);
  if (typeof label !== 'string' || label === '') throw new TypeError('buildImage: label is required');
  const source = path.join(REPO_ROOT, entry.source);
  const dockerfile = path.join(source, 'Dockerfile');
  if (!fs.existsSync(dockerfile)) {
    throw new Error(`buildImage: no Dockerfile in the build context ${entry.source}`);
  }
  const sourceImage = process.env.NL_TEST_SOURCE_IMAGE || entry.baseImage;
  const tag = `nl-test/${build}:${label}`;
  const args = [
    'build',
    '--platform', 'linux/amd64',
    '--build-arg', `SOURCE_IMAGE=${sourceImage}`,
    '-f', dockerfile,
    '-t', tag,
  ];
  for (const [name, directory] of Object.entries(entry.namedContexts)) {
    const contextPath = path.join(REPO_ROOT, directory);
    if (!fs.existsSync(contextPath)) continue; // added only when the directory exists
    args.push('--build-context', `${name}=${contextPath}`);
  }
  args.push(source);

  const result = await runDockerVisible(args);
  if (result.exitCode !== 0) {
    throw new Error(`docker build failed for ${build} (${tag}, exit code ${result.exitCode})`);
  }
  return tag;
}

/**
 * Builds a small consumer image from a Dockerfile string whose first stage is
 * `FROM <image under test>`. It is for the contracts that must run build mode
 * or ship override files. The image is tagged in the nl-test-consumer/
 * namespace and never pushed.
 *
 * @param {{ base: string, dockerfile: string, slug: string, label: string }} spec
 * @returns {Promise<string>} the image tag, `nl-test-consumer/<slug>:<label>`
 */
export async function buildConsumerImage({ base, dockerfile, slug, label } = {}) {
  if (typeof base !== 'string' || base === '') throw new TypeError('buildConsumerImage: base is required');
  if (typeof dockerfile !== 'string' || dockerfile === '') throw new TypeError('buildConsumerImage: dockerfile is required');
  if (typeof slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(slug)) {
    throw new TypeError('buildConsumerImage: slug must match [A-Za-z0-9][A-Za-z0-9_.-]*');
  }
  if (typeof label !== 'string' || label === '') throw new TypeError('buildConsumerImage: label is required');
  const firstStage = /^\s*FROM\s+(\S+)/m.exec(dockerfile)?.[1];
  if (firstStage !== base) {
    throw new TypeError(`buildConsumerImage: the first stage must be FROM ${base}, got ${firstStage ?? 'no FROM line'}`);
  }
  const tag = `nl-test-consumer/${slug}:${label}`;
  const contextDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-test-consumer-image-'));
  try {
    fs.writeFileSync(path.join(contextDir, 'Dockerfile'), dockerfile, 'utf8');
    const result = await runDockerVisible([
      'build',
      '--platform', 'linux/amd64',
      '-f', path.join(contextDir, 'Dockerfile'),
      '-t', tag,
      contextDir,
    ]);
    if (result.exitCode !== 0) {
      throw new Error(`consumer image build failed for ${tag} (exit code ${result.exitCode})`);
    }
  } finally {
    fs.rmSync(contextDir, { recursive: true, force: true });
  }
  return tag;
}

/** Runs docker with inherited stdio, so build output streams to the runner. */
function runDockerVisible(args) {
  const child = spawn('docker', args, { stdio: 'inherit' });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ exitCode: code }));
  });
}

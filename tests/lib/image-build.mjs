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
// buildImage(build, {label}), buildUnitImage(build, {label}) and
// buildConsumerImage({base, dockerfile, slug, label}).

/**
 * bats-core comes from the official image, pinned (04-06-unit-tier.md "Where
 * bats comes from"): multi-arch pin, never installed on the host, never
 * vendored into the repository, never downloaded at test time. The digest is
 * the multi-arch manifest digest of bats/bats:1.14.0.
 */
const BATS_IMAGE = 'bats/bats:1.14.0@sha256:5322b877351fda0cc435de8c6116de7d0a2ec79d7c680132a0ef329a633bc66f';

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
 * Builds the throwaway unit image for one build (04-06-unit-tier.md "The
 * throwaway image") and returns its tag. The recipe:
 *
 *   1. FROM <image under test>            — the base of the throwaway image
 *   2. COPY --from <pinned bats> /opt/bats /opt/bats
 *   3. RUN ln -sf /opt/bats/bin/bats /usr/local/bin/bats
 *   4. COPY tests/unit/ → /nl-test/unit/
 *
 * Step 3 creates the link instead of a COPY --from of /usr/local/bin/bats:
 * COPY --from of a symlink copies a regular file, and that file fails with
 * `env: '/usr/local/libexec/bats-core/bats': No such file or directory`; with
 * the link, `bats --version` prints `Bats 1.14.0`.
 *
 * The build context is a temporary directory that holds a copy of tests/unit/
 * — never the repository checkout. The image is tagged in the nl-test-unit/
 * namespace and never pushed; it is disposable and every run rebuilds it from
 * cache (the bats layers stay cached; only a changed tests/unit/ busts the
 * last layer).
 *
 * @param {string} build - a build name of the builds table
 * @param {{ label: string, base?: string }} options
 *   base overrides the image under test the throwaway image derives from
 *   (`--image <build>=<ref>`); default `nl-test/<build>:<label>`.
 * @returns {Promise<string>} the image tag, `nl-test-unit/<build>:<label>`
 * @throws {Error} when the build name is unknown, tests/unit/ is missing or
 *   docker build fails
 */
export async function buildUnitImage(build, { label, base } = {}) {
  resolveBuild(build);
  if (typeof label !== 'string' || label === '') throw new TypeError('buildUnitImage: label is required');
  const baseRef = typeof base === 'string' && base !== '' ? base : `nl-test/${build}:${label}`;
  const unitDir = path.join(REPO_ROOT, 'tests', 'unit');
  if (!fs.existsSync(unitDir)) {
    throw new Error('buildUnitImage: tests/unit/ does not exist — there are no unit tests to bake into the image');
  }
  const tag = `nl-test-unit/${build}:${label}`;
  // The build context is a temporary directory holding a COPY of tests/unit/,
  // never the repository checkout (the checkout must not enter any image as a
  // bind-mounted context).
  const contextDir = fs.mkdtempSync(path.join(os.tmpdir(), `nl-test-unit-image-${label}-`));
  try {
    fs.cpSync(unitDir, path.join(contextDir, 'unit'), { recursive: true });
    const dockerfile = [
      `FROM ${baseRef}`,
      `COPY --from=${BATS_IMAGE} /opt/bats /opt/bats`,
      'RUN ln -sf /opt/bats/bin/bats /usr/local/bin/bats',
      'COPY unit/ /nl-test/unit/',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(contextDir, 'Dockerfile'), dockerfile, 'utf8');
    const result = await runDockerVisible([
      'build',
      '-f', path.join(contextDir, 'Dockerfile'),
      '-t', tag,
      contextDir,
    ]);
    if (result.exitCode !== 0) {
      throw new Error(`unit image build failed for ${build} (${tag}, exit code ${result.exitCode})`);
    }
  } finally {
    fs.rmSync(contextDir, { recursive: true, force: true });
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

/**
 * Runs docker with its output forwarded to the caller's standard error while
 * the build runs. Inside a contract child the caller's stdout is the TAP
 * stream of `node --test`, so the build log must never land there; on
 * standard error it stays visible in the runner output and in the CI log.
 */
function runDockerVisible(args) {
  const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => process.stderr.write(chunk));
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ exitCode: code }));
  });
}

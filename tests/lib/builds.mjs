// The builds table and target resolution of the suite.
//
// The table is the one in ideas/test-refactor/plan/04-02-build-and-environment.md
// ("Builds in scope"). One entry per in-scope build; each build comes from its
// newest source directory. The php-nginx build from src/php-nginx/8.2 and the
// legacy images under src/php/ are out of scope.
//
// Stable surface (01-01-contracts-and-stability.md): this module exports exactly
// BUILDS, resolveBuild(name), resolveTarget(build), selectedBuilds(),
// targetOrSkip(t, build) and BuildNotSelected. Everything else here is internal
// plumbing; the other helper modules keep their own private copies of the label
// resolution.
//
// The runner passes its selection to the contract child processes through
// environment variables; the same variables make this module work when a
// contract file is run directly with `node --test`:
//
//   NL_TEST_LABEL      the suite label ("local" when unset; CI sets the run id)
//   NL_TEST_BUILDS     comma-separated selected builds (unset: all builds)
//   NL_TEST_IMAGES     comma-separated build=ref image-under-test overrides

/**
 * The builds table. Fields per build:
 * - source:        the build context directory, relative to the repository root
 * - namedContexts: the `--build-context name=dir` pairs of the release build
 * - baseImage:     the SOURCE_IMAGE build argument of the release build
 */
export const BUILDS = Object.freeze({
  nginx: Object.freeze({
    source: 'src/nginx/1.29',
    namedContexts: Object.freeze({ common: 'src/_common' }),
    baseImage: 'library/nginx:1.29-trixie',
  }),
  'node-nginx': Object.freeze({
    source: 'src/node-nginx/24',
    namedContexts: Object.freeze({ common: 'src/_common' }),
    baseImage: 'library/node:24-trixie-slim',
  }),
  'python-nginx': Object.freeze({
    source: 'src/python-nginx/3.13',
    namedContexts: Object.freeze({ common: 'src/_common' }),
    baseImage: 'library/python:3.13-slim-trixie',
  }),
  'php-nginx': Object.freeze({
    source: 'src/php-nginx/8.6',
    namedContexts: Object.freeze({ common: 'src/_common', 'image-common': 'src/php-nginx/_common' }),
    baseImage: 'library/php:8.6-fpm-trixie',
  }),
});

/** Thrown by resolveTarget() when the run did not select the requested build. */
export class BuildNotSelected extends Error {
  constructor(message) {
    super(message);
    this.name = 'BuildNotSelected';
  }
}

/** Resolves a build name against the builds table; throws on an unknown name. */
export function resolveBuild(name) {
  if (typeof name !== 'string' || !BUILDS[name]) {
    throw new Error(`unknown build: ${JSON.stringify(name ?? null)} (known builds: ${Object.keys(BUILDS).join(', ')})`);
  }
  return BUILDS[name];
}

/** The suite label of this run: NL_TEST_LABEL, or "local". Internal. */
function suiteLabel() {
  const label = process.env.NL_TEST_LABEL || 'local';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(label)) {
    throw new Error(`invalid suite label: ${JSON.stringify(label)} (NL_TEST_LABEL must match [A-Za-z0-9][A-Za-z0-9_.-]*)`);
  }
  return label;
}

/** The builds selected for this run; every build when NL_TEST_BUILDS is unset. */
export function selectedBuilds() {
  const raw = process.env.NL_TEST_BUILDS;
  if (raw === undefined || raw.trim() === '') return Object.keys(BUILDS);
  const names = raw.split(',').map((name) => name.trim()).filter((name) => name !== '');
  if (names.length === 0) return Object.keys(BUILDS);
  for (const name of names) resolveBuild(name);
  return names;
}

/**
 * The image reference of the run for one build: the `--image <build>=<ref>`
 * override when the run set one, otherwise the suite tag `nl-test/<build>:<label>`.
 * Throws BuildNotSelected when the run selected other builds only; contracts
 * bridge that error into a skip with targetOrSkip().
 */
export function resolveTarget(build) {
  resolveBuild(build);
  if (!selectedBuilds().includes(build)) throw new BuildNotSelected(`build not selected: ${build}`);
  return imageOverrides()[build] ?? `nl-test/${build}:${suiteLabel()}`;
}

/**
 * The image reference of the run for one build, or null when the run selected
 * other builds only. The skip pattern of every build-targeting test is exactly:
 *
 *   const image = targetOrSkip(t, 'nginx');
 *   if (image === null) return;
 *
 * When resolveTarget() throws BuildNotSelected, the test is skipped with the
 * reason `build not selected: <build>` and null is returned, so the test body
 * stops before it touches a container. Every other error propagates.
 */
export function targetOrSkip(t, build) {
  try {
    return resolveTarget(build);
  } catch (error) {
    if (error instanceof BuildNotSelected) {
      t.skip(`build not selected: ${build}`);
      return null;
    }
    throw error;
  }
}

/** Parses NL_TEST_IMAGES ("build=ref" pairs) into a plain object. Internal. */
function imageOverrides() {
  const raw = process.env.NL_TEST_IMAGES;
  const overrides = {};
  if (!raw) return overrides;
  for (const part of raw.split(',')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    if (eq <= 0) throw new Error(`malformed NL_TEST_IMAGES entry: ${JSON.stringify(part)} (expected build=ref)`);
    overrides[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return overrides;
}

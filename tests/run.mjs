#!/usr/bin/env node
// The suite runner — the command surface of 01-01-contracts-and-stability.md.
//
// The runner starts from the repository root, needs Node.js 22 or newer and a
// working docker CLI, and installs nothing. It builds every selected image
// under test before it runs anything (a test against a stale image is a false
// pass; BuildKit's layer cache makes an unchanged rebuild cheap). It then
// runs the unit tier of every selected build — every bats file of tests/unit/
// inside its throwaway image (04-06-unit-tier.md), one docker run per file,
// before any contract runs — and afterwards starts one
// `node --test --test-reporter=tap` child process per selected contract file.
// It parses the TAP output of both, and owns the summary and the exit codes.
//
// Exit codes:
//   0  every selected unit test and contract passed; skips do not fail the run
//   1  at least one unit test or contract failed, including a contract file
//      that fails at import
//   2  setup error: an invalid option, a failed build, a missing image (with
//      --no-build), an unreadable header, a unit file that failed to start,
//      or a selection that matches no contract and no unit file
//
// The runner removes leftover containers, volumes and networks that carry the
// suite label before the run starts, and removes every registered container
// when the contract file ends — including after an assertion failure. --keep
// spares the containers of failed contracts and names them in the failure
// output. Resources of other suites (a different label, or the previous suite
// generation) are never touched.
//
// --report <path> additionally writes one JSON object to the path after the
// run: { label, builds, files: [{ file, kind, builds, tests, diagnostics,
// observedWarnings }] } — one entry per run unit file and contract file, the
// tests with name, status, message and skip reason, and, for contracts, the
// warning lines boot-log.mjs observed through NL_TEST_OBSERVED_WARNINGS. The
// path must lie outside the repository checkout; a path inside it is a setup
// error. The option does not change the exit code; --list ignores it.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILDS, resolveBuild } from './lib/builds.mjs';
import { buildImage, buildUnitImage } from './lib/image-build.mjs';
import { removeLeftovers } from './lib/containers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACTS_DIR = path.join(REPO_ROOT, 'tests', 'contracts');
const UNIT_DIR = path.join(REPO_ROOT, 'tests', 'unit');

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`tests/run.mjs crashed: ${error?.stack ?? error}\n`);
    process.exit(1);
  },
);

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    for (const build of options.builds) resolveBuild(build);
    for (const build of options.images.keys()) resolveBuild(build);
  } catch (error) {
    return setupError(error.message);
  }

  // The suite label of this run: NL_TEST_LABEL, or "local" — validated with
  // the same rule as builds.mjs, right after the arguments are parsed (a
  // broken environment is a setup error with exit code 2).
  const label = process.env.NL_TEST_LABEL || 'local';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(label)) {
    return setupError(`invalid suite label: ${JSON.stringify(label)} (NL_TEST_LABEL must match [A-Za-z0-9][A-Za-z0-9_.-]*)`);
  }

  const selection = selectionOf(options);
  for (const build of options.images.keys()) {
    if (!selection.includes(build)) {
      return setupError(`--image ${build}=<ref>: each given build must be selected (selected: ${selection.join(', ')})`);
    }
  }
  if (options.sourceImage !== null && selection.length !== 1) {
    return setupError('--source-image requires exactly one selected build (use --build <name> once)');
  }

  // Environment checks — also in --list mode: the runner needs Node.js 22+.
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
  if (!Number.isInteger(nodeMajor) || nodeMajor < 22) {
    return setupError(`Node.js 22 or newer is required, running ${process.versions.node}`);
  }

  if (options.list) {
    try {
      return listMode(options, selection);
    } catch (error) {
      if (error?.setupError) return setupError(error.message);
      throw error;
    }
  }

  // The report path is a run option: --list ignores the option entirely (it
  // neither validates nor writes a report), so this validation sits behind
  // the list branch.
  if (options.report !== null) {
    try {
      options.report = assertReportPathOutsideCheckout(options.report);
    } catch (error) {
      return setupError(error.message);
    }
  }

  // A missing docker CLI or an unreachable daemon is a broken environment, not
  // a crash: setup error with exit code 2.
  let dockerCheck;
  try {
    dockerCheck = await runCapture('docker', ['version', '--format', '{{.Server.Version}}']);
  } catch (error) {
    return setupError(`the docker CLI is not available: ${error?.message ?? error}`);
  }
  if (dockerCheck.exitCode !== 0) {
    return setupError(`the docker CLI or daemon is not available:\n${(dockerCheck.stderr || dockerCheck.stdout).trim()}`);
  }

  // The report path must be writable before anything runs: a run whose report
  // cannot be written is a setup error, not a surprise after the results.
  // --list ignores the option and returns above.
  if (options.report !== null) {
    try {
      assertReportWritable(options.report);
    } catch (error) {
      return setupError(`--report ${options.report}: ${error.message}`);
    }
  }

  let files;
  let headers;
  try {
    ({ files, headers } = discover());
  } catch (error) {
    if (error?.setupError) return setupError(error.message);
    throw error;
  }
  const selected = selectFiles(files, headers, options, selection);
  let unit;
  let unitEntries;
  try {
    unit = discoverUnitFiles();
    unitEntries = planUnitRuns(unit, selection, options);
  } catch (error) {
    if (error?.setupError) return setupError(error.message);
    throw error;
  }
  if (selected.length === 0 && unitEntries.length === 0) {
    return setupError('the selection matches no contract file and no unit file');
  }

  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), `nl-test-run-${label}-`));
  const registryByFile = new Map(selected.map((file, index) => [file, path.join(runDir, `registry-${index}.jsonl`)]));
  // Per contract file, the file boot-log.mjs appends its observed warning
  // lines to at process exit (NL_TEST_OBSERVED_WARNINGS); the lines land in
  // the --report entries as observedWarnings.
  const observedByFile = new Map(selected.map((file, index) => [file, path.join(runDir, `observed-${index}.jsonl`)]));
  const timings = { buildMs: 0, testMs: 0 };
  try {
    // Leftover sweep: a crashed earlier run leaves nothing behind. Only
    // resources carrying this run's exact label are removed.
    reportSweep(await removeLeftovers(label));

    // The runner builds every selected image under test before it runs
    // anything. --image <build>=<ref> does not build that build; --no-build
    // skips the build step entirely and uses the existing nl-test/ tags.
    const imageRefs = new Map();
    const buildStart = Date.now();
    for (const build of selection) {
      const override = options.images.get(build) ?? null;
      if (override !== null) {
        imageRefs.set(build, override);
        console.log(`[image] ${build}: using ${override} (--image; not built)`);
        continue;
      }
      if (options.noBuild) {
        imageRefs.set(build, `nl-test/${build}:${label}`);
        continue;
      }
      if (options.sourceImage === null) delete process.env.NL_TEST_SOURCE_IMAGE;
      else process.env.NL_TEST_SOURCE_IMAGE = options.sourceImage;
      console.log(`[build] ${build}: building nl-test/${build}:${label} from ${BUILDS[build].source} (SOURCE_IMAGE=${process.env.NL_TEST_SOURCE_IMAGE ?? BUILDS[build].baseImage})`);
      try {
        await buildImage(build, { label });
      } catch (error) {
        return setupError(error.message);
      }
      imageRefs.set(build, `nl-test/${build}:${label}`);
    }
    for (const build of selection) {
      const ref = imageRefs.get(build);
      const inspect = await runCapture('docker', ['image', 'inspect', ref]);
      if (inspect.exitCode !== 0) {
        return setupError(`image missing: ${ref}${options.noBuild ? ' (--no-build uses the existing nl-test/<build>:<label> tags)' : ''}`);
      }
    }

    // The unit tier: per build, the throwaway image is built (or, with
    // --no-build, the existing nl-test-unit/ tag is reused) and every
    // applicable bats file runs inside it — before any contract of the run
    // (04-06-unit-tier.md "Running").
    const unitImageRefs = new Map();
    for (const build of selection) {
      if (!unitEntries.some((entry) => entry.build === build)) continue;
      const unitTag = `nl-test-unit/${build}:${label}`;
      if (options.noBuild) {
        const inspect = await runCapture('docker', ['image', 'inspect', unitTag]);
        if (inspect.exitCode !== 0) {
          return setupError(`unit image missing: ${unitTag} (--no-build uses the existing nl-test-unit/<build>:<label> tags)`);
        }
        console.log(`[image] ${build}: using ${unitTag} (--no-build; not built)`);
      } else {
        console.log(`[build] ${build}: building ${unitTag} from ${imageRefs.get(build)} (bats-core 1.14.0, pinned)`);
        try {
          await buildUnitImage(build, { label, base: imageRefs.get(build) });
        } catch (error) {
          return setupError(error.message);
        }
      }
      unitImageRefs.set(build, unitTag);
    }
    timings.buildMs = Date.now() - buildStart;

    // The image reference the directory cleanup uses when a registered
    // directory holds root-owned files (removeDir): the image under test of
    // the first selected build, or its unit image. Both exist by the time a
    // contract file's cleanup runs — the builds and the unit images precede
    // the contracts.
    const cleanupImage = imageRefs.get(selection[0]) ?? unitImageRefs.get(selection[0]) ?? null;

    // Child-process environment: the selection and the image overrides of this
    // run, so resolveTarget() inside the contract files resolves the same way
    // the runner did.
    const childEnv = {
      ...process.env,
      NL_TEST_LABEL: label,
      NL_TEST_BUILDS: selection.join(','),
      NL_TEST_IMAGES: [...options.images].map(([build, ref]) => `${build}=${ref}`).join(','),
    };
    if (options.sourceImage === null) delete childEnv.NL_TEST_SOURCE_IMAGE;

    const results = [];
    const testStart = Date.now();

    // One docker run per bats file; the unit tests run before the contracts.
    if (unitEntries.length > 0) {
      console.log(`[unit] ${unitEntries.length} unit file run(s) on builds ${selection.join(', ')} (label ${label})`);
      for (const entry of unitEntries) {
        const result = await runUnitFile(entry, { tag: unitImageRefs.get(entry.build), label });
        reportUnitResult(result);
        results.push(result);
      }
    }

    console.log(`[run] ${selected.length} contract file(s) on builds ${selection.join(', ')} (label ${label})`);
    let nextIndex = 0;
    const fileIdByFile = new Map(selected.map((file, index) => [file, index]));
    try {
      await pool(options.parallel, () => {
        if (nextIndex >= selected.length) return undefined;
        const file = selected[nextIndex++];
        return (async () => {
          // NL_TEST_FILE_ID namespaces the container names per contract file,
          // so two files that use the same slug cannot collide under
          // --parallel greater than 1 (containers.mjs builds
          // nl-test-<label>-f<file id>-<slug>-<n> from it).
          const result = await runContractFile(file, {
            ...childEnv,
            NL_TEST_REGISTRY: registryByFile.get(file),
            NL_TEST_FILE_ID: String(fileIdByFile.get(file)),
            NL_TEST_OBSERVED_WARNINGS: observedByFile.get(file),
          });
          await cleanupAfterFile(result, { keep: options.keep && result.failed, label, image: cleanupImage });
          results.push(result);
          reportResult(result);
        })();
      });
    } catch (error) {
      // An error thrown from the run pool (a missing node binary, a docker CLI
      // that vanished mid-run) is a broken environment, not a crash: setup
      // error with exit code 2.
      return setupError(`the run could not start: ${error?.message ?? error}`);
    }
    timings.testMs = Date.now() - testStart;

    // --keep spares the containers of failed contracts; they stay named in the
    // failure output. Everything else the suite created is removed, so after
    // every run without kept containers no suite-labelled resource remains.
    const keptContainers = results.flatMap((result) => (options.keep && result.failed && result.keptContainers ? result.keptContainers : []));
    await sweepAtEnd(label, keptContainers);

    const code = exitCodeOf(results, options, timings);
    // The report is written after the summary, and never changes the exit code
    // the results produced. A report that cannot be written is a setup error:
    // the run must not pretend the requested report exists.
    if (options.report !== null) {
      try {
        writeReport(options.report, { label, builds: selection, results });
      } catch (error) {
        process.stderr.write(`the report could not be written to ${options.report}: ${error?.message ?? error}\nexit code 2 (setup error)\n`);
        return 2;
      }
    }
    return code;
  } catch (error) {
    if (error?.setupError) return setupError(error.message);
    throw error;
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// command surface
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const options = { builds: [], images: new Map(), noBuild: false, only: [], sourceImage: null, keep: false, list: false, parallel: 1, report: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`option ${arg} expects a value`);
      i += 1;
      return next;
    };
    switch (arg) {
      case '--build': {
        // Repeatable, but a repeated value must not select a build twice —
        // every unscoped unit file would run once per duplicate.
        const build = value();
        if (!options.builds.includes(build)) options.builds.push(build);
        break;
      }
      case '--no-build': options.noBuild = true; break;
      case '--image': {
        const spec = value();
        const eq = spec.indexOf('=');
        if (eq <= 0 || eq === spec.length - 1) throw new Error(`--image expects <build>=<ref>, got ${JSON.stringify(spec)}`);
        const build = spec.slice(0, eq);
        if (options.images.has(build)) throw new Error(`--image given twice for build ${build}`);
        options.images.set(build, spec.slice(eq + 1));
        break;
      }
      // Repeatable: the patterns of all --only flags form a union — a file
      // is selected when any pattern matches it.
      case '--only': options.only.push(value()); break;
      case '--source-image': options.sourceImage = value(); break;
      case '--keep': options.keep = true; break;
      case '--list': options.list = true; break;
      case '--report': options.report = value(); break;
      case '--parallel': {
        const parsed = Number(value());
        if (!Number.isInteger(parsed) || parsed < 1) throw new Error('--parallel expects a positive integer');
        options.parallel = parsed;
        break;
      }
      default: throw new Error(`unknown option: ${arg}`);
    }
  }
  return options;
}

function selectionOf(options) {
  return options.builds.length > 0 ? options.builds : Object.keys(BUILDS);
}

function setupError(message) {
  process.stderr.write(`${message}\nexit code 2 (setup error)\n`);
  return 2;
}

function failSetup(message) {
  throw Object.assign(new Error(message), { setupError: true });
}

// ---------------------------------------------------------------------------
// --list
// ---------------------------------------------------------------------------

function listMode(options, selection) {
  const { files, headers } = discover();
  const selected = selectFiles(files, headers, options, selection);
  const unit = discoverUnitFiles();
  const unitSelected = unit.files.filter((file) => {
    const header = unit.headers.get(file);
    const buildMatch = selection.some((build) => header.builds.length === 0 || header.builds.includes(build));
    return buildMatch && unitOnlyMatch(file, options);
  });
  if (selected.length === 0 && unitSelected.length === 0) failSetup('the selection matches no contract file and no unit file');
  for (const file of selected) {
    const header = headers.get(file);
    console.log(displayPath(file));
    console.log(`  Builds: ${header.builds.join(', ')}`);
    if (header.specs.length > 0) console.log(`  Spec:   ${header.specs.join(' | ')}`);
    if (header.guides.length > 0) console.log(`  Guide:  ${header.guides.join(' | ')}`);
    for (const testName of header.tests) console.log(`    - ${testName}`);
  }
  if (unitSelected.length > 0) {
    // One bats run per build the file applies to; the in-file "# Builds:"
    // skip guard repeats the rule for direct bats runs (04-06-unit-tier.md).
    console.log(`unit files (bats, one run per build inside the throwaway image):`);
    for (const file of unitSelected) {
      const header = unit.headers.get(file);
      console.log(displayPath(file));
      console.log(`  Builds: ${header.builds.length > 0 ? header.builds.join(', ') : '(every build)'}`);
    }
  }
  return 0;
}

// ---------------------------------------------------------------------------
// contract discovery and headers
// ---------------------------------------------------------------------------

function discover() {
  const files = [];
  walk(CONTRACTS_DIR, files);
  files.sort();
  const headers = new Map();
  for (const file of files) {
    let header;
    try {
      header = parseContractHeader(file);
    } catch (error) {
      failSetup(`unreadable contract header in ${displayPath(file)}:\n${error.message}`);
    }
    headers.set(file, header);
  }
  return { files, headers };
}

function walk(dir, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && entry.name.endsWith('.test.mjs')) out.push(full);
  }
}

/**
 * Parses the structured comment header as text — never imports the file:
 *   // Builds: <build>[, <build>...]      (first line of the file)
 *   // Spec: <file> › "<heading>"          or: // Guide: <guide file>
 *   // Tests: <exact test name>            (one line per test, unique)
 */
function parseContractHeader(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const header = { builds: [], specs: [], guides: [], tests: [] };

  const buildsMatch = /^\/\/ Builds: (.+?)\s*$/.exec(lines[0] ?? '');
  if (!buildsMatch) throw new Error('the first line must be "// Builds: <build>[, <build>...]"');
  header.builds = buildsMatch[1].split(',').map((name) => name.trim()).filter((name) => name !== '');
  if (header.builds.length === 0) throw new Error('the // Builds: line names no build');
  // Every named build must exist: a header naming an unknown build would make
  // the contract silently never run (the selection could never match it). The
  // thrown error makes the header unreadable — a setup error with exit code 2
  // that names the file, the unknown build and the known builds.
  for (const name of header.builds) resolveBuild(name);

  let index = 1;
  while (index < lines.length) {
    const line = lines[index].trim();
    if (line === '') { index += 1; continue; }
    if (!line.startsWith('//')) break;
    if (line.startsWith('// Spec: ')) header.specs.push(line.slice('// Spec: '.length).trim());
    else if (line.startsWith('// Guide: ')) header.guides.push(line.slice('// Guide: '.length).trim());
    else if (line.startsWith('// Tests: ')) {
      const testName = line.slice('// Tests: '.length).trim();
      if (testName === '') throw new Error('a // Tests: line names no test');
      if (header.tests.includes(testName)) {
        throw new Error(`duplicate // Tests: line: ${JSON.stringify(testName)} (test names are unique inside a file)`);
      }
      header.tests.push(testName);
    }
    index += 1;
  }

  if (header.specs.length === 0 && header.guides.length === 0) {
    throw new Error('the header must name the documentation it proves: a "// Spec: <file> > \\"<heading>\\"" or "// Guide: <file>" line');
  }
  if (header.tests.length === 0) throw new Error('the header declares no "// Tests: <exact test name>" line');
  return header;
}

function selectFiles(files, headers, options, selection) {
  return files.filter((file) => {
    const header = headers.get(file);
    const buildMatch = header.builds.some((build) => selection.includes(build));
    // --only is a plain substring match over the file name, the file's
    // repository-relative path (so "migrations" selects the migration
    // contracts and "features/common" the common feature contracts), and the
    // declared test names. Repeated --only flags form a union: one matching
    // pattern selects the file.
    const onlyMatch = options.only.length === 0 || onlyMatches(file, options.only, header.tests);
    return buildMatch && onlyMatch;
  });
}

function displayPath(file) {
  return path.relative(REPO_ROOT, file);
}

/**
 * The --only rule shared by the contract and the unit selection: a plain
 * substring match over the file's repository-relative path, its file name and
 * (when the file declares test names) each declared test name. Several
 * --only patterns form a union — any matching pattern selects the file.
 */
function onlyMatches(file, patterns, testNames = []) {
  return patterns.some((pattern) =>
    path.basename(file).includes(pattern)
    || displayPath(file).includes(pattern)
    || testNames.some((testName) => testName.includes(pattern)));
}

// ---------------------------------------------------------------------------
// unit tier (tests/unit/*.bats, 04-06-unit-tier.md)
// ---------------------------------------------------------------------------

/**
 * Discovers the bats files and their "# Builds:" headers. A file without the
 * line applies to every build; with the line it applies to the listed builds
 * only — the runner selects by it, and the file's setup() repeats the rule
 * for direct bats runs (NL_TEST_UNIT_BUILD). A header naming an unknown build
 * is a setup error: it would make the file silently never run.
 */
function discoverUnitFiles() {
  if (!fs.existsSync(UNIT_DIR)) return { files: [], headers: new Map() };
  const files = fs.readdirSync(UNIT_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.bats'))
    .map((entry) => path.join(UNIT_DIR, entry.name))
    .sort();
  const headers = new Map();
  for (const file of files) {
    let header;
    try {
      header = parseUnitHeader(file);
    } catch (error) {
      failSetup(`unreadable unit file header in ${displayPath(file)}:\n${error.message}`);
    }
    headers.set(file, header);
  }
  return { files, headers };
}

/**
 * Parses the leading comment block of a bats file for one
 * `# Builds: <build>[, <build>...]` line; the first such line decides.
 */
function parseUnitHeader(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const header = { builds: [] };
  for (const line of lines) {
    if (line.trim() === '') continue;
    if (!line.startsWith('#')) break;
    const match = /^#\s*Builds:\s*(.+?)\s*$/.exec(line);
    if (match !== null) {
      header.builds = match[1].split(',').map((name) => name.trim()).filter((name) => name !== '');
      break;
    }
  }
  if (header.builds.length === 0) return header;
  for (const name of header.builds) resolveBuild(name);
  return header;
}

/**
 * The --only rule for a unit file: the same union rule onlyMatches applies to
 * the contract files (bats files declare no test names, so there is no third
 * matcher).
 */
function unitOnlyMatch(file, options) {
  return options.only.length === 0 || onlyMatches(file, options.only);
}

/** The (file, build) pairs the run will execute, in build order. */
function planUnitRuns(unit, selection, options) {
  const entries = [];
  for (const build of selection) {
    for (const file of unit.files) {
      const header = unit.headers.get(file);
      const buildMatch = header.builds.length === 0 || header.builds.includes(build);
      if (buildMatch && unitOnlyMatch(file, options)) entries.push({ file, build });
    }
  }
  return entries;
}

/**
 * Runs one bats file inside the build's throwaway image: one `docker run`,
 * `--network none` (a unit test never talks to Docker, never boots, never
 * waits), the product entrypoint replaced by bats, NL_TEST_UNIT_BUILD
 * carrying the running build. Exit codes follow bats: 0 every test passed,
 * 1 at least one failed; anything else — or no TAP results at all — means
 * the file failed to start, which is a setup error (exit code 2).
 */
async function runUnitFile(entry, { tag, label }) {
  const fileName = path.basename(entry.file);
  const proc = await runCapture('docker', [
    'run', '--rm',
    '--label', `nl-test.suite=${label}`,
    '--network', 'none',
    '--env', `NL_TEST_UNIT_BUILD=${entry.build}`,
    '--entrypoint', '/usr/local/bin/bats',
    tag,
    `/nl-test/unit/${fileName}`,
  ]);
  const parsed = parseTap(proc.stdout, displayPath(entry.file));
  if (proc.exitCode > 1 || parsed.tests.length === 0) {
    const output = proc.stdout.trim() === '' ? '' : `\noutput:\n${proc.stdout.trim().slice(0, 2000)}`;
    failSetup(
      `the unit file ${displayPath(entry.file)} failed to start on ${entry.build} `
      + `(exit code ${proc.exitCode})`
      + `${proc.stderr.trim() === '' ? '' : `:\n${proc.stderr.trim()}`}${output}`,
    );
  }
  return {
    file: entry.file,
    build: entry.build,
    tag,
    tests: parsed.tests,
    parsedFailures: parsed.tests.filter((test) => test.status === 'fail'),
    exitCode: proc.exitCode,
    failed: parsed.tests.some((test) => test.status === 'fail') || proc.exitCode !== 0,
  };
}

function reportUnitResult(result) {
  const passed = result.tests.filter((test) => test.status === 'pass').length;
  const failed = result.tests.filter((test) => test.status === 'fail').length;
  const skipped = result.tests.filter((test) => test.status === 'skip').length;
  const failedMark = result.failed ? ' — FAILED' : '';
  console.log(`[unit] ${displayPath(result.file)} — ${result.build} — ${passed} passed, ${failed} failed, ${skipped} skipped${failedMark}`);
}

// ---------------------------------------------------------------------------
// run phase
// ---------------------------------------------------------------------------

/** Runs up to `limit` jobs at the same time; `next()` hands out the jobs. */
async function pool(limit, next) {
  const runners = Array.from({ length: limit }, async () => {
    for (;;) {
      const job = next();
      if (job === undefined) return;
      await job;
    }
  });
  await Promise.all(runners);
}

async function runContractFile(file, env) {
  const header = parseContractHeader(file);
  const filePath = displayPath(file);
  const result = {
    file,
    header,
    tests: [],
    importCrash: false,
    crashMessage: null,
    headerMismatch: null,
    noTapMessage: null,
    failed: false,
    keptContainers: [],
    keptVolumes: [],
    keptNetworks: [],
    diagnostics: [],
    registryFile: env.NL_TEST_REGISTRY,
  };

  const child = spawn('node', ['--test', '--test-reporter=tap', filePath], {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdoutChunks = [];
  const stderrChunks = [];
  child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
  child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  const tap = Buffer.concat(stdoutChunks).toString('utf8');
  const stderrText = Buffer.concat(stderrChunks).toString('utf8');

  const parsed = parseTap(tap, filePath);
  result.tests = parsed.tests;
  result.diagnostics = parsed.diagnostics;
  const fileLevelFailure = result.tests.find((entry) => entry.fileLevel && entry.status === 'fail');
  if (fileLevelFailure !== undefined && result.tests.length === 1) {
    // The contract file failed at import; node reports the real error as #
    // comment lines attached to the single file-level result.
    result.importCrash = true;
    result.crashMessage = fileLevelFailure.message;
  }
  result.headerMismatch = compareDeclaredNames(result, header);
  const parsedFailures = result.tests.filter((entry) => entry.status === 'fail' && !entry.fileLevel);
  if (result.tests.length === 0 && exitCode !== 0) {
    result.noTapMessage = `the contract file produced no TAP results (exit code ${exitCode})${stderrText.trim() === '' ? '' : `:\n${stderrText.trim()}`}`;
  }
  result.failed = result.importCrash || result.headerMismatch !== null || parsedFailures.length > 0 || result.noTapMessage !== null;
  result.parsedFailures = parsedFailures;
  result.exitCode = exitCode;
  result.stderrText = stderrText;
  result.observedWarnings = readObservedWarnings(env.NL_TEST_OBSERVED_WARNINGS);
  return result;
}

function compareDeclaredNames(result, header) {
  if (result.importCrash) return null; // the file never loaded; its tests cannot run
  const ran = new Set(result.tests.map((entry) => entry.name));
  const declared = new Set(header.tests);
  const missing = header.tests.filter((name) => !ran.has(name));
  const extra = result.tests.map((entry) => entry.name).filter((name) => !declared.has(name));
  if (missing.length === 0 && extra.length === 0) return null;
  const parts = [];
  if (missing.length > 0) parts.push(`declared but did not run: ${missing.map((name) => JSON.stringify(name)).join(', ')}`);
  if (extra.length > 0) parts.push(`ran but not declared: ${extra.map((name) => JSON.stringify(name)).join(', ')}`);
  return `the declared // Tests: names do not match the tests that ran — ${parts.join('; ')}`;
}

/**
 * Parses the TAP output of one child — a `node --test --test-reporter=tap`
 * contract child or a bats unit run. Only top-level results (column 0) are
 * collected; subtests belong to their parent test. TAP allows the optional
 * "-" between the number and the description (node prints it, bats does not).
 * Both the uppercase `# SKIP` directive (node) and the lowercase `# skip`
 * directive (bats) mark a skipped test. Top-level comment lines (test
 * diagnostics, filtered from TAP housekeeping) are returned separately, so
 * the summary can surface them.
 */
function parseTap(tap, filePath) {
  const lines = tap.split('\n');
  const tests = [];
  const diagnostics = [];
  const comments = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const comment = /^#\s?(.*)$/.exec(line);
    if (comment !== null) {
      if (comment[1] !== '' && !comment[1].startsWith('Subtest:') && !/^(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b/.test(comment[1])) {
        diagnostics.push(comment[1]);
        comments.push(comment[1]);
      }
      continue;
    }
    const result = /^(not ok|ok)\s+\d+\s+(?:-\s+)?(.*)$/.exec(line);
    if (result === null) continue;
    let status = result[1] === 'ok' ? 'pass' : 'fail';
    let name = result[2];
    let skipReason = null;
    const skip = /\s+#\s*SKIP(?:\s*[-:]?\s*(.*))?$/i.exec(name);
    if (skip !== null) {
      status = 'skip';
      skipReason = (skip[1] ?? '').trim() || null;
      name = name.slice(0, skip.index);
    }
    const todo = /\s+#\s*TODO\b/i.exec(name);
    if (todo !== null) name = name.slice(0, todo.index);
    name = name.trim();

    const entry = { name, status, skipReason, message: null, fileLevel: name === filePath };
    if (status === 'fail') entry.message = tapFailureMessage(lines, i);
    if (entry.fileLevel && status === 'fail' && entry.message === 'test failed' && comments.length > 0) {
      entry.message = comments.join('\n');
    }
    tests.push(entry);
    comments.length = 0;
  }
  return { tests, diagnostics };
}

/**
 * Extracts the failure detail that follows a failed result. node --test
 * reports it as a YAML block with an `error:` field; bats reports it as TAP
 * comment lines after the `not ok` line — the block IS the failure message,
 * so those comment lines are returned verbatim.
 */
function tapFailureMessage(lines, failIndex) {
  let i = failIndex + 1;
  if ((lines[i] ?? '').trim() !== '---') {
    const detail = [];
    while (i < lines.length) {
      const line = lines[i];
      if (!line.startsWith('#')) break;
      detail.push(line.replace(/^#\s?/, ''));
      i += 1;
    }
    return detail.length > 0 ? detail.join('\n') : null;
  }
  i += 1;
  while (i < lines.length) {
    const field = /^ {2}error: (?:'(.*)'|"(.*)"|\|-)$/.exec(lines[i]);
    if (field !== null) {
      if (field[1] !== undefined || field[2] !== undefined) return (field[1] ?? field[2] ?? '').trim();
      // Block scalar: every following line indented deeper than the field.
      const block = [];
      i += 1;
      while (i < lines.length) {
        const blockLine = lines[i];
        if (blockLine.trim() === '') { block.push(''); i += 1; continue; }
        if (/^ {4}/.test(blockLine)) { block.push(blockLine.slice(4)); i += 1; continue; }
        break;
      }
      const text = block.join('\n').replace(/\n+$/, '');
      return text === '' ? null : text;
    }
    if ((lines[i] ?? '').trim() === '...') break;
    i += 1;
  }
  return null;
}

function reportResult(result) {
  const passed = result.tests.filter((entry) => entry.status === 'pass').length;
  const failed = result.tests.filter((entry) => entry.status === 'fail').length;
  const skipped = result.tests.filter((entry) => entry.status === 'skip').length;
  const crashed = result.importCrash ? ' — FAILED AT IMPORT' : '';
  const mismatch = result.headerMismatch !== null ? ' — HEADER MISMATCH' : '';
  console.log(`[contract] ${displayPath(result.file)} — ${passed} passed, ${failed} failed, ${skipped} skipped${crashed}${mismatch}`);
  // Diagnostic lines of a contract that did not fail — the coverage ledger's
  // report-only mapping report, for example. Failures surface through the
  // failure block instead.
  if (!result.failed) {
    for (const line of result.diagnostics) console.log(`  ${line}`);
  }
}

// ---------------------------------------------------------------------------
// cleanup
// ---------------------------------------------------------------------------

/**
 * Removes the resources the contract file registered: containers (spared by
 * --keep on a failed contract), suite-created volumes (same sparing rule),
 * networks (same sparing rule — a network is removed after its containers,
 * which the reverse iteration below guarantees) and the temporary directories
 * of consumer setups (always — the containers hold copies, the temporary files
 * are not needed for inspection). A directory whose removal fails with EACCES
 * or EPERM (a container wrote root-owned files into a bind-mounted setup) is
 * emptied through a throwaway container before fs.rmSync runs again; a
 * directory that survives both attempts is reported and left behind — a
 * leftover directory must not mask the results of the run with a crash.
 */
async function cleanupAfterFile(result, { keep, label, image }) {
  const entries = readRegistry(result.registryFile);
  // The registry is in creation order — a network is created before the
  // containers that join it, a volume before the containers that mount it —
  // so the reverse order removes containers before the resources they hold.
  for (const entry of entries.slice().reverse()) {
    if (entry.kind === 'container' || entry.kind === 'volume' || entry.kind === 'network') {
      if (keep) {
        // --keep spares them, but they are named separately in the failure
        // output: kept containers, kept volumes, kept networks.
        if (entry.kind === 'container') result.keptContainers.push(entry.name);
        else if (entry.kind === 'volume') result.keptVolumes.push(entry.name);
        else result.keptNetworks.push(entry.name);
        continue;
      }
      const args = entry.kind === 'container'
        ? ['rm', '-f', entry.name]
        : entry.kind === 'volume'
          ? ['volume', 'rm', entry.name]
          : ['network', 'rm', entry.name];
      const removal = await runCapture('docker', args);
      if (removal.exitCode !== 0 && !/no such/i.test(removal.stderr)) {
        process.stderr.write(`cleanup failed for ${entry.kind} ${entry.name}:\n${removal.stderr.trim()}\n`);
      }
    } else if (entry.kind === 'dir' && typeof entry.path === 'string') {
      await removeDir(entry.path, { label, image });
    }
  }
}

/**
 * Removes one registered directory. A container can write root-owned files
 * into a bind-mounted suite directory: removing its content then fails with
 * EACCES or EPERM on the host. When that happens, the content is removed
 * through a throwaway container (root, no network, the suite label — it fixes
 * the modes and deletes the content) and fs.rmSync removes the now empty
 * directory. A directory that survives both attempts is reported and left
 * behind: the run must not exit 2 because of a leftover directory — its
 * results would be masked.
 */
async function removeDir(dirPath, { label, image }) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
    return;
  } catch (error) {
    if (error?.code !== 'EACCES' && error?.code !== 'EPERM') throw error;
  }
  if (image === null) {
    reportLeftoverDir(dirPath, 'no image reference of the run is available for the container-based removal');
    return;
  }
  const cleanup = await runCapture('docker', [
    'run', '--rm', '--network', 'none',
    '--label', `nl-test.suite=${label}`,
    '-v', `${dirPath}:/nl-cleanup`,
    '--entrypoint', '/bin/sh',
    image,
    '-c', 'chmod -R u+rwX,go+rX /nl-cleanup 2>/dev/null; rm -rf /nl-cleanup/* /nl-cleanup/.[!.]* 2>/dev/null; true',
  ]);
  if (cleanup.exitCode !== 0) {
    reportLeftoverDir(dirPath, `the container-based removal failed (exit code ${cleanup.exitCode}):\n${(cleanup.stderr || cleanup.stdout).trim()}`);
    return;
  }
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (error) {
    reportLeftoverDir(dirPath, `the directory could still not be removed: ${error?.message ?? error}`);
  }
}

function reportLeftoverDir(dirPath, detail) {
  process.stderr.write(`cleanup left the directory ${dirPath} behind (${detail}); the run continues without it.\n`);
}

function readRegistry(registryFile) {
  if (!registryFile || !fs.existsSync(registryFile)) return [];
  const entries = [];
  for (const line of fs.readFileSync(registryFile, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      process.stderr.write(`ignoring malformed registry line: ${line.slice(0, 200)}\n`);
    }
  }
  return entries;
}

function reportSweep(removed) {
  const total = removed.containers + removed.volumes + removed.networks;
  if (total > 0) {
    console.log(`[sweep] removed ${removed.containers} container(s), ${removed.volumes} volume(s), ${removed.networks} network(s) carrying the suite label`);
  }
}

async function sweepAtEnd(label, keptContainers) {
  const kept = new Set(keptContainers);
  const listing = await runCapture('docker', ['ps', '-aq', '--filter', `label=nl-test.suite=${label}`]);
  for (const id of listing.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '')) {
    if (kept.size > 0) {
      const inspect = await runCapture('docker', ['inspect', '-f', '{{.Name}}', id]);
      const name = inspect.stdout.trim().replace(/^\//, '');
      if (kept.has(name)) continue;
    }
    await runCapture('docker', ['rm', '-f', id]);
  }
}

// ---------------------------------------------------------------------------
// summary and exit codes
// ---------------------------------------------------------------------------

function exitCodeOf(results, options, timings) {
  const failures = [];
  const skips = [];
  // The unit tier's results share the list with the contracts; the kind field
  // separates them in the output below.
  for (const result of results.filter((entry) => entry.build !== undefined)) {
    for (const entry of result.parsedFailures) {
      failures.push({ kind: 'unit', result, testName: entry.name, message: entry.message ?? '(no assertion message)' });
    }
    for (const entry of result.tests) {
      if (entry.status === 'skip') skips.push({ kind: 'unit', result, entry });
    }
  }
  for (const result of results.filter((entry) => entry.build === undefined)) {
    if (result.importCrash) {
      failures.push({ kind: 'contract', result, testName: null, message: `the contract file failed at import:\n${result.crashMessage}` });
    }
    if (result.headerMismatch !== null) {
      failures.push({ kind: 'contract', result, testName: null, message: result.headerMismatch });
    }
    if (result.noTapMessage !== null) {
      failures.push({ kind: 'contract', result, testName: null, message: result.noTapMessage });
    }
    for (const entry of result.parsedFailures) {
      failures.push({ kind: 'contract', result, testName: entry.name, message: entry.message ?? '(no assertion message)' });
    }
    for (const entry of result.tests) {
      if (entry.status === 'skip') skips.push({ kind: 'contract', result, entry });
    }
  }

  const buildSeconds = (timings.buildMs / 1000).toFixed(1);
  const testSeconds = (timings.testMs / 1000).toFixed(1);

  if (failures.length > 0) {
    console.log(`\n─── Failures (${failures.length}) ───────────────────────────────`);
    const diagnosticsShown = new Set();
    for (const { kind, result, testName, message } of failures) {
      const build = kind === 'unit' ? result.build : rerunBuild(result, options);
      const only = kind === 'unit' ? path.basename(result.file) : (testName ?? result.header.tests[0]);
      console.log('');
      if (kind === 'unit') console.log(`unit file: ${displayPath(result.file)} (${result.build})`);
      else console.log(`contract: ${displayPath(result.file)}`);
      if (testName !== null) console.log(`test:     ${testName}`);
      console.log(message);
      // Diagnostics of a failed contract file surface here, once per file.
      // For an import crash they are already part of the message above.
      if (kind === 'contract' && !result.importCrash && !diagnosticsShown.has(result.file) && result.diagnostics.length > 0) {
        diagnosticsShown.add(result.file);
        console.log('diagnostics:');
        for (const line of result.diagnostics) console.log(`  ${line}`);
      }
      console.log('');
      console.log('re-run:');
      if (kind === 'unit') console.log(`    node tests/run.mjs --build ${build} --only ${shellQuote(only)}`);
      else console.log(`    node tests/run.mjs --build ${build} --only ${shellQuote(only)} --keep`);
      // --keep spares the containers and suite-created volumes of a failed
      // contract and names them here (the header comment of this file). Unit
      // files hold no resources, so only contracts can keep anything.
      if (kind === 'contract' && result.keptContainers.length > 0) {
        console.log(`kept containers: ${result.keptContainers.join(', ')}`);
      }
      if (kind === 'contract' && result.keptVolumes.length > 0) {
        console.log(`kept volumes: ${result.keptVolumes.join(', ')}`);
      }
      if (kind === 'contract' && result.keptNetworks.length > 0) {
        console.log(`kept networks: ${result.keptNetworks.join(', ')}`);
      }
    }
  }

  if (skips.length > 0) {
    console.log(`\n─── Skips (${skips.length}) ─────────────────────────────────────`);
    for (const { kind, result, entry } of skips) {
      if (kind === 'unit') {
        console.log(`unit file: ${displayPath(result.file)} (${result.build}) — test: ${entry.name} — reason: ${entry.skipReason ?? '(no reason given)'}`);
      } else {
        console.log(`contract: ${displayPath(result.file)} — test: ${entry.name} — reason: ${entry.skipReason ?? '(no reason given)'}`);
      }
    }
  }

  const unitResults = results.filter((entry) => entry.build !== undefined);
  const contractResults = results.filter((entry) => entry.build === undefined);
  const unitPassed = countStatus(unitResults, 'pass');
  const unitFailed = countStatus(unitResults, 'fail');
  const unitSkipped = countStatus(unitResults, 'skip');
  const contractPassed = countStatus(contractResults, 'pass');
  const contractSkipped = countStatus(contractResults, 'skip');
  const status = failures.length > 0 ? 'FAILED' : 'PASSED';
  console.log(`\nsummary: ${unitResults.length} unit file run(s) (${unitPassed} unit test(s) passed, ${unitFailed} failed, ${unitSkipped} skipped), ${contractResults.length} contract file(s) (${contractPassed} test(s) passed, ${contractSkipped} skip(s)) — ${unitFailed} unit failure(s), ${failures.length - unitFailed} contract failure(s) — ${status} — build: ${buildSeconds}s, tests: ${testSeconds}s`);
  if (failures.length > 0) {
    console.log('exit code 1 (at least one unit test or contract failed)');
    return 1;
  }
  return 0;
}

function countStatus(results, status) {
  return results.reduce((sum, result) => sum + result.tests.filter((entry) => entry.status === status).length, 0);
}

function rerunBuild(result, options) {
  const selection = selectionOf(options);
  return result.header.builds.find((build) => selection.includes(build)) ?? result.header.builds[0];
}

function shellQuote(text) {
  return /\s/.test(text) ? `'${text.replaceAll("'", `'\\''`)}'` : text;
}

// ---------------------------------------------------------------------------
// --report (the JSON report one run wrote; the compare mode reads it)
// ---------------------------------------------------------------------------

/**
 * Rejects a report path inside the repository checkout (a setup error) and
 * returns the resolved absolute path. Both the checkout and the report path
 * are compared through their real paths when they exist, so a symlinked
 * checkout cannot hide the containment.
 */
function assertReportPathOutsideCheckout(reportPath) {
  let absolute = path.resolve(reportPath);
  let checkoutRoot = REPO_ROOT;
  try { absolute = fs.realpathSync(absolute); } catch { /* not created yet */ }
  try { checkoutRoot = fs.realpathSync(REPO_ROOT); } catch { /* keep lexical */ }
  for (const root of [REPO_ROOT, checkoutRoot]) {
    if (absolute === root || absolute.startsWith(root + path.sep)) {
      throw new Error(`the report path must be outside the repository checkout (${REPO_ROOT})`);
    }
  }
  return absolute;
}

/** Fails when an existing report file, or its parent directory, is not writable. */
function assertReportWritable(reportPath) {
  const absolute = path.resolve(reportPath);
  let stat = null;
  try {
    stat = fs.statSync(absolute);
  } catch {
    // does not exist yet; the parent directory decides writability
  }
  if (stat !== null) {
    if (stat.isDirectory()) throw new Error('the path is an existing directory');
    fs.accessSync(absolute, fs.constants.W_OK);
    return;
  }
  fs.accessSync(path.dirname(absolute), fs.constants.W_OK);
}

/**
 * Writes the run's JSON report: { label, builds, files } with one entry per
 * run unit file and contract file. `file` is the repository-relative path;
 * `kind` is "unit" or "contract"; `tests` carries name, status, message and
 * skipReason per test; contract entries additionally carry the warning lines
 * boot-log.mjs observed (observedWarnings). Written after the run, when the
 * results are final; never changes the exit code.
 */
function writeReport(reportPath, { label, builds, results }) {
  const files = [];
  for (const result of results) {
    const kind = result.build !== undefined ? 'unit' : 'contract';
    const entry = {
      file: displayPath(result.file),
      kind,
      builds: kind === 'unit' ? [result.build] : result.header.builds,
      tests: result.tests.map(({ name, status, message, skipReason }) => ({
        name,
        status,
        message: message ?? null,
        skipReason: skipReason ?? null,
      })),
      diagnostics: result.diagnostics ?? [],
    };
    if (kind === 'contract') entry.observedWarnings = result.observedWarnings ?? [];
    files.push(entry);
  }
  fs.writeFileSync(reportPath, `${JSON.stringify({ label, builds, files }, null, 2)}\n`);
}

/**
 * Reads the observed-warning file a contract child appended at exit
 * (boot-log.mjs, NL_TEST_OBSERVED_WARNINGS): one JSON object per line,
 * { stream, line }. A missing or unreadable file means "no observed warnings";
 * malformed lines are reported and skipped.
 */
function readObservedWarnings(observedFile) {
  if (!observedFile || !fs.existsSync(observedFile)) return [];
  const warnings = [];
  for (const line of fs.readFileSync(observedFile, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed?.line === 'string' && (parsed.stream === 'stdout' || parsed.stream === 'stderr')) {
        warnings.push({ stream: parsed.stream, line: parsed.line });
      }
    } catch {
      process.stderr.write(`ignoring malformed observed-warning line: ${line.slice(0, 200)}\n`);
    }
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// small shared helpers
// ---------------------------------------------------------------------------

function runCapture(command, args) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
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
  });
}

#!/usr/bin/env node
// The suite runner — the command surface of 01-01-contracts-and-stability.md.
//
// The runner starts from the repository root, needs Node.js 22 or newer and a
// working docker CLI, and installs nothing. It builds every selected image
// under test before it runs anything (a test against a stale image is a false
// pass; BuildKit's layer cache makes an unchanged rebuild cheap). It starts one
// `node --test --test-reporter=tap` child process per selected contract file,
// parses the TAP output, and owns the summary and the exit codes.
//
// Exit codes:
//   0  every selected contract passed; skips do not fail the run
//   1  at least one contract failed, including a contract file that fails at import
//   2  setup error: an invalid option, a failed build, a missing image with
//      --no-build, an unreadable header, or a selection that matches no contract
//
// The runner removes leftover containers, volumes and networks that carry the
// suite label before the run starts, and removes every registered container
// when the contract file ends — including after an assertion failure. --keep
// spares the containers of failed contracts and names them in the failure
// output. Resources of other suites (a different label, or the previous suite
// generation) are never touched.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILDS, resolveBuild } from './lib/builds.mjs';
import { buildImage } from './lib/image-build.mjs';
import { removeLeftovers } from './lib/containers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACTS_DIR = path.join(REPO_ROOT, 'tests', 'contracts');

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

  let files;
  let headers;
  try {
    ({ files, headers } = discover());
  } catch (error) {
    if (error?.setupError) return setupError(error.message);
    throw error;
  }
  const selected = selectFiles(files, headers, options, selection);
  if (selected.length === 0) return setupError('the selection matches no contract file');

  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), `nl-test-run-${label}-`));
  const registryByFile = new Map(selected.map((file, index) => [file, path.join(runDir, `registry-${index}.jsonl`)]));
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
    timings.buildMs = Date.now() - buildStart;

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

    console.log(`[run] ${selected.length} contract file(s) on builds ${selection.join(', ')} (label ${label})`);
    const results = [];
    const testStart = Date.now();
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
          });
          await cleanupAfterFile(result, { keep: options.keep && result.failed });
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
    const keptContainers = results.flatMap((result) => (options.keep && result.failed ? result.keptContainers : []));
    await sweepAtEnd(label, keptContainers);

    return exitCodeOf(results, options, timings);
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
  const options = { builds: [], images: new Map(), noBuild: false, only: null, sourceImage: null, keep: false, list: false, parallel: 1 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`option ${arg} expects a value`);
      i += 1;
      return next;
    };
    switch (arg) {
      case '--build': options.builds.push(value()); break;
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
      case '--only': options.only = value(); break;
      case '--source-image': options.sourceImage = value(); break;
      case '--keep': options.keep = true; break;
      case '--list': options.list = true; break;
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
  if (selected.length === 0) failSetup('the selection matches no contract file');
  for (const file of selected) {
    const header = headers.get(file);
    console.log(displayPath(file));
    console.log(`  Builds: ${header.builds.join(', ')}`);
    if (header.specs.length > 0) console.log(`  Spec:   ${header.specs.join(' | ')}`);
    if (header.guides.length > 0) console.log(`  Guide:  ${header.guides.join(' | ')}`);
    for (const testName of header.tests) console.log(`    - ${testName}`);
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
    const onlyMatch = options.only === null
      || path.basename(file).includes(options.only)
      || header.tests.some((testName) => testName.includes(options.only));
    return buildMatch && onlyMatch;
  });
}

function displayPath(file) {
  return path.relative(REPO_ROOT, file);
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
 * Parses the TAP output of one node --test child. Only top-level results
 * (column 0) are collected; subtests belong to their parent test. Top-level
 * comment lines (test diagnostics, filtered from TAP housekeeping) are
 * returned separately, so the summary can surface them.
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
    const result = /^(not ok|ok)\s+\d+\s+-\s+(.*)$/.exec(line);
    if (result === null) continue;
    let status = result[1] === 'ok' ? 'pass' : 'fail';
    let name = result[2];
    let skipReason = null;
    const skip = /\s+#\s*SKIP(?:\s*[-:]?\s*(.*))?$/.exec(name);
    if (skip !== null) {
      status = 'skip';
      skipReason = (skip[1] ?? '').trim() || null;
      name = name.slice(0, skip.index);
    }
    const todo = /\s+#\s*TODO\b/.exec(name);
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

/** Extracts the `error:` field of the YAML block that follows a failure. */
function tapFailureMessage(lines, failIndex) {
  let i = failIndex + 1;
  if ((lines[i] ?? '').trim() !== '---') return null;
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
 * --keep on a failed contract), suite-created volumes (same sparing rule) and
 * the temporary directories of consumer setups (always — the containers hold
 * copies, the temporary files are not needed for inspection).
 */
async function cleanupAfterFile(result, { keep }) {
  const entries = readRegistry(result.registryFile);
  for (const entry of entries) {
    if (entry.kind === 'container' || entry.kind === 'volume') {
      if (keep) {
        // --keep spares both, but they are named separately in the failure
        // output: kept containers and kept volumes.
        if (entry.kind === 'container') result.keptContainers.push(entry.name);
        else result.keptVolumes.push(entry.name);
        continue;
      }
      const args = entry.kind === 'container' ? ['rm', '-f', entry.name] : ['volume', 'rm', entry.name];
      const removal = await runCapture('docker', args);
      if (removal.exitCode !== 0 && !/no such/i.test(removal.stderr)) {
        process.stderr.write(`cleanup failed for ${entry.kind} ${entry.name}:\n${removal.stderr.trim()}\n`);
      }
    } else if (entry.kind === 'dir' && typeof entry.path === 'string') {
      fs.rmSync(entry.path, { recursive: true, force: true });
    }
  }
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
  for (const result of results) {
    if (result.importCrash) {
      failures.push({ result, testName: null, message: `the contract file failed at import:\n${result.crashMessage}` });
    }
    if (result.headerMismatch !== null) {
      failures.push({ result, testName: null, message: result.headerMismatch });
    }
    if (result.noTapMessage !== null) {
      failures.push({ result, testName: null, message: result.noTapMessage });
    }
    for (const entry of result.parsedFailures) {
      failures.push({ result, testName: entry.name, message: entry.message ?? '(no assertion message)' });
    }
    for (const entry of result.tests) {
      if (entry.status === 'skip') skips.push({ result, entry });
    }
  }

  const buildSeconds = (timings.buildMs / 1000).toFixed(1);
  const testSeconds = (timings.testMs / 1000).toFixed(1);
  const passed = results.reduce((sum, result) => sum + result.tests.filter((entry) => entry.status === 'pass').length, 0);

  if (failures.length > 0) {
    console.log(`\n─── Failures (${failures.length}) ───────────────────────────────`);
    const diagnosticsShown = new Set();
    for (const { result, testName, message } of failures) {
      const build = rerunBuild(result, options);
      const only = testName ?? result.header.tests[0];
      console.log('');
      console.log(`contract: ${displayPath(result.file)}`);
      if (testName !== null) console.log(`test:     ${testName}`);
      console.log(message);
      // Diagnostics of a failed contract file surface here, once per file.
      // For an import crash they are already part of the message above.
      if (!result.importCrash && !diagnosticsShown.has(result.file) && result.diagnostics.length > 0) {
        diagnosticsShown.add(result.file);
        console.log('diagnostics:');
        for (const line of result.diagnostics) console.log(`  ${line}`);
      }
      console.log('');
      console.log('re-run:');
      console.log(`    node tests/run.mjs --build ${build} --only ${shellQuote(only)} --keep`);
      if (result.keptContainers.length > 0) {
        console.log(`kept containers: ${result.keptContainers.join(', ')}`);
      }
      if (result.keptVolumes.length > 0) {
        console.log(`kept volumes: ${result.keptVolumes.join(', ')}`);
      }
    }
  }

  if (skips.length > 0) {
    console.log(`\n─── Skips (${skips.length}) ─────────────────────────────────────`);
    for (const { result, entry } of skips) {
      console.log(`contract: ${displayPath(result.file)} — test: ${entry.name} — reason: ${entry.skipReason ?? '(no reason given)'}`);
    }
  }

  const status = failures.length > 0 ? 'FAILED' : 'PASSED';
  console.log(`\nsummary: ${results.length} contract file(s), ${passed} test(s) passed, ${failures.length} failure(s), ${skips.length} skip(s) — ${status} — build: ${buildSeconds}s, tests: ${testSeconds}s`);
  if (failures.length > 0) {
    console.log('exit code 1 (at least one contract failed)');
    return 1;
  }
  return 0;
}

function rerunBuild(result, options) {
  const selection = selectionOf(options);
  return result.header.builds.find((build) => selection.includes(build)) ?? result.header.builds[0];
}

function shellQuote(text) {
  return /\s/.test(text) ? `'${text.replaceAll("'", `'\\''`)}'` : text;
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

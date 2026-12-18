#!/usr/bin/env node
// The compare mode and the discovery diff (ideas/test-refactor/plan/
// 04-08-compare-and-discovery.md, phase 4 of 06-implementation-phases.md).
//
// The compare mode answers the question the contracts cannot: what exactly
// changed between two images? It is a human tool, not a gate. It runs the
// suite once per side through tests/run.mjs
// (`tests/run.mjs --build <build> --image <build>=<reference> --only ...
// --report <file>`, the label cmpold for the old side and cmpnew for the new
// side — so the unit tier runs on both sides and the runner builds the
// throwaway image from the given reference), reads the JSON reports, and
// prints to stdout, one header per section, one line per finding:
//
//   == regressions (old: pass, new: fail) ==      one line per finding
//   == repairs (old: fail, new: pass) ==          one line per finding
//   == unrelated failures (old and new: fail) ==  listed, not counted as
//                                                 regressions
//   == warnings ==                                the warning lines a contract
//                                                 observed (boot-log.mjs's
//                                                 NL_TEST_OBSERVED_WARNINGS),
//                                                 under "present on new only:"
//                                                 and "present on old only:",
//                                                 with the contract file each
//                                                 line came from
//   == discovery diff ==                          the two images described
//                                                 without running any contract
//                                                 (below)
//   == not compared ==                            one line per contract file
//                                                 whose builds include none of
//                                                 the compared builds
//
// Tests are matched by contract file and test name. A skip on both sides is
// not a finding; a skip is never pass or fail, so a skip on either side is no
// finding at all. A contract file that failed to run on a side (an import
// crash, or no TAP results) degrades to one file-level finding. Regressions
// are reported, never enforced.
//
// The discovery diff describes the two images without running any contract:
// the image configuration from docker inspect of both references (added and
// removed values per key), the file list with mode and owner from docker
// export of a throwaway container read with tar -tv (added paths, removed
// paths, paths whose mode or owner changed), and the nginx configuration
// (nginx -T) plus the supervisord configuration (the rendered configuration
// files) read inside a booted container of each reference — started with the
// helpers of tests/lib/, polled until ready, read with exec, removed; the
// templates are rendered at boot. The two configuration differences are shown
// as unified diffs. Containers of the discovery diff carry the label
// nl-test.suite=compare and are removed.
//
// The tool writes nothing into the repository: the runner reports, the throwaway
// containers' names and the temporary diff inputs live in the operating
// system's temporary directory. Resources of other suites are never touched:
// the tool only removes containers it created under the compare label.
//
// Exit codes: 0 when both runs completed, whatever the results were; 2 for a
// usage error or when a side could not run (tests/run.mjs exited with 2).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILDS, resolveBuild } from '../lib/builds.mjs';
import { startDetached, exec, remove, removeLeftovers } from '../lib/containers.mjs';
import { pollUntil } from '../lib/wait.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONTRACTS_DIR = path.join(REPO_ROOT, 'tests', 'contracts');
const COMPARE_LABEL = 'compare';
// Boot readiness values are generous (04-02, "Waiting"): the deadline is a
// timeout, not an expectation.
const BOOT_DEADLINE_MS = 120000;
const BOOT_INTERVAL_MS = 1000;

const USAGE = `usage: node tests/tools/compare-images.mjs <old> <new> [--only <pattern>]...

  <old> <new>   one image reference per side: either <build>=<reference> or a
                bare reference whose repository path names a build of the
                builds table (for example nl-test/nginx:local). A bare
                reference whose repository path matches no build name is a
                usage error, and so is a reference that does not exist locally.
  --only <p>    repeatable; the patterns form a union with the rule of
                tests/run.mjs (a plain substring match over the file's
                repository-relative path, its file name and its declared test
                names).

The tool runs tests/run.mjs twice — label cmpold for the old side, cmpnew for
the new side — prints the comparison sections and the discovery diff to
stdout, and exits 0 when both runs completed, whatever the results were
(regressions are reported, never enforced), and 2 on a usage error or when a
side could not run.
`;

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`tests/tools/compare-images.mjs crashed: ${error?.stack ?? error}\n`);
    process.exit(2);
  },
);

async function main() {
  let sides;
  let only;
  try {
    ({ sides, only } = parseArgs(process.argv.slice(2)));
  } catch (error) {
    return usageError(error.message);
  }

  // The discovery containers carry their own label (nl-test.suite=compare);
  // the helpers of tests/lib/ read NL_TEST_LABEL at call time. The runner
  // children below get their side labels explicitly.
  process.env.NL_TEST_LABEL = COMPARE_LABEL;

  // A crashed earlier compare run leaves nothing behind: sweep the compare
  // label before anything starts. The runner sweeps its own side labels
  // (cmpold, cmpnew) at the start of each run.
  await removeLeftovers(COMPARE_LABEL);

  try {
    await requireLocalImage('old', sides.old.ref);
    await requireLocalImage('new', sides.new.ref);
  } catch (error) {
    if (error?.usageError) return usageError(error.message);
    throw error;
  }

  if (sides.old.build !== sides.new.build) {
    process.stderr.write(`note: the sides compare different builds (${sides.old.build} vs ${sides.new.build}); contract files that do not name both builds cannot run on both sides.\n`);
  }

  // Run the suite once per side through the runner and read the JSON report
  // (--report) each run wrote into the operating system's temporary directory.
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-test-compare-'));
  let oldReport;
  let newReport;
  try {
    oldReport = await runSide('old', sides.old, only, path.join(runDir, 'report-old.json'));
    newReport = await runSide('new', sides.new, only, path.join(runDir, 'report-new.json'));
  } catch (error) {
    fs.rmSync(runDir, { recursive: true, force: true });
    return setupFail(error.message);
  }

  printComparison(oldReport, newReport);

  try {
    await discoveryDiff(sides.old.ref, sides.new.ref);
  } catch (error) {
    fs.rmSync(runDir, { recursive: true, force: true });
    return setupFail(`the discovery diff failed: ${error?.message ?? error}`);
  }

  printNotCompared(sides, oldReport, newReport);

  fs.rmSync(runDir, { recursive: true, force: true });
  return 0;
}

// ---------------------------------------------------------------------------
// command surface
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const positionals = [];
  const only = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--only') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) throw new Error('--only expects a pattern value');
      only.push(next);
      i += 1;
      continue;
    }
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`);
    positionals.push(arg);
  }
  if (positionals.length !== 2) {
    throw new Error(`expected exactly two image references (old and new), got ${positionals.length}`);
  }
  return { sides: { old: resolveSide(positionals[0]), new: resolveSide(positionals[1]) }, only };
}

/**
 * One side of the comparison: `<build>=<reference>`, or a bare reference whose
 * repository part names a build of the builds table.
 */
function resolveSide(spec) {
  const eq = spec.indexOf('=');
  if (eq > 0) {
    const build = spec.slice(0, eq);
    const ref = spec.slice(eq + 1);
    if (ref === '') throw new Error(`<build>=<reference> needs a reference, got ${JSON.stringify(spec)}`);
    try {
      resolveBuild(build);
    } catch {
      throw new Error(`unknown build in ${JSON.stringify(spec)} (known builds: ${Object.keys(BUILDS).join(', ')})`);
    }
    return { build, ref };
  }
  // Bare reference: the build is derived from the repository part of the
  // reference — the part before the tag — by matching a build name of the
  // builds table against its path segments. No match is a usage error.
  const repository = repositoryPartOf(spec);
  const build = Object.keys(BUILDS).find((name) => repository.split('/').includes(name));
  if (build === undefined) {
    throw new Error(
      `cannot derive the build from the reference ${JSON.stringify(spec)}: no build name `
      + `(${Object.keys(BUILDS).join(', ')}) matches its repository path ${JSON.stringify(repository)}; use <build>=<reference>`,
    );
  }
  return { build, ref: spec };
}

/** The repository part of an image reference: everything before the tag. */
function repositoryPartOf(ref) {
  const lastSlash = ref.lastIndexOf('/');
  const lastColon = ref.lastIndexOf(':');
  return lastColon > lastSlash ? ref.slice(0, lastColon) : ref;
}

function usageError(message) {
  process.stderr.write(`compare-images: ${message}\n\n${USAGE}`);
  return 2;
}

function setupFail(message) {
  process.stderr.write(`compare-images: ${message}\nexit code 2 (a side could not run)\n`);
  return 2;
}

async function requireLocalImage(side, ref) {
  let result;
  try {
    result = await runCapture('docker', ['image', 'inspect', ref]);
  } catch (error) {
    throw new Error(`the docker CLI is not available: ${error?.message ?? error}`);
  }
  if (result.exitCode !== 0) {
    throw Object.assign(
      new Error(`the ${side} reference does not exist locally: ${ref}`),
      { usageError: true },
    );
  }
}

// ---------------------------------------------------------------------------
// the two runner sides
// ---------------------------------------------------------------------------

/**
 * Runs the suite once through tests/run.mjs: `--build <build>
 * --image <build>=<ref> --only ... --report <file>`, with the side's label.
 * The runner's own output stays on this tool's stderr — stdout carries the
 * comparison report only. Returns the parsed report; exits with 2 when the
 * runner could not run.
 */
async function runSide(side, target, only, reportFile) {
  const label = side === 'old' ? 'cmpold' : 'cmpnew';
  const args = ['tests/run.mjs', '--build', target.build, '--image', `${target.build}=${target.ref}`];
  for (const pattern of only) args.push('--only', pattern);
  args.push('--report', reportFile);
  process.stderr.write(`[compare] ${side}: running the suite on ${target.ref} (build ${target.build}, label ${label})\n`);
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, NL_TEST_LABEL: label },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => process.stderr.write(chunk));
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('error', reject);
    child.on('close', resolve);
  });
  if (exitCode !== 0 && exitCode !== 1) {
    throw new Error(`the ${side} side could not run (tests/run.mjs exited with ${exitCode})`);
  }
  let report;
  try {
    report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  } catch (error) {
    throw new Error(
      `the ${side} side did not write a usable report (tests/run.mjs exited with ${exitCode}): ${error?.message ?? error}`,
    );
  }
  return report;
}

// ---------------------------------------------------------------------------
// the comparison report
// ---------------------------------------------------------------------------

function printComparison(oldReport, newReport) {
  const oldContracts = contractEntriesOf(oldReport);
  const newContracts = contractEntriesOf(newReport);
  const regressions = [];
  const repairs = [];
  const unrelated = [];

  const fileNames = [...new Set([...oldContracts.keys(), ...newContracts.keys()])].sort();
  for (const file of fileNames) {
    const oldEntry = oldContracts.get(file) ?? null;
    const newEntry = newContracts.get(file) ?? null;
    if (oldEntry === null || newEntry === null) continue; // reported under == not compared ==
    compareFile(file, oldEntry, newEntry, regressions, repairs, unrelated);
  }

  console.log('== regressions (old: pass, new: fail) ==');
  for (const finding of regressions) printFinding(finding);
  console.log('== repairs (old: fail, new: pass) ==');
  for (const finding of repairs) printFinding(finding);
  console.log('== unrelated failures (old and new: fail) ==');
  for (const finding of unrelated) printFinding(finding);
  console.log('== warnings ==');
  printWarningComparison(oldReport, newReport);
}

/**
 * Compares one contract file across the two sides. A file that failed to run
 * on a side (import crash, no TAP results) is one file-level finding;
 * otherwise the tests are matched by name.
 */
function compareFile(file, oldEntry, newEntry, regressions, repairs, unrelated) {
  const oldState = fileState(oldEntry);
  const newState = fileState(newEntry);
  if (oldState.crashed || newState.crashed) {
    if (oldState.crashed && newState.crashed) {
      unrelated.push({
        file,
        name: 'the contract file failed to run on both sides',
        message: `old: ${oldState.message}\nnew: ${newState.message}`,
      });
    } else if (newState.crashed) {
      regressions.push({ file, name: 'the contract file failed to run on the new side', message: newState.message });
    } else {
      repairs.push({ file, name: 'the contract file failed to run on the old side', message: oldState.message });
    }
    return;
  }
  const names = [...new Set([...oldState.tests.keys(), ...newState.tests.keys()])].sort();
  for (const name of names) {
    const o = oldState.tests.get(name);
    const n = newState.tests.get(name);
    if (o === undefined || n === undefined) continue; // no counterpart to classify against
    if (o.status === 'skip' || n.status === 'skip') continue;
    if (o.status === 'pass' && n.status === 'fail') {
      regressions.push({ file, name, message: n.message });
    } else if (o.status === 'fail' && n.status === 'pass') {
      repairs.push({ file, name, message: o.message });
    } else if (o.status === 'fail' && n.status === 'fail') {
      unrelated.push({
        file,
        name,
        message: `old: ${o.message ?? '(no assertion message)'}\nnew: ${n.message ?? '(no assertion message)'}`,
      });
    }
  }
}

function printFinding({ file, name, message }) {
  console.log(`${file} — ${name}`);
  for (const line of (message ?? '(no assertion message)').split('\n')) {
    console.log(`    ${line}`);
  }
}

/**
 * The comparable state of one contract file on one side. A file that failed
 * at import reports a single result named like the file (the same shape the
 * runner's importCrash detection matches); a file with no results at all
 * produced nothing comparable. Both are "crashed" — the file-level fallback.
 */
function fileState(entry) {
  const tests = Array.isArray(entry.tests) ? entry.tests : [];
  if (tests.length === 1 && tests[0].status === 'fail' && tests[0].name === entry.file) {
    return { crashed: true, message: tests[0].message ?? 'the contract file failed at import', tests: new Map() };
  }
  if (tests.length === 0) {
    return { crashed: true, message: 'the contract file produced no test results', tests: new Map() };
  }
  return { crashed: false, message: null, tests: new Map(tests.map((test) => [test.name, test])) };
}

function contractEntriesOf(report) {
  const entries = new Map();
  for (const file of Array.isArray(report?.files) ? report.files : []) {
    if (file?.kind !== 'contract' || typeof file.file !== 'string') continue;
    if (!entries.has(file.file)) entries.set(file.file, file);
  }
  return entries;
}

// -- warnings ---------------------------------------------------------------

function printWarningComparison(oldReport, newReport) {
  const oldWarnings = warningsOf(oldReport);
  const newWarnings = warningsOf(newReport);
  const newOnly = [...newWarnings.values()].filter((warning) => !oldWarnings.has(warning.key));
  const oldOnly = [...oldWarnings.values()].filter((warning) => !newWarnings.has(warning.key));
  const byFileThenLine = (a, b) => (a.file + a.stream + a.line < b.file + b.stream + b.line ? -1 : 1);
  if (newOnly.length > 0) {
    console.log('present on new only:');
    for (const warning of newOnly.sort(byFileThenLine)) {
      console.log(`  ${warning.file} (${warning.stream}): ${warning.line}`);
    }
  }
  if (oldOnly.length > 0) {
    console.log('present on old only:');
    for (const warning of oldOnly.sort(byFileThenLine)) {
      console.log(`  ${warning.file} (${warning.stream}): ${warning.line}`);
    }
  }
}

/** Every warning line the contracts of one side observed, keyed by stream and line. */
function warningsOf(report) {
  const warnings = new Map();
  for (const entry of contractEntriesOf(report).values()) {
    for (const warning of Array.isArray(entry.observedWarnings) ? entry.observedWarnings : []) {
      if (typeof warning?.line !== 'string') continue;
      const stream = warning.stream === 'stderr' ? 'stderr' : 'stdout';
      const key = `${stream}\u0000${warning.line}`;
      if (!warnings.has(key)) warnings.set(key, { key, file: entry.file, stream, line: warning.line });
    }
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// the discovery diff
// ---------------------------------------------------------------------------

async function discoveryDiff(oldRef, newRef) {
  console.log('== discovery diff ==');

  console.log('-- image configuration --');
  const oldConfig = await inspectImageConfig(oldRef);
  const newConfig = await inspectImageConfig(newRef);
  printImageConfigDiff(oldConfig, newConfig);

  console.log('-- files --');
  const oldFiles = await fileList(oldRef, 'old');
  const newFiles = await fileList(newRef, 'new');
  printFileListDiff(oldFiles, newFiles);

  process.stderr.write(`[compare] discovery: booting ${oldRef} to read the rendered configuration\n`);
  const oldBooted = await collectBootedConfiguration(oldRef, 'old');
  process.stderr.write(`[compare] discovery: booting ${newRef} to read the rendered configuration\n`);
  const newBooted = await collectBootedConfiguration(newRef, 'new');
  await printBootedDiff('nginx configuration', oldBooted.nginx, newBooted.nginx, oldRef, newRef);
  await printBootedDiff('supervisord configuration', oldBooted.supervisor, newBooted.supervisor, oldRef, newRef);
}

// -- image configuration (docker inspect) -----------------------------------

async function inspectImageConfig(ref) {
  const result = await runCapture('docker', ['inspect', '-f', '{{json .Config}}', ref]);
  if (result.exitCode !== 0) {
    throw new Error(`docker inspect failed for ${ref}:\n${(result.stderr || result.stdout).trim()}`);
  }
  const config = JSON.parse(result.stdout);
  return {
    environment: envMapOf(config.Env),
    entrypoint: arrayOrEmpty(config.Entrypoint),
    command: arrayOrEmpty(config.Cmd),
    labels: plainObject(config.Labels),
    exposedPorts: objectKeys(config.ExposedPorts),
    volumes: objectKeys(config.Volumes),
    user: scalarOrEmpty(config.User),
    workingDirectory: scalarOrEmpty(config.WorkingDir),
  };
}

function printImageConfigDiff(oldConfig, newConfig) {
  printMapDiff('environment', oldConfig.environment, newConfig.environment);
  printListDiff('entrypoint', oldConfig.entrypoint, newConfig.entrypoint);
  printListDiff('command', oldConfig.command, newConfig.command);
  printMapDiff('labels', oldConfig.labels, newConfig.labels);
  printSetDiff('exposed ports', oldConfig.exposedPorts, newConfig.exposedPorts);
  printSetDiff('volumes', oldConfig.volumes, newConfig.volumes);
  printScalarDiff('user', oldConfig.user, newConfig.user);
  printScalarDiff('working directory', oldConfig.workingDirectory, newConfig.workingDirectory);
}

/** Adds and removes per key; a changed value is the removal of the old and the addition of the new. */
function printMapDiff(title, oldMap, newMap) {
  const lines = [];
  for (const key of [...new Set([...Object.keys(oldMap), ...Object.keys(newMap)])].sort()) {
    const inOld = Object.prototype.hasOwnProperty.call(oldMap, key);
    const inNew = Object.prototype.hasOwnProperty.call(newMap, key);
    if (inOld && inNew && oldMap[key] === newMap[key]) continue;
    if (inOld) lines.push(`- ${formatKeyValue(key, oldMap[key])}`);
    if (inNew) lines.push(`+ ${formatKeyValue(key, newMap[key])}`);
  }
  printDiffSection(title, lines);
}

function printListDiff(title, oldList, newList) {
  if (JSON.stringify(oldList) === JSON.stringify(newList)) return;
  printDiffSection(title, [
    `- ${JSON.stringify(oldList)}`,
    `+ ${JSON.stringify(newList)}`,
  ]);
}

function printSetDiff(title, oldValues, newValues) {
  const oldSet = new Set(oldValues);
  const newSet = new Set(newValues);
  const lines = [];
  for (const value of [...oldSet].filter((value) => !newSet.has(value)).sort()) lines.push(`- ${value}`);
  for (const value of [...newSet].filter((value) => !oldSet.has(value)).sort()) lines.push(`+ ${value}`);
  printDiffSection(title, lines);
}

function printScalarDiff(title, oldValue, newValue) {
  if (oldValue === newValue) return;
  printDiffSection(title, [`- ${displayScalar(oldValue)}`, `+ ${displayScalar(newValue)}`]);
}

function printDiffSection(title, lines) {
  if (lines.length === 0) return;
  console.log(`${title}:`);
  for (const line of lines) console.log(`  ${line}`);
}

function envMapOf(entries) {
  const map = {};
  for (const entry of arrayOrEmpty(entries)) {
    const eq = entry.indexOf('=');
    if (eq === -1) map[entry] = null;
    else map[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return map;
}

function formatKeyValue(key, value) {
  return value === null ? key : `${key}=${value}`;
}

function arrayOrEmpty(value) {
  return Array.isArray(value) ? value : [];
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
}

function objectKeys(value) {
  return Object.keys(plainObject(value));
}

function scalarOrEmpty(value) {
  return typeof value === 'string' ? value : '';
}

function displayScalar(value) {
  return value === '' ? '(unset)' : value;
}

// -- file list (docker export of a throwaway container, read with tar -tv) --

/**
 * The file list of one reference: a map path -> { mode, owner } from the tar
 * listing of docker export. The container is created (never started), carries
 * the compare label, and is removed afterwards.
 */
async function fileList(ref, side) {
  const container = `nl-test-compare-export-${side}`;
  const created = await runCapture('docker', ['create', '--name', container, '--label', `nl-test.suite=${COMPARE_LABEL}`, ref]);
  if (created.exitCode !== 0) {
    throw new Error(`docker create failed for ${ref}:\n${(created.stderr || created.stdout).trim()}`);
  }
  try {
    return parseTarListing(await exportTarListing(container, ref));
  } finally {
    await runCapture('docker', ['rm', '-f', container]);
  }
}

/** Streams docker export through tar -tv and returns the listing text. */
function exportTarListing(container, ref) {
  return new Promise((resolve, reject) => {
    const exportChild = spawn('docker', ['export', container], { stdio: ['ignore', 'pipe', 'pipe'] });
    const tarChild = spawn('tar', ['-tv'], { stdio: ['pipe', 'pipe', 'pipe'] });
    exportChild.stdout.pipe(tarChild.stdin);
    const stdout = [];
    const stderr = [];
    tarChild.stdout.on('data', (chunk) => stdout.push(chunk));
    tarChild.stderr.on('data', (chunk) => stderr.push(chunk));
    exportChild.stderr.on('data', (chunk) => stderr.push(chunk));
    const closed = Promise.all([
      new Promise((resolveClose, rejectClose) => {
        exportChild.on('error', rejectClose);
        exportChild.on('close', resolveClose);
      }),
      new Promise((resolveClose, rejectClose) => {
        tarChild.on('error', rejectClose);
        tarChild.on('close', resolveClose);
      }),
    ]);
    closed.then(([exportCode, tarCode]) => {
      const stderrText = Buffer.concat(stderr).toString('utf8').trim();
      if (exportCode !== 0) {
        reject(new Error(`docker export of ${ref} failed (exit code ${exportCode})${stderrText === '' ? '' : `:\n${stderrText}`}`));
        return;
      }
      if (tarCode !== 0) {
        reject(new Error(`tar -tv of the exported filesystem of ${ref} failed (exit code ${tarCode})${stderrText === '' ? '' : `:\n${stderrText}`}`));
        return;
      }
      resolve(Buffer.concat(stdout).toString('utf8'));
    }, reject);
  });
}

/**
 * Parses GNU tar -tv listing lines —
 * `drwxr-xr-x 33/33       0 2026-12-18 21:24 container/` — into a map of
 * path -> { mode, owner }. Symlink targets and directory suffixes are
 * dropped: the discovery diff describes the path, its mode and its owner.
 */
const TAR_LISTING = /^(\S+)\s+(\S+)\s+\d+\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s+(.+)$/;

function parseTarListing(listing) {
  const files = new Map();
  for (const rawLine of listing.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.trim() === '') continue;
    const match = TAR_LISTING.exec(line);
    if (match === null) continue;
    let filePath = match[3];
    const arrow = filePath.indexOf(' -> ');
    if (arrow !== -1) filePath = filePath.slice(0, arrow);
    filePath = filePath.replace(/^\.\//, '').replace(/\/+$/, '');
    if (filePath === '') continue; // the archive root
    files.set(filePath, { mode: match[1], owner: match[2] });
  }
  return files;
}

function printFileListDiff(oldFiles, newFiles) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [filePath, meta] of newFiles) {
    const oldMeta = oldFiles.get(filePath);
    if (oldMeta === undefined) added.push({ filePath, meta });
    else if (oldMeta.mode !== meta.mode || oldMeta.owner !== meta.owner) changed.push({ filePath, oldMeta, meta });
  }
  for (const [filePath, meta] of oldFiles) {
    if (!newFiles.has(filePath)) removed.push({ filePath, meta });
  }
  const byPath = (a, b) => (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0);
  added.sort(byPath);
  removed.sort(byPath);
  changed.sort(byPath);
  if (added.length > 0) {
    console.log('added:');
    for (const { filePath, meta } of added) console.log(`  + ${filePath} (mode ${meta.mode}, owner ${meta.owner})`);
  }
  if (removed.length > 0) {
    console.log('removed:');
    for (const { filePath, meta } of removed) console.log(`  - ${filePath} (mode ${meta.mode}, owner ${meta.owner})`);
  }
  if (changed.length > 0) {
    console.log('changed:');
    for (const { filePath, oldMeta, meta } of changed) {
      console.log(`  ~ ${filePath} (mode ${oldMeta.mode} → ${meta.mode}, owner ${oldMeta.owner} → ${meta.owner})`);
    }
  }
}

// -- rendered configuration, read inside a booted container -----------------

/**
 * Boots one reference with the helpers of tests/lib/ (the label comes from
 * NL_TEST_LABEL, set to the compare label at start), waits for readiness,
 * reads the rendered nginx and supervisord configuration with exec, and
 * removes the container.
 */
async function collectBootedConfiguration(ref, side) {
  const c = await startDetached({ image: ref, name: `compare-boot-${side}` });
  try {
    await waitUntilReady(c);
    return {
      nginx: await readNginxConfiguration(c),
      supervisor: await readSupervisorConfiguration(c),
    };
  } finally {
    await remove(c);
  }
}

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

/** The full nginx -T dump, or a note when the image ships no nginx. */
async function readNginxConfiguration(c) {
  const probe = await exec(c, ['bash', '-c', 'command -v nginx >/dev/null 2>&1']);
  if (probe.exitCode !== 0) return { text: null, note: 'the image ships no nginx' };
  const dump = await exec(c, ['bash', '-c', 'nginx -T']);
  if (dump.exitCode !== 0) {
    throw new Error(`nginx -T failed inside ${c.name} (exit code ${dump.exitCode}):\n${(dump.stderr || dump.stdout).trim()}`);
  }
  return { text: dumpText(dump), note: null };
}

/**
 * The rendered supervisord configuration: the main configuration file and the
 * rendered programs of conf.d (symlinked to the rendered directory at boot).
 */
async function readSupervisorConfiguration(c) {
  const dump = await exec(c, ['bash', '-c', 'for f in /etc/supervisor/supervisord.conf /etc/supervisor/conf.d/*.conf; do [ -f "$f" ] || continue; echo "### $f"; cat "$f"; echo; done']);
  if (dump.exitCode !== 0) {
    throw new Error(`reading the supervisord configuration failed inside ${c.name} (exit code ${dump.exitCode}):\n${(dump.stderr || dump.stdout).trim()}`);
  }
  if (dump.stdout.trim() === '') return { text: null, note: 'no supervisord configuration files were found' };
  return { text: dump.stdout, note: null };
}

/**
 * The text one exec collected: both streams in a fixed order (stdout first,
 * then stderr). No helper merges the streams; joining them here, after both
 * were captured separately, keeps the diff input deterministic — both sides
 * join in the same order.
 */
function dumpText(result) {
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  return stdout + (stdout !== '' && !stdout.endsWith('\n') ? '\n' : '') + stderr;
}

async function printBootedDiff(title, oldDump, newDump, oldRef, newRef) {
  console.log(`-- ${title} --`);
  if (oldDump.note !== null) console.log(`old reference (${oldRef}): ${oldDump.note}`);
  if (newDump.note !== null) console.log(`new reference (${newRef}): ${newDump.note}`);
  if (oldDump.text !== null && newDump.text !== null) {
    await printUnifiedDiff(oldDump.text, newDump.text, oldRef, newRef);
  }
}

/** diff -u of two temporary files; labels instead of timestamps, so the diff headers stay stable. */
async function printUnifiedDiff(oldText, newText, oldRef, newRef) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-test-compare-diff-'));
  try {
    const oldFile = path.join(dir, 'old.txt');
    const newFile = path.join(dir, 'new.txt');
    fs.writeFileSync(oldFile, oldText);
    fs.writeFileSync(newFile, newText);
    const result = await runCapture('diff', ['-u', '--label', `old (${oldRef})`, '--label', `new (${newRef})`, oldFile, newFile]);
    if (result.exitCode === 0) return; // no differences
    if (result.exitCode > 1) {
      console.log(`(the unified diff could not be computed: ${(result.stderr || result.stdout).trim()})`);
      return;
    }
    process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// == not compared ==
// ---------------------------------------------------------------------------

/**
 * One line per contract file whose builds include none of the compared builds
 * — the image of that build was not provided, so the file never ran. A file
 * that ran on one side only (sides with different builds) is reported here too.
 */
function printNotCompared(sides, oldReport, newReport) {
  console.log('== not compared ==');
  const compared = new Set([sides.old.build, sides.new.build]);
  for (const file of walkContractFiles()) {
    const builds = headerBuilds(file);
    if (builds === null) continue; // an unreadable header fails any run that selects the file
    if (builds.some((build) => compared.has(build))) continue;
    for (const build of builds) console.log(`image not provided: ${build}: ${file}`);
  }
  const oldFiles = new Set([...contractEntriesOf(oldReport).keys()]);
  const newFiles = new Set([...contractEntriesOf(newReport).keys()]);
  for (const file of [...new Set([...oldFiles, ...newFiles])].sort()) {
    if (!oldFiles.has(file)) console.log(`contract file did not run on the old side: ${file}`);
    if (!newFiles.has(file)) console.log(`contract file did not run on the new side: ${file}`);
  }
}

function walkContractFiles() {
  const files = [];
  walkDir(CONTRACTS_DIR, files);
  return files.map((file) => path.relative(REPO_ROOT, file)).sort();
}

function walkDir(dir, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkDir(full, out);
    else if (entry.isFile() && entry.name.endsWith('.test.mjs')) out.push(full);
  }
}

/** The builds of a contract's first line ("// Builds: <build>[, <build>...]"), or null. */
function headerBuilds(file) {
  let firstLine;
  try {
    firstLine = (fs.readFileSync(path.join(REPO_ROOT, file), 'utf8').split('\n', 1)[0] ?? '').trim();
  } catch {
    return null;
  }
  const match = /^\/\/ Builds: (.+?)\s*$/.exec(firstLine);
  if (match === null) return null;
  const builds = match[1].split(',').map((name) => name.trim()).filter((name) => name !== '');
  return builds.length > 0 ? builds : null;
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

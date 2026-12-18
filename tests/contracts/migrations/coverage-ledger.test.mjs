// Builds: nginx
// Spec: ideas/test-refactor/plan/04-03-contracts.md › "The three kinds"
// Tests: the coverage ledger maps every migration source to a contract

// The coverage ledger (04-03-contracts.md "The three kinds", rules 1–5): a
// static test that reads the three migration source directories, reads the
// registry (registry.mjs), and asserts that every source file maps to exactly
// one contract file and one declared test name. It treats the contract files
// as text: it reads their `// Tests:` headers and never imports them.
//
// The five rules:
// 1. Every file in the three sources appears exactly once in the registry.
// 2. `README.md` files are excluded by an explicit exclusion list, each with a
//    reason (index, not a change).
// 3. The stub docs/migration/migrate-to-centralized-container-dir.md maps as
//    an alias to the contract of the dated guide it points to.
// 4. The mapped contract file exists, and the mapped test name is declared in
//    its `// Tests:` header.
// 5. In phase 1 the ledger runs report-only: it lists missing mappings without
//    failing. From phase 2a it is a gate and fails (task 2a.11).
//
// It runs on the reference image by header declaration (`// Builds: nginx`)
// because the runner requires a build per contract file; the test itself needs
// no image and boots nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGISTRY, EXCLUSIONS } from './registry.mjs';

// The gate switch (rule 5): false runs the ledger report-only — every missing
// and broken mapping is listed as diagnostics and does not fail the run.
// ONE-LINE CHANGE: phase 2a (task 2a.11) sets GATE to true to make the ledger
// a gate; from then on a missing mapping fails the run.
const GATE = false;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SOURCE_DIRS = [
  { dir: 'src/_common/v1/container/entrypoint/legacy.d', kind: 'layer' },
  { dir: 'docs/migration', kind: 'guide' },
  { dir: 'docs/breaking-changes', kind: 'note' },
];
const CONTRACTS_DIR = path.join(REPO_ROOT, 'tests', 'contracts', 'migrations');
const STUB_SOURCE = 'docs/migration/migrate-to-centralized-container-dir.md';
const STUB_TARGET_SOURCE = 'docs/migration/2026-02-05-migrate-to-centralized-container-dir.md';

test('the coverage ledger maps every migration source to a contract', async (t) => {
  const { problems, report, sources } = audit();
  for (const line of report) t.diagnostic(line);
  if (GATE) {
    assert.equal(
      problems.length,
      0,
      `the coverage ledger is incomplete (${problems.length} problem(s)):\n${report.join('\n')}`,
    );
  } else {
    // Report-only (rule 5, phase 1): the diagnostic report above lists every
    // missing and broken mapping and does not fail the run. The only hard
    // assertion is that the sources were found at all.
    assert.ok(sources > 0, 'the coverage ledger found no source files; the source directories are missing');
  }
});

function audit() {
  const problems = [];
  const entries = new Map();
  for (const entry of REGISTRY) {
    if (entries.has(entry.source)) {
      problems.push(`${entry.source}: registered more than once (rule 1: every file appears exactly once)`);
    }
    entries.set(entry.source, entry);
  }

  // Rules 1 and 2: every file on disk is registered, unless the explicit
  // exclusion list names it with a reason.
  let sources = 0;
  for (const { dir, kind } of SOURCE_DIRS) {
    const full = path.join(REPO_ROOT, dir);
    if (!fs.existsSync(full)) {
      problems.push(`${dir}/: source directory not found`);
      continue;
    }
    for (const name of fs.readdirSync(full).sort()) {
      if (name.startsWith('.')) continue;
      const source = `${dir}/${name}`;
      sources += 1;
      const exclusion = EXCLUSIONS.find((candidate) => candidate.source === source);
      if (name === 'README.md' || exclusion !== undefined) {
        if (exclusion === undefined) {
          problems.push(`${source}: an excluded file must be named in the exclusion list with a reason (rule 2)`);
        } else if (typeof exclusion.reason !== 'string' || exclusion.reason.trim() === '') {
          problems.push(`${source}: the exclusion carries no reason (rule 2)`);
        }
        continue;
      }
      const entry = entries.get(source);
      if (entry === undefined) {
        problems.push(`${source}: not registered in the registry (rule 1: every file appears exactly once)`);
      } else if (entry.kind !== kind) {
        problems.push(`${source}: registry kind ${JSON.stringify(entry.kind)} does not match the source kind ${JSON.stringify(kind)}`);
      }
    }
  }

  // Stale bookkeeping: registered and excluded sources must exist on disk.
  for (const entry of REGISTRY) {
    if (!fs.existsSync(path.join(REPO_ROOT, entry.source))) {
      problems.push(`${entry.source}: registered, but the file does not exist on disk`);
    }
  }
  for (const exclusion of EXCLUSIONS) {
    if (!fs.existsSync(path.join(REPO_ROOT, exclusion.source))) {
      problems.push(`${exclusion.source}: excluded, but the file does not exist on disk`);
    }
  }

  // Rule 3: the stub maps as an alias of the dated guide it points to — same
  // contract, same test.
  const stub = entries.get(STUB_SOURCE);
  const stubTarget = entries.get(STUB_TARGET_SOURCE);
  if (stub !== undefined && stubTarget !== undefined) {
    if (stub.contract !== stubTarget.contract || stub.test !== stubTarget.test) {
      problems.push(`${STUB_SOURCE}: must map as an alias to the contract of ${STUB_TARGET_SOURCE} (rule 3)`);
    }
  } else {
    problems.push(`${STUB_SOURCE}: the stub and the dated guide it aliases must both be registered (rule 3)`);
  }

  // Rule 4: the mapped contract file exists, and the mapped test name is
  // declared in its // Tests: header (read as text, never imported).
  for (const entry of REGISTRY) {
    if (entries.get(entry.source) !== entry) continue; // duplicate, already reported
    if (entry.contract === null) {
      problems.push(`${entry.source}: no contract mapped yet (missing mapping)`);
      continue;
    }
    const contractFile = path.join(CONTRACTS_DIR, entry.contract);
    if (!fs.existsSync(contractFile)) {
      problems.push(`${entry.source}: mapped contract ${entry.contract} does not exist yet (missing mapping)`);
      continue;
    }
    if (entry.test === null) {
      problems.push(`${entry.source}: no test name mapped yet for contract ${entry.contract} (missing mapping)`);
      continue;
    }
    if (!declaredTestNames(contractFile).includes(entry.test)) {
      problems.push(`${entry.source}: test ${JSON.stringify(entry.test)} is not declared in the // Tests: header of ${entry.contract} (rule 4)`);
    }
  }

  const report = [
    `coverage ledger report (gate ${GATE ? 'on' : 'off'}): ${sources} source file(s), ${REGISTRY.length} registry entr(ies), ${EXCLUSIONS.length} exclusion(s), ${problems.length} problem(s)`,
  ];
  for (const problem of problems) report.push(`- ${problem}`);
  if (problems.length === 0) report.push('- every source file is mapped to an existing contract and declared test; the ledger is complete');
  return { problems, report, sources };
}

/** Reads the // Tests: lines of a contract header as text; never imports it. */
function declaredTestNames(contractFile) {
  const names = [];
  for (const line of fs.readFileSync(contractFile, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    if (!trimmed.startsWith('//')) break;
    if (trimmed.startsWith('// Tests: ')) names.push(trimmed.slice('// Tests: '.length).trim());
  }
  return names;
}

# 4.3 Contracts

A contract is one test file that proves one documented behaviour. It treats the image as a black box: it declares inputs, runs the container, and asserts what a consumer can observe.

## The three kinds

| Kind | Directory | Count | Proves |
|---|---|---|---|
| Baseline contract | `tests/contracts/baseline/` | one per build | The documented boot promises of that build. |
| Migration contract | `tests/contracts/migrations/` | one per layer, guide, and note | The compatibility promise of one behaviour change. |
| Feature contract | `tests/contracts/features/` | one per documented behaviour | One behaviour of the shared runtime or of one image. |

The baseline contract asserts five things on a default boot. The image boots. Every supervisord program reports `RUNNING`. HTTP answers with the documented default response of the build. The www-data home exists. The warning set is empty.

The default-response assertion checks the HTTP status and one marker of the documented default page. For nginx, that is the `<title>NGINX</title>` of `docs/nginx.md` › "Default index.html". The four baselines do this in the same shape.

Each assertion maps to a documentation promise. The boot and the services map to `docs/common.md` › "The Smart Entrypoint" and "Supervisor and Fatal Failures". HTTP maps to the per-image quick start; for nginx, also to `docs/nginx.md` › "Default index.html". The home maps to "The www-data Home Directory". The empty warning set maps to the absence of any promised warning on a default boot.

The coverage ledger (`tests/contracts/migrations/coverage-ledger.test.mjs`) is a static test, not a behaviour contract. It reads `src/_common/v1/container/entrypoint/legacy.d/`, `docs/migration/`, and `docs/breaking-changes/`, and asserts that the registry maps every file to exactly one contract file and one test name. The rules:

1. Every file in the three sources appears exactly once in the registry.
2. `README.md` files are excluded by an explicit exclusion list, each with a reason (index, not a change).
3. The stub `docs/migration/migrate-to-centralized-container-dir.md` maps as an alias to the contract of the dated guide it points to.
4. The mapped contract file exists, and the mapped test name is declared in its `// Tests:` header.
5. In phase 1 the ledger runs report-only: it lists missing mappings without failing. From phase 2a it is a gate and fails (S4). The ledger reports through node:test diagnostics; the runner prints the diagnostics of every contract file in its summary.

## Anatomy

Every contract file follows the shape of [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md):

```text
// Builds: nginx                        ← the first line; the runner's selection source
// Guide: docs/migration/<name>.md      ← or: // Spec: <file> › "<heading>"
// Tests: <exact test name>             ← one line per test, in file order
import test from 'node:test';
...
```

Rules:

1. One file proves one documented behaviour. Related assertions of that behaviour are sub-cases inside the file.
2. The header names the documentation the file proves; that is what S4 counts for migration contracts. A `// Spec:` line holds one pointer in the form `file › "heading"`. Several `// Spec:` lines are allowed. A line never chains several headings.
3. There is exactly one `// Tests:` line per test, with the exact string literal that the test passes as the first argument of `test()`. Test names are unique inside a file. `--list` and the coverage ledger read the header as text and never import the file. At run time the runner compares the declared names with the tests that ran. A mismatch fails the contract file with a message that lists the difference.
4. A test that targets a build starts with exactly these two lines, and returns when the result is `null`:

   ```js
   const image = targetOrSkip(t, 'nginx');
   if (image === null) return;
   ```

   `targetOrSkip` returns what `resolveTarget(build)` returns. When `resolveTarget` throws `BuildNotSelected`, `targetOrSkip` calls `t.skip('build not selected: <build>')` and returns `null`.
5. Assertion messages state the contract, the expected value, and the actual value.
6. No recorded output, no sleep, no wall-clock assertion, no retry, no normalizer.

## The warning set

The warning set is part of a contract. The helper classifies a boot-log line as a warning line by one rule. The line contains one of the literal markers `Warning`, `WARNING`, `Error`, `ERROR`, or `deprecated`. The marker matches as a whole word, with ASCII word boundaries. A substring match would misclassify the variable export lines of the boot log. A name like `NGINX_ERROR_ROOT` and a value like `E_ALL & ~E_DEPRECATED` contain the markers as substrings. The bracketed severities of nginx (`[error]`, `[emerg]`, `[warn]`) are not classified by the warning set. Both streams are classified; a classified line keeps its stream.

`assertWarningSet(log, phrases)` asserts a bijection between the classified lines and the expected phrases:

1. Every classified line contains exactly one expected phrase.
2. Every expected phrase matches exactly one classified line.
3. Phrases are stable literal substrings, never complete lines and never regular expressions with unstable parts.

The bijection covers classified lines only. A `Migration guide: <url>` line contains no marker, so it is not a classified line. A contract asserts that line with a plain substring assertion on the boot log, outside the warning set.

A contract that expects no warnings passes `[]`. The baseline contract does that. A migration contract asserts the phrases its guide promises — most guides print a `Migration guide: <url>` line; that URL is a stable phrase.

Lines the images print for information (`INFO`, `Not exporting variable`, boot progress) are never classified. A line that would need a normalizer to classify must not be classified. The contract then asserts on the exact phrase instead.

## Failure design

S5 and D14, restated:

1. Every assertion message states the contract, the expected value, and the actual value. The test name states the contract; the message carries expected and actual.
2. The runner prints, once per failure, one command that re-runs the failed contract alone and keeps its containers:

   ```sh
   node tests/run.mjs --build <build> --only <test name> --keep
   ```

3. The failure output names the kept containers, so the maintainer can inspect them.
4. The suite never retries. A second run is the maintainer's decision.

## Shared versus per-image placement

D10, restated as placement rules; see also [`04-01-suite-layout.md`](04-01-suite-layout.md):

1. A shared-runtime behaviour has one contract, in `features/common/`, on the reference image `nginx`.
2. A per-image contract exists only for a documented difference of that image: an image-specific variable, template, default, or command.
3. A shared behaviour that nginx cannot run — worker mode, build mode, a wrapped runtime CLI — runs on one runtime build that documents it. The coverage table names the build.
4. When two documents state the same fact, one contract covers it, and both documents appear in the pointer line.

## The documentation is the specification

D7, restated as working rules for the implementing agent:

1. A contract is written from the product documentation: `docs/common.md`, the image docs, `docs/suggested-setup-and-usage.md`, the migration guides and notes, `README.md`.
2. The agent reads the source only to find names the documentation does not state: a variable name, a path, a literal phrase. The agent does not copy logic from the source into a test.
3. If the image and the documentation disagree, the contract stays red. The agent reports the disagreement in [`07-open-questions.md`](07-open-questions.md). A human decides which side is wrong. The agent never relaxes the contract to make it green.
4. A behaviour without a documentation statement gets no contract. Phase 5 may add one after the documentation gains the statement.

## Skips

D15, restated:

1. A test with a known intermittent failure is skipped with a reason and a date, in the node:test skip form. The reason names the failure mode; the date records when the skip was set.
2. The run summary lists every skipped test with its reason. Skips never fail the run.
3. A skip older than one quarter of a year is reviewed at the next suite change: fix it, delete it, or re-date it.

[`04-03-contracts.example.md`](04-03-contracts.example.md) shows two contract files in full.

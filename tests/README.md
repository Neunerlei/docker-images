# Test suite

The test suite of the four images in this repository. One entry point, [`run.mjs`](run.mjs); it needs Node.js 22 or newer and a working `docker` CLI, and installs nothing ([`package.json`](package.json) carries no dependencies). Run it from the repository root. This file is the reference for a contributor who changes `src/` or adds a contract; the short version for day-to-day work lives in [`../docs/contributing.md`](../docs/contributing.md) › "Testing".

## 1. What the suite proves and what it does not

The repository ships four rolling images (`nginx`, `node-nginx`, `python-nginx`, `php-nginx`). Rolling tags hand every change to every consumer without an opt-in. For every change, the suite proves: it worked before, it works still, and it shows a warning now.

The suite tests only what a consumer can observe: the container boot, the rendered configuration, the HTTP surface, and the documented warnings. The rules it follows:

- The documentation is the specification. A contract is written from the docs under [`../docs/`](../docs/common.md), never from the source logic. If the image and the documentation disagree, the contract stays red until a human decides which side is wrong.
- No recorded output. Every expectation is code; there is no update command and no snapshot.
- The suite asserts only what the images own — never an upstream version, a package list, or a checksum.
- Each fact once. A shared behaviour has one contract, on the reference image (`nginx`).
- Deterministic inputs. Consumer setups are declared in code and copied into the container; there is no output scrubbing and no normalizer.
- Live boots, and the two output streams stay separate.
- The warning set is part of a contract: warnings match stable literal phrases.
- Every wait is a poll with a deadline. No fixed sleep, no wall-clock assertion, no retry.

What the suite does not do:

- It does not test the publish pipeline and does not gate publishing.
- It covers the four in-scope builds only: no other published tags, no legacy `php` images, no deferred php-nginx 8.2 build, and `linux/amd64` only.
- It has no golden tier. What exactly changed between two images is the compare mode's job (section 6).
- Real downstream project repositories are not test inputs. Section 8 documents the manual procedure instead.

Terms, as used below:

| Term | Meaning |
|---|---|
| Build | One of the four builds under test: `nginx`, `node-nginx`, `python-nginx`, `php-nginx`. |
| Image under test | The image the suite built for one build; tag `nl-test/<build>:<label>`. |
| Contract | One test file that proves one documented behaviour. |
| Consumer setup | The declared inputs of one container run: environment variables, files, and the command. |
| Warning set | The lines of a boot log that warn or fail, matched by stable literal phrases. |
| Unit test | An in-image bats test that calls functions of the shipped files. |

## 2. Quick start

```sh
node tests/run.mjs --list                # print every contract, its builds, its test names; runs nothing
node tests/run.mjs                       # build all four images, then run everything
node tests/run.mjs --build nginx         # restrict the run to one build
node tests/run.mjs --build nginx --keep --only 2026-11-16-proxy-snippet-include-pattern
```

The runner builds every selected image under test before it runs anything — a test against a stale image is a false pass, and BuildKit's layer cache makes an unchanged rebuild cheap. It then runs the unit tier of every selected build, and the contracts after it.

Options (the parser is [`run.mjs`](run.mjs)):

| Option | Effect |
|---|---|
| `--build <name>` | Restrict the run to one build. Repeatable; a build named twice is selected once. |
| `--no-build` | Skip the build step and use the existing `nl-test/<build>:<label>` tags; exit code `2` when one is missing. |
| `--only <pattern>` | Run only contracts whose repository-relative path, file name, or declared test name contains the pattern. Repeatable; the patterns form a union. |
| `--source-image <ref>` | Override the base image of the suite's own build. Requires exactly one selected build. Cannot test a downstream image (section 8). |
| `--image <build>=<ref>` | Use the given reference as the image under test for that build and do not build that build. Repeatable; each given build must be selected. |
| `--keep` | Keep the containers of failed contracts for inspection; the failure output names them. |
| `--list` | Print every contract file, its builds, and its test names. Runs nothing. |
| `--parallel <n>` | Run up to `n` contract files at the same time. Default `1`. |
| `--report <path>` | Write one JSON report to the path after the run. The path must be outside the repository checkout. The exit code does not change; `--list` ignores the option. The compare mode reads the report. |

Exit codes:

| Code | Meaning |
|---|---|
| `0` | Every selected unit test and contract passed. Skips do not fail the run. |
| `1` | At least one unit test or contract failed. |
| `2` | Setup error: an invalid option, a failed build, a missing image, an unreadable header, a selection that matches nothing, or a broken docker environment. |

Understanding a failure: the summary lists every failure with the contract, the test name, the assertion message, and one re-run command — `node tests/run.mjs --build <build> --only <test name> --keep` for contracts, without `--keep` for unit files, which hold no resources. It names the kept containers, volumes, and networks of a failed contract. Every skip is listed with its reason. The suite never retries; a second run is your decision.

## 3. Layout

```text
tests/
├── package.json        # "type": "module", scripts only, no dependencies
├── run.mjs             # the CLI of section 2
├── lib/                # host-side helpers; no test logic
├── contracts/
│   ├── baseline/       # one baseline contract per build
│   ├── migrations/     # migration contracts + registry.mjs + coverage-ledger.test.mjs
│   └── features/       # feature contracts: common/, nginx/, node-nginx/, python-nginx/, php-nginx/
├── unit/               # bats files, one per subject library
└── tools/
    └── compare-images.mjs   # compare mode + discovery diff (section 6)
```

Placement rules (full table in [`../ideas/test-refactor/plan/04-01-suite-layout.md`](../ideas/test-refactor/plan/04-01-suite-layout.md)):

1. A behaviour of the shared runtime has one contract in `contracts/features/common/`, and that contract runs on the reference image (`nginx`).
2. A contract goes into `contracts/features/<image>/` only when the documentation states the behaviour for that image: an image-specific variable, template, or default.
3. A shared behaviour that `nginx` cannot run — worker mode, build mode, a wrapped runtime CLI — runs on one runtime build that documents it.
4. The coverage ledger is the only test that reads the repository sources. Every other contract treats the image as a black box.

What never belongs here: a recorded expectation file of any format, `node_modules` or a lockfile, an update or re-record command.

## 4. Writing a contract

A contract is one test file that proves one documented behaviour. It declares inputs, runs the container, and asserts what a consumer can observe. Three kinds:

| Kind | Directory | Proves |
|---|---|---|
| Baseline | `contracts/baseline/` | The documented boot promises of one build — one per build. |
| Migration | `contracts/migrations/` | The compatibility promise of one `legacy.d` layer, migration guide, or breaking-change note. |
| Feature | `contracts/features/` | One documented behaviour of the shared runtime or of one image. |

Write the contract from the documentation: [`../docs/common.md`](../docs/common.md), the per-image docs, [`../docs/suggested-setup-and-usage.md`](../docs/suggested-setup-and-usage.md), the migration guides, and the breaking-change notes. Read the source only to find names the documentation does not state — a variable name, a literal phrase. A behaviour without a documentation statement gets no contract.

The header is an interface, and the runner reads it as text:

```text
// Builds: nginx                        ← the first line of the file; the runner's selection source
// Spec: docs/common.md › "Environment Files"      (or: // Guide: docs/migration/<name>.md)
// Tests: <exact test name>             ← one line per test, the exact string literal of test()
```

A test that targets a build starts with exactly these two lines and returns when the result is `null`:

```js
const image = targetOrSkip(t, 'nginx');
if (image === null) return;
```

When the run selected other builds only, the test is skipped with `build not selected: <build>` instead of failing.

The warning set: `assertWarningSet(log, phrases)` from [`lib/boot-log.mjs`](lib/boot-log.mjs) asserts a bijection between the classified lines of the boot log and the expected phrases. A line is classified when it contains one of the markers `Warning`, `WARNING`, `Error`, `ERROR`, or `deprecated` as a whole word. Phrases are stable literal substrings — never complete lines, never regular expressions with unstable parts. A contract that expects no warnings passes `[]`. A migration contract asserts the phrases its guide promises; most guides print a `Migration guide: <url>` line — that line carries no marker, so a contract asserts it with a plain substring assertion outside the warning set.

Failure design: an assertion message states the contract, the expected value, and the actual value. The runner prints one re-run command per failure. The suite never retries.

Skips: a test with a known intermittent failure is skipped with a reason and a date. Skips never fail the run and are listed in the summary. A skip older than one quarter of a year is reviewed at the next suite change: fix it, delete it, or re-date it.

Migration contracts register in the coverage ledger: add one entry per source file (the layer file, the guide, the note) to [`contracts/migrations/registry.mjs`](contracts/migrations/registry.mjs) with the fields `source`, `kind`, `contract`, and `test`. The ledger ([`coverage-ledger.test.mjs`](contracts/migrations/coverage-ledger.test.mjs)) fails when a layer, guide, or note has no contract, or when the mapped test name is not declared in the contract's `// Tests:` header. A layer cannot land without its contract.

Full rules: [`../ideas/test-refactor/plan/04-03-contracts.md`](../ideas/test-refactor/plan/04-03-contracts.md). Copyable examples: [`../ideas/test-refactor/plan/04-03-contracts.example.md`](../ideas/test-refactor/plan/04-03-contracts.example.md); real ones: [`contracts/baseline/baseline-nginx.test.mjs`](contracts/baseline/baseline-nginx.test.mjs) and [`contracts/migrations/2026-12-17-python-nginx-without-compiler.test.mjs`](contracts/migrations/2026-12-17-python-nginx-without-compiler.test.mjs).

## 5. Writing a unit test

A unit test calls functions of the shipped bash files directly, inside the image. It never boots the container and never talks to Docker. bats comes from the official pinned image — never installed on the host, never vendored into the repository, never downloaded at test time.

The runner builds one throwaway image per build (`nl-test-unit/<build>:<label>`, `FROM` the image under test plus the pinned bats) and runs each bats file in it with the image command and entrypoint replaced. That is part of a build's run; there is no separate flag.

One bats file per subject library, named after it: [`unit/default-var.bats`](unit/default-var.bats) tests `util.d/default-var.sh`. The header order is fixed:

```bash
# shellcheck shell=bash disable=SC1091,SC2030,SC2031
# tests/unit/default-var.bats
# Subject: src/_common/v1/container/entrypoint/util.d/default-var.sh
# Builds: nginx         ← only when the file applies to some builds only
```

Rules (full list in [`../ideas/test-refactor/plan/04-06-unit-tier.md`](../ideas/test-refactor/plan/04-06-unit-tier.md)):

- `setup()` sources the subject file, and the sibling libraries its documented functions call.
- Every test starts with a clean variable state; state that a function writes to disk goes into a temporary directory that `setup()` creates and `teardown()` removes.
- A function whose effect is an export or a mutation is called directly, never through `run` — the subshell of `run` would lose the effect.
- A unit test never talks to Docker, never boots, never waits.

The wrapper-bash constraint: bats runs before any boot, so the wrapper bash sources nothing — `/container/work/container-vars.sh` does not exist. This is a constraint, not a mechanism: a unit test must not create that file. If a test genuinely needs the pristine interpreter, it is `/bin/_bash`; nothing currently needs it.

A bats file whose subject does not exist in the image skips itself with `subject not in image: <path>` — a normal skip, and a meaningful one for a downstream image (section 8).

Files that only make sense mid-boot (steps, orchestrators) get no unit test; their behaviour is contract territory. A library file with no testable pure function gets no bats file.

Example: [`unit/default-var.bats`](unit/default-var.bats); a copyable one in [`../ideas/test-refactor/plan/04-06-unit-tier.example.md`](../ideas/test-refactor/plan/04-06-unit-tier.example.md).

## 6. Compare mode and discovery diff

The contracts answer "does the documented behaviour still hold?". The compare mode answers "what exactly changed between two images?". It is a human tool, not a gate, and it writes nothing into the repository.

```sh
node tests/tools/compare-images.mjs <old> <new> [--only <pattern>]...
```

Each side is `<build>=<reference>`, or a bare reference whose repository path names a build (for example `nl-test/nginx:local`). It runs the suite twice — labels `cmpold` and `cmpnew`, unit tier included — and prints, in this order: regressions (pass on old, fail on new), repairs (fail on old, pass on new), unrelated failures (fail on both), warning differences, the discovery diff, and at the end the contracts that could not be compared. Regressions are reported, never enforced. Exit codes: `0` when both runs completed, `2` on a usage error or when a side could not run.

```sh
node tests/tools/compare-images.mjs nl-test/nginx:old nl-test/nginx:local
node tests/tools/compare-images.mjs nginx=neunerlei/nginx:latest nginx=my-project:under-test
```

The discovery diff describes two images without running any contract: the image configuration (`docker inspect`), the file list with mode and owner, the rendered nginx configuration (`nginx -T` inside a booted container), and the rendered supervisord configuration. It describes; it does not assert — values the images do not own are printed too.

Details: [`../ideas/test-refactor/plan/04-08-compare-and-discovery.md`](../ideas/test-refactor/plan/04-08-compare-and-discovery.md).

## 7. Stable surfaces

Everything listed here is a stable surface. **A change to one of them updates this file in the same change.** That is the house rule of the repository applied to the suite: image behaviour changes update the docs and the skill together ([`../skills/neunerlei-docker-images/SKILL.md`](../skills/neunerlei-docker-images/SKILL.md)); suite surface changes update this file, and the Testing section of [`../docs/contributing.md`](../docs/contributing.md) changes together with it.

| Surface | Where it lives |
|---|---|
| The command surface — the options and exit codes of section 2 | [`run.mjs`](run.mjs) |
| The layout and naming — section 3; contract files end in `.test.mjs`, a migration contract file is named after its guide or layer, a bats file is named after its subject library, `// Builds:` is the first line of a contract | the `tests/` tree |
| The label and tag namespace — every Docker resource carries the label `nl-test.suite=<label>` or a name starting with `nl-test-`; tags `nl-test/<build>:<label>`, `nl-test-unit/<build>:<label>`, `nl-test-consumer/<slug>:<label>`; the suite never creates a `neunerlei/` tag and never pushes | [`lib/builds.mjs`](lib/builds.mjs), [`lib/containers.mjs`](lib/containers.mjs) |
| The helper surface — contracts import only from `tests/lib/`, `node:test`, and `node:assert/strict`; the coverage ledger additionally imports `node:fs`, `node:path`, `node:url`, and its registry; the table below | [`lib/`](lib/builds.mjs) |
| The contract anatomy as an interface — section 4; at run time the runner compares the declared test names with the tests that ran, and a mismatch fails the contract file | [`run.mjs`](run.mjs) |

Helper modules and their exports:

| Module | Exports |
|---|---|
| [`lib/builds.mjs`](lib/builds.mjs) | `BUILDS`, `resolveBuild(name)`, `resolveTarget(build)`, `targetOrSkip(t, build)`, `selectedBuilds()`, `BuildNotSelected` |
| [`lib/image-build.mjs`](lib/image-build.mjs) | `buildImage(build, {label})`, `buildUnitImage(build, {label, base})`, `buildConsumerImage({base, dockerfile, slug, label})` |
| [`lib/containers.mjs`](lib/containers.mjs) | `startDetached({image, name, cmd?, env?, custom?, network?, mounts?, readOnly?, dns?})`, `runAttached({image, name, cmd, env?, custom?, network?, mounts?, readOnly?, dns?})`, `exec(handle, cmd, options)`, `stateOf(handle)`, `stop(handle, {timeoutSeconds?})`, `createNetwork(slug)`, `remove(handle)`, `removeLeftovers(label)` |
| [`lib/boot.mjs`](lib/boot.mjs) | `waitUntilReady(container, {http?})`, `envOf(container, name)`, `renderedNginxConfig(container)` |
| [`lib/wait.mjs`](lib/wait.mjs) | `pollUntil(tryFn, {deadlineMs, intervalMs?})` |
| [`lib/boot-log.mjs`](lib/boot-log.mjs) | `bootLog(handle)`, `warningLines(log)`, `assertWarningSet(log, phrases)` |
| [`lib/consumer-setup.mjs`](lib/consumer-setup.mjs) | `createConsumerSetup({files, env})` |

Everything not listed here is free to change: the number of contracts, helper internals, CI job details, the discovery diff format, and helper error messages.

## 8. Testing against a downstream project

The suite's inputs are the suite's own builds. To test the images as a real downstream project sees them, build that project's image from its Dockerfile and point the suite at it. The procedure is prose with commands; it ships no fixtures.

1. Build the project's image as the project does:

   ```sh
   docker build -t my-project:under-test .
   ```

2. Run the suite against it. `--image <build>=<reference>` uses the given reference as the image under test for that build and does not build that build; each given build must be selected, so restrict the run with `--build`:

   ```sh
   node tests/run.mjs --build nginx --image nginx=my-project:under-test
   ```

   Restrict the run to the behaviours you care about with `--only`:

   ```sh
   node tests/run.mjs --build nginx --image nginx=my-project:under-test --only proxy-routing
   ```

   `--source-image <ref>` is not this option: it changes the base image of the suite's own build (the `SOURCE_IMAGE` build argument) and cannot test a downstream image.

3. Read the result. The unit tier runs too — the throwaway image is built from the given reference — and a unit file whose subject is not in the image skips with `subject not in image: <path>`; for a downstream derivative that is a meaningful result, not an error. A contract that fails shows a real difference between the project's image and the documented behaviour; investigate before changing anything.

4. Read the differences with the compare mode (section 6):

   ```sh
   node tests/tools/compare-images.mjs nginx=neunerlei/nginx:latest nginx=my-project:under-test
   ```

   The report lists the regressions, repairs, warning differences, and the discovery diff between the published image and the project's image.

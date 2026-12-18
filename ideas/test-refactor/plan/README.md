# Docker Images Test Suite — Implementation Plan

> Status: **Decided / Ready for implementation** — open questions are marked with `[?]` and live in [`07-open-questions.md`](07-open-questions.md).
>
> This plan is the implementation source. It is self-contained: an implementing
> agent does **not** need the design conversation to implement the work.

## Purpose and boundary

The repository ships four rolling Docker images: `neunerlei/nginx`, `neunerlei/php-nginx`, `neunerlei/node-nginx` and `neunerlei/python-nginx`. A shared bash runtime in `src/_common/v1/` configures each container at boot. Rolling tags hand every change to every consumer without an opt-in.

The new suite must prove, for every change: it worked before, it works still, and it shows a warning now. The suite tests only what a consumer can observe: the container boot, the rendered configuration, the HTTP surface, and the documented warnings. The suite does not test the publish pipeline. It does not gate publishing. Work outside this boundary is listed under "Deferred and tracked work".

The suite lives under `tests/` at the repository root. The plan lives in `ideas/test-refactor/plan/`.

## Source material

These files are historical references. The decisions and reasons are copied into this plan, so implementation does not depend on reading them.

| Reference | Use |
|---|---|
| Maintainer decision record for this plan | Goals, lessons, decisions D1–D22, phases. Copied into this plan. |
| `docs/common.md` | Shared behaviour specification. Source for feature contracts. |
| `docs/nginx.md`, `docs/node-nginx.md`, `docs/python-nginx.md`, `docs/php-nginx.md` | Per-image specification. Source for feature contracts. |
| `docs/migration/`, `docs/breaking-changes/` | Specification for every migration contract. |
| `docs/suggested-setup-and-usage.md` | The consumer setups the suite imitates. |
| `docs/contributing.md` | Environment pipeline, legacy layer rules, Testing section target. |
| `README.md`, `.github/workflows/build-engine.yml`, `.github/actions/setup-release-environment` | Release build reference for build parity. |

## Non-negotiable principles

1. The documentation is the specification. A contract is written from the docs, never from the source logic.
2. No recorded output. Every expectation is code. The suite has no update command.
3. The suite asserts only what the images own. It never compares an upstream version, a package list, or a checksum.
4. Each fact once. A shared behaviour has one contract, on the reference image.
5. Deterministic inputs. No output scrubbing, no normalizer, no exception list.
6. Live boots and attached runs. Streams stay separate.
7. The warning set is part of a contract. Warnings match stable literal phrases.
8. A failure names the contract, the expected value, the actual value, and one re-run command.
9. A skip carries a reason and a date. The suite never retries a test.
10. Build parity. The suite builds with the same build as the release tooling.
11. Every wait is a poll with a deadline. No fixed sleep, no wall-clock assertion.
12. Clean room. Implementers do not read the former test suite.

## Document index

| File | Contents |
|---|---|
| [`01-goal.md`](01-goal.md) | Goal, current problems, success criteria |
| [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md) | What the suite promises; the stable surfaces |
| [`04-01-suite-layout.md`](04-01-suite-layout.md) | Directory tree; what belongs where |
| [`04-02-build-and-environment.md`](04-02-build-and-environment.md) | Builds, tags, hermetic inputs, lifecycle, waiting |
| [`04-03-contracts.md`](04-03-contracts.md) | Contract anatomy, kinds, warning set, failure design |
| [`04-03-contracts.example.md`](04-03-contracts.example.md) | Copyable contract examples |
| [`04-04-migration-contracts.md`](04-04-migration-contracts.md) | One section per layer and per note |
| [`04-05-feature-coverage.md`](04-05-feature-coverage.md) | Behaviour coverage table by area |
| [`04-06-unit-tier.md`](04-06-unit-tier.md) | In-image bash unit tests |
| [`04-06-unit-tier.example.md`](04-06-unit-tier.example.md) | Copyable unit test example |
| [`04-07-ci.md`](04-07-ci.md) | Workflow, matrix, caching, lint |
| [`04-08-compare-and-discovery.md`](04-08-compare-and-discovery.md) | Compare mode and discovery diff |
| [`04-09-documentation.md`](04-09-documentation.md) | `tests/README.md`, contributing, skill pointer |
| [`06-implementation-phases.md`](06-implementation-phases.md) | Ordered phases and acceptance tests |
| [`07-open-questions.md`](07-open-questions.md) | Open questions, limitations, sealed decisions |

## Prior art and rejected alternatives

| Alternative | Reason for rejection |
|---|---|
| Whole-state recorded expectations as a gate | It detects change, not a defect. One feature changed 171 of 2,080 recorded files. The update command removes the assertion. |
| An update command for expectations | A test whose expectation is rewritten when it fails asserts nothing. |
| Output normalization with a growing exception list | Upstream-owned values turned red without a repository change. The suite makes inputs deterministic instead. |
| Capturing upstream-owned values | Package checksums and upstream environment variables are not owned by the images. |
| Bind mounts of checkout files into a container whose entrypoint chowns them | The chown changed the checkout itself. Files enter containers as a copy. |
| A host-side runner in bash with bats | Harness defects in bash cost several rounds. The maintainer decided on Node.js. |
| A host-side runner in Python with pytest | Adds a runtime the repository does not use on the host. |
| bats vendored into the repository, or downloaded at test time | The official `bats/bats` image is the source. |
| Two capture modes as gates (static probe run, live run) | They doubled the cells. A behaviour contract boots the container. |
| Fixed sleeps and time assertions | Results depended on the machine. Every wait is a poll with a deadline. |
| Automatic retry of a failed test | It hides intermittent failures. |
| Test hooks in the product code | The suite observes only what a consumer can observe. |
| A parallel golden tier in addition to the contracts | The discovery diff replaces it. |

## Deferred and tracked work

| Item | Status |
|---|---|
| php-nginx build from `src/php-nginx/8.2` | Deferred. `[?]` OQ3 in [`07-open-questions.md`](07-open-questions.md). |
| All other published tags; the legacy images under `src/php/` | Out of scope. |
| Architectures other than `linux/amd64` | Out of scope. |
| Gating the publish pipeline | Out of scope. `.github/workflows/build-engine.yml` is not changed. |
| A per-commit image tag | Out of scope. The label is `local` or the CI run id. |
| The delivery-model change (runtime as a versioned artifact) | Out of scope. |
| Real downstream project repositories as test inputs | Replaced by a documented manual procedure. |
| shellcheck as a gate for `src/` | Report-only now. `[?]` OQ1 in [`07-open-questions.md`](07-open-questions.md). |
| CI caching tasks | Blocked by the runtime measurement. `[?]` OQ2 in [`07-open-questions.md`](07-open-questions.md). |
| Behaviours found by the phase 5 review | Become contracts only when the documentation states them. |
| Six actionlint findings in five publish workflows (the `latest-tag` input typing) | The maintainer fixes them; then the report-only actionlint step of the test workflow becomes a gate. |
| Product fixes of 2026-12-18 (D24, D26, D27, D29, D30) and documentation fixes (D25, D28, D31) | In progress on this branch; the contracts are aligned with each decision. |

## Terminology

| Term | Meaning |
|---|---|
| Build | One of the four builds under test: `nginx`, `node-nginx`, `python-nginx`, `php-nginx`. |
| Image under test | The image the suite built for one build. Tag `nl-test/<build>:<label>`. |
| Contract | One test file that proves one documented behaviour. |
| Consumer setup | The declared inputs for one container run: environment variables, files, and the command. |
| Consumer image | A consumer setup in image form: a small Dockerfile that derives from the image under test. |
| Baseline contract | The minimal boot contract of one build. |
| Migration contract | The contract for one `legacy.d` layer, migration guide, or breaking-change note. |
| Feature contract | The contract for one documented behaviour of the images. |
| Warning set | The set of lines in a boot log that warn or fail, matched by stable literal phrases. |
| Unit test | An in-image bats test that calls functions of the shipped files. |
| Throwaway image | A bats-equipped derivative of the image under test. Unit tests run inside it. |
| Compare mode | A run of every contract against two image references, with a difference report. |
| Discovery diff | The printed difference of two images: configuration, files, nginx and supervisord configuration. |
| Reference image | The `nginx` build. Shared-behaviour contracts run on it. |
| Coverage ledger | The static test that maps every layer, guide, and note to its contract. |
| Ledger registry | The file `tests/contracts/migrations/registry.mjs` that the ledger reads. |

## Implementation order

Work proceeds through the phases of [`06-implementation-phases.md`](06-implementation-phases.md), in this order:

1. Phase 1 — foundations: helpers, CLI, four baseline contracts, ledger (report-only), lint, CI, runtime measurement.
2. Phase 2 — two parallel sub-phases: 2a, one migration contract per guide; 2b, the unit tier.
3. Phase 3 — feature contracts by area, in parallel sub-phases with disjoint files.
4. Phase 4 — compare mode and discovery diff.
5. Phase 5 — documentation and the reviewer coverage check.
6. Phase 6 — close.

Verification commands, run from the repository root:

```sh
node tests/run.mjs --list                # prints every contract and its builds
node tests/run.mjs                       # builds all four images, then runs everything
node tests/run.mjs --build nginx         # restricts the run to one build
node tests/run.mjs --no-build            # reuses the existing nl-test/* tags
node tests/run.mjs --build nginx --keep --only 2026-11-16-proxy-snippet-include-pattern
```

Exit codes: `0` all selected contracts pass, `1` at least one failed, `2` setup error. The CI workflow of [`04-07-ci.md`](04-07-ci.md) runs the same commands; lint is part of it. `node tests/run.mjs` twice in a row, with no manual step between the runs, is the check for S6.

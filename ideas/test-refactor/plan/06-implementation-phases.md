# 6. Implementation Phases

Task tables use four columns: the dotted id, the task in imperative form, its dependencies (existing ids only), and notes. Sub-phases that touch disjoint files can run in parallel; the tables mark them.

## Phase 1 — Foundations

> **Status (2026-12-18):** Tasks 1.1.1 to 1.2.5 and 1.3.1 are done. Task 1.3.2 is written and validated locally; its CI-side half is open until the maintainer pushes the branch. Tasks 1.3.3 and 1.3.4 are done locally; the CI-side half completes when the maintainer pushes the branch. Task 1.3.5 waits for `[?]` OQ2.

> **Goal:** One green baseline contract per build, in CI, with a measured runtime.

### Phase 1.1 — CLI and helpers

| # | Task | Dependencies | Notes |
|---|---|---|---|
| 1.1.1 | Create `tests/package.json` with `"type": "module"` and scripts only; no dependencies, no lockfile | — | Node 22+ on the host; Node 24 in CI |
| 1.1.2 | Implement `tests/lib/builds.mjs` with the builds table, `resolveBuild`, `resolveTarget`, `targetOrSkip`, `selectedBuilds`, and `BuildNotSelected` | 1.1.1 | The table is the one in [`04-02-build-and-environment.md`](04-02-build-and-environment.md) |
| 1.1.3 | Implement `tests/lib/image-build.mjs` with `buildImage`, `buildConsumerImage`, and release parity | 1.1.2 | Named contexts, `SOURCE_IMAGE`, platform, `nl-test/` tags; never push |
| 1.1.4 | Implement `tests/lib/containers.mjs` with `startDetached`, `runAttached`, `exec`, `remove`, `removeLeftovers` | 1.1.2 | `exec` always uses `-i`; streams stay separate; registration for per-test cleanup; namespace per [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md) |
| 1.1.5 | Implement `tests/lib/wait.mjs` with `pollUntil` | 1.1.1 | Deadline plus interval; recorded last error; no sleep |
| 1.1.6 | Implement `tests/lib/boot-log.mjs` with `bootLog`, `warningLines`, `assertWarningSet` | 1.1.4 | Demultiplexed streams; the marker set of [`04-03-contracts.md`](04-03-contracts.md); phrase bijection |
| 1.1.7 | Implement `tests/lib/consumer-setup.mjs` with `createConsumerSetup` | — | Files into a temp dir outside the checkout; copy-in, never a bind mount |
| 1.1.8 | Implement `tests/run.mjs` with `--build`, `--no-build`, `--image`, `--only`, `--source-image`, `--keep`, `--list`, `--parallel`; exit codes; leftover sweep; per-test cleanup; failure output with the re-run command | 1.1.2, 1.1.3, 1.1.4, 1.1.5, 1.1.6, 1.1.7 | The command surface of [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md); the runner builds before it runs; the runner spawns one `node --test --test-reporter=tap` child per contract file and owns the summary and the exit codes |

### Phase 1.2 — Baseline contracts and coverage ledger

| # | Task | Dependencies | Notes |
|---|---|---|---|
| 1.2.1 | Write `contracts/baseline/baseline-nginx.test.mjs` | 1.1.3, 1.1.4, 1.1.5, 1.1.6 | The five boot promises of [`04-03-contracts.md`](04-03-contracts.md) |
| 1.2.2 | Write `contracts/baseline/baseline-node-nginx.test.mjs` | 1.1.3, 1.1.4, 1.1.5, 1.1.6 | Same promises |
| 1.2.3 | Write `contracts/baseline/baseline-python-nginx.test.mjs` | 1.1.3, 1.1.4, 1.1.5, 1.1.6 | Same promises |
| 1.2.4 | Write `contracts/baseline/baseline-php-nginx.test.mjs` | 1.1.3, 1.1.4, 1.1.5, 1.1.6 | Same promises |
| 1.2.5 | Write `contracts/migrations/registry.mjs` (skeleton) and `contracts/migrations/coverage-ledger.test.mjs`, report-only | 1.1.8 | The ledger rules of [`04-03-contracts.md`](04-03-contracts.md); it lists missing mappings without failing |

### Phase 1.3 — CI and measurement

| # | Task | Dependencies | Notes |
|---|---|---|---|
| 1.3.1 | Write the `lint` job: shellcheck and actionlint from pinned images; gate `tests/` and `.github/workflows/tests.yml`; report-only for `src/` and the other workflow files | 1.1.8 | The table in [`04-07-ci.md`](04-07-ci.md); the two image pins recorded in the workflow. Done; the workflow records the `src/` measurement in a comment |
| 1.3.2 | Write `.github/workflows/tests.yml`: triggers, per-build matrix, Docker Hub login, Node setup, `NL_TEST_LABEL` | 1.2.1, 1.2.2, 1.2.3, 1.2.4, 1.2.5, 1.3.1 | Per [`04-07-ci.md`](04-07-ci.md); `build-engine.yml` is not touched. The CI-side half completes when the maintainer pushes the branch; local validation is actionlint plus the same commands run locally |
| 1.3.3 | Measure the runtime per build on a GitHub-hosted runner and record the numbers in [`07-open-questions.md`](07-open-questions.md) | 1.3.2 | Answers `[?]` OQ2; S7 target: at most 10 minutes per build. The local half is done and recorded in OQ2 of [`07-open-questions.md`](07-open-questions.md): 71 s wall-clock per full run, twice in a row, on 2026-12-18. The CI-side half completes when the maintainer pushes the branch; local validation is actionlint plus the same commands run locally |
| 1.3.4 | Run the full suite twice in a row, locally and in CI, with no manual step between the runs | 1.3.2 | Proves S6. The CI-side half completes when the maintainer pushes the branch; local validation is actionlint plus the same commands run locally |
| 1.3.5 | Add Docker layer caching to the workflow jobs: per-build weekly scope, `cache-to` only on `main` | 1.3.3 | `[?]` OQ2 decides whether this task is needed at all |

**Acceptance:** `node tests/run.mjs --list` prints the four baselines and the ledger. The full suite passes twice in a row locally and in CI. The lint job is green. The runtime numbers are recorded in [`07-open-questions.md`](07-open-questions.md).

## Phase 2 — Migrations and unit tier

> **Status (2026-12-18):** Tasks 2a.0 to 2a.11 and 2b.1 to 2b.11 are implemented; the CI-side run is open until the maintainer pushes the branch.

Two sub-phases; they touch disjoint files and can run in parallel.

### Phase 2a — Migration contracts

Every task writes one contract file per [`04-04-migration-contracts.md`](04-04-migration-contracts.md) and registers it.

| # | Task | Dependencies | Notes |
|---|---|---|---|
| 2a.0 | Implement the `mounts` field in `tests/lib/containers.mjs`: bind mounts of suite-created directories, volumes with the suite label, the rejection of checkout sources | 1.1.4 | The signatures of [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md) |
| 2a.1 | Write `2026-02-05-migrate-to-centralized-container-dir.test.mjs` | 2a.0, 1.1.7, 1.2.1 | Bind mount of a suite-created directory at a legacy path; abort phrases of 04-04 |
| 2a.2 | Write `2026-11-12-build-mode-marker-and-variables.test.mjs` | 1.1.3, 1.2.2 | Three consumer-image variants; refuse-to-boot, `--allow-boot`, legacy warning |
| 2a.3 | Write `2026-11-12-exact-command-arguments.test.mjs` | 1.1.4, 1.2.1 | Attached runs; argv boundaries; fallback warning |
| 2a.4 | Write `2026-11-12-www-data-home-directory.test.mjs` | 1.1.7, 1.2.1 | Dotfile copy-in at `/var/www`; bridge warning; reset exemption |
| 2a.5 | Write `2026-11-16-proxy-snippet-include-pattern.test.mjs` | 1.1.7, 1.2.1 | Bridge, overlap, strict mode; dead upstream |
| 2a.6 | Write `2026-11-17-environment-pipeline.test.mjs` | 1.1.3, 1.1.7, 1.2.2 | Consumer images shipping `015-image-vars.sh` and `017-custom-env.sh` |
| 2a.7 | Write `2026-12-17-python-nginx-without-compiler.test.mjs` | 1.1.3, 1.2.3 | Consumer image compiles one C file offline; boot warning |
| 2a.8 | Write `2026-12-16-apt-install-without-recommends.test.mjs` | 1.2.1, 1.2.2, 1.2.3, 1.2.4 | One sub-case per build; `command -v` checks |
| 2a.9 | Write `2026-12-16-node-nginx-slim-base.test.mjs` | 1.2.2 | The absent list and the keep list of 04-04 |
| 2a.10 | Write `2026-12-16-php-nginx-without-webp-tools.test.mjs` | 1.2.4 | Nine absent tools; `imagewebp` present |
| 2a.11 | Complete the registry for all ten contracts; turn the ledger into a gate | 1.2.5, 2a.1, 2a.2, 2a.3, 2a.4, 2a.5, 2a.6, 2a.7, 2a.8, 2a.9, 2a.10 | Proves S4 |

**Acceptance:** `node tests/run.mjs --only migrations` is green on all four builds, because five migration contracts are bound to node-nginx, python-nginx, or php-nginx. Removing one registry entry makes the ledger red; restoring it makes it green.

### Phase 2b — Unit tier

| # | Task | Dependencies | Notes |
|---|---|---|---|
| 2b.1 | Implement `buildUnitImage` in `tests/lib/image-build.mjs`: the throwaway image with the pinned bats copy | 1.1.2, 1.1.3 | The pin and the recipe of [`04-06-unit-tier.md`](04-06-unit-tier.md) |
| 2b.2 | Fix the unit test convention: bats file shape, isolation rules, subject table | 2b.1 | One bats file per subject library; no Docker, no boot |
| 2b.3 | Write the unit tests for `util.d/` | 2b.2 | `default-var`, `mask-var`, `validate-worker-lifetime`, basic-auth validation, file filters, template rendering |
| 2b.4 | Write the unit tests for the pure functions in `legacy.d/` | 2b.2 | Command fallback split, bridge link logic, include-pattern matcher |
| 2b.5 | Write the unit tests for `common-env.sh` (`derive_common_env`) | 2b.2 | `setup()` provides `entrypoint_dir` |
| 2b.6 | Write the unit tests for the `image_env_*` functions of `src/nginx/1.29` | 2b.2 | Defaults, features, validate |
| 2b.7 | Write the unit tests for the `image_env_*` functions of `src/node-nginx/24` | 2b.2 | Includes the web-command probe |
| 2b.8 | Write the unit tests for the `image_env_*` functions of `src/python-nginx/3.13` | 2b.2 | Includes the gunicorn defaults |
| 2b.9 | Write the unit tests for the `image_env_*` functions of `src/php-nginx/_common` | 2b.2 | Includes the `PHP_PROD_DEBUG` branch |
| 2b.10 | Confirm the wrapper-bash constraint for every unit test; record the result in [`07-open-questions.md`](07-open-questions.md) | 2b.3, 2b.4, 2b.5, 2b.6, 2b.7, 2b.8, 2b.9 | The constraint is resolved in [`07-open-questions.md`](07-open-questions.md); this task verifies it for every unit test. `/bin/_bash` is the fallback |
| 2b.11 | Add the unit tier to the CI job of each build | 1.3.2, 2b.3, 2b.4, 2b.5, 2b.6, 2b.7, 2b.8, 2b.9 | Runs inside the same job, before the contracts |

**Acceptance:** `node tests/run.mjs --build php-nginx` runs its unit tier first, then its contracts. `command -v bats` fails on the host. The wrapper-bash constraint has a recorded answer in [`07-open-questions.md`](07-open-questions.md).

## Phase 3 — Feature contracts by area

> **Status (2026-12-18):** Tasks 3.1.1 to 3.11.2 are done; the 40 contract files are committed. An independent review approved them with findings, and the findings are applied. The CI-side run is open until the maintainer pushes the branch.

Eleven sub-phases. Their files are disjoint, so the sub-phases can run in parallel. Every task writes the contract file named in the row of [`04-05-feature-coverage.md`](04-05-feature-coverage.md), from the documentation pointer in that row.

| # | Task | Dependencies | Notes |
|---|---|---|---|
| 3.1.1 | Write `features/common/dev-scaffolding.test.mjs` | 1.1.8, 1.2.1 | Area 3.1 |
| 3.1.2 | Write `features/common/reload-supervisor.test.mjs` | 1.1.8, 1.2.1 | Area 3.1 |
| 3.1.3 | Write `features/common/fatal-exit.test.mjs` | 1.1.8, 1.2.1 | Area 3.1; exit code 70; shared behaviour, therefore on the reference image |
| 3.2.1 | Write `features/common/env-files.test.mjs` | 1.1.8, 1.2.1 | Area 3.2; the six documented env-file behaviours |
| 3.2.2 | Write `features/common/derived-vars.test.mjs` | 1.1.8, 1.2.1 | Area 3.2 |
| 3.2.3 | Write `features/node-nginx/env-derivation.test.mjs` | 1.1.8, 1.2.2 | Area 3.2 |
| 3.2.4 | Write `features/python-nginx/env-derivation.test.mjs` | 1.1.8, 1.2.3 | Area 3.2 |
| 3.2.5 | Write `features/php-nginx/env-derivation.test.mjs` | 1.1.8, 1.2.4 | Area 3.2 |
| 3.2.6 | Write `features/node-nginx/env-files-mode.test.mjs` | 1.1.8, 1.2.2 | Area 3.2 |
| 3.2.7 | Write `features/php-nginx/env-files-upload.test.mjs` | 1.1.8, 1.2.4 | Area 3.2 |
| 3.2.8 | Write `features/php-nginx/php-ini.test.mjs` | 1.1.8, 1.2.4 | Area 3.2 |
| 3.3.1 | Write `features/nginx/proxy-routing.test.mjs` | 1.1.8, 1.2.1 | Area 3.3; in-container backend and dead upstream |
| 3.3.2 | Write `features/nginx/proxy-snippets.test.mjs` | 1.1.8, 1.2.1 | Area 3.3; dotted pattern and key boundary |
| 3.3.3 | Write `features/nginx/proxy-command-backends.test.mjs` | 1.1.8, 1.2.1 | Area 3.3; supervisor semantics and the four aborts |
| 3.3.4 | Write `features/nginx/static-mode.test.mjs` | 1.1.8, 1.2.1 | Area 3.3 |
| 3.4.1 | Write `features/common/basic-auth.test.mjs` | 1.1.8, 1.2.1 | Area 3.4; includes the boot aborts |
| 3.4.2 | Write `features/nginx/proxy-basic-auth.test.mjs` | 1.1.8, 1.2.1 | Area 3.4 |
| 3.4.3 | Write `features/php-nginx/fpm-ping.test.mjs` | 1.1.8, 1.2.4 | Area 3.4; outside-probe promise is an accepted limitation |
| 3.5.1 | Write `features/common/templating.test.mjs` | 1.1.8, 1.2.1 | Area 3.5 |
| 3.5.2 | Write `features/common/filename-markers.test.mjs` | 1.1.8, 1.2.1 | Area 3.5 |
| 3.5.3 | Write `features/common/error-pages.test.mjs` | 1.1.8, 1.2.1 | Area 3.5 |
| 3.5.4 | Write `features/common/template-override.test.mjs` | 1.1.8, 1.2.1 | Area 3.5 |
| 3.6.1 | Write `features/common/user-owned-dirs.test.mjs` | 1.1.8, 1.2.1 | Area 3.6 |
| 3.6.2 | Write `features/common/puid-pgid.test.mjs` | 1.1.8, 1.2.1 | Area 3.6; includes the read-only abort and the 33/33 exception |
| 3.6.3 | Write `features/common/read-only-filesystem.test.mjs` | 1.1.8, 1.2.1 | Area 3.6; includes the reset and home-survival checks |
| 3.7.1 | Write `features/node-nginx/worker-mode.test.mjs` | 1.1.8, 1.2.2 | Area 3.7 |
| 3.7.2 | Write `features/node-nginx/worker-lifetime.test.mjs` | 3.7.1 | Area 3.7; the resolved OQ5 design: smallest budget, poll for a process-id change |
| 3.7.3 | Write `features/common/limit-worker-lifetime.test.mjs` | 1.1.8, 1.2.1 | Area 3.7; exec pass-through with `--lifetime 0` |
| 3.7.4 | Write `features/python-nginx/gunicorn-stop-wait.test.mjs` | 1.1.8, 1.2.3 | Area 3.7 |
| 3.8.1 | Write `features/common/tls-direct.test.mjs` | 1.1.8, 1.2.1 | Area 3.8; certs from the consumer setup; self-signed warning |
| 3.8.2 | Write `features/common/tls-gateway.test.mjs` | 1.1.8, 1.2.1 | Area 3.8 |
| 3.8.3 | Write `features/common/resolver.test.mjs` | 1.1.8, 1.2.1 | Area 3.8 |
| 3.9.1 | Write `features/node-nginx/build-mode-variables.test.mjs` | 1.1.3, 1.1.8, 1.2.2 | Area 3.9; consumer-image builds as the assertions |
| 3.9.2 | Write `features/nginx/build-mode-ignored.test.mjs` | 1.1.8, 1.2.1 | Area 3.9 |
| 3.10.1 | Write `features/common/bash-wrapper.test.mjs` | 1.1.8, 1.2.1 | Area 3.10 |
| 3.10.2 | Write `features/node-nginx/wrapped-cli.test.mjs` | 1.1.8, 1.2.2 | Area 3.10; includes the npm/pnpm www-data promise |
| 3.10.3 | Write `features/python-nginx/wrapped-cli.test.mjs` | 1.1.8, 1.2.3 | Area 3.10; includes the pip www-data promise |
| 3.10.4 | Write `features/php-nginx/wrapped-cli.test.mjs` | 1.1.8, 1.2.4 | Area 3.10; includes the composer www-data promise |
| 3.11.1 | Write `features/common/secret-isolation.test.mjs` | 1.1.8, 1.2.1 | Area 3.11; process environment and snapshot exclusion |
| 3.11.2 | Write `features/nginx/proxy-auth-header.test.mjs` | 1.1.8, 1.2.1 | Area 3.11 |

**Acceptance:** Every feature contract is green on its build. The S2 spot check passes: adding one file to an image changes zero test files. The S3 check passes: two patch tags of one base image, run through `--source-image`, with zero test-file changes and zero failures.

## Phase 4 — Compare mode and discovery diff

| # | Task | Dependencies | Notes |
|---|---|---|---|
| 4.1 | Implement the discovery collector in `tests/tools/compare-images.mjs`: image configuration, file list with mode and owner, nginx configuration, supervisord configuration | 1.1.4, 1.1.6 | The table in [`04-08-compare-and-discovery.md`](04-08-compare-and-discovery.md); stdout only |
| 4.2 | Implement the compare runner: every contract against two references, the four report sections, the warning comparison | 1.1.8, 4.1 | Report-only; exit codes per 04-08 |

**Acceptance:** A compare run over a synthetic pair prints the four report sections and the discovery diff. The pair is one image, and the same image with one consumer file changed. `git status` is clean afterwards.

## Phase 5 — Documentation and coverage check

> **Status (2026-12-19):** Tasks 5.1 to 5.4 are done. Tasks 5.5.1 to 5.5.12 are done (2026-12-19): 18 tests in 11 contract files, 3 of the files new. The coverage ledger stays green.

| # | Task | Dependencies | Notes |
|---|---|---|---|
| 5.1 | Write `tests/README.md` | 2a.11, 2b.11, 3.11.2, 4.2 | The contents list of [`04-09-documentation.md`](04-09-documentation.md) |
| 5.2 | Rewrite the Testing section of `docs/contributing.md` | 5.1 | Together with 5.3; the house rule |
| 5.3 | Update the suite pointer in `skills/neunerlei-docker-images/SKILL.md` to the new suite | 5.1 | The skill already carries an interim pointer line; change it together with 5.2 |
| 5.4 | A reviewer (not an implementer) compares the external copy of the former suite with the new contracts and lists behaviours without coverage | 5.1 | D21: only reviewers touch the external copy; the list goes into [`07-open-questions.md`](07-open-questions.md) |
| 5.5 | Turn the listed behaviours into contracts, but only where the documentation states them | 5.4, 5.5.1, 5.5.2, 5.5.3, 5.5.4, 5.5.5, 5.5.6, 5.5.7, 5.5.8, 5.5.9, 5.5.10, 5.5.11, 5.5.12 | D7; undocumented items stay listed, not tested |

**Acceptance:** The three documentation pieces exist and name the same commands and surfaces. The reviewer list exists in [`07-open-questions.md`](07-open-questions.md), and every documented item on it has a contract.

### Phase 5.5 — contracts from the coverage check

> **Goal:** The 16 documented behaviours of the coverage-check section in [`04-05-feature-coverage.md`](04-05-feature-coverage.md) get contract changes or new contract files.

| # | Task | Dependencies | Notes |
|---|---|---|---|
| 5.5.1 | Extend the three `env-derivation.test.mjs` files (node-nginx, python-nginx, php-nginx): an env-file `ENVIRONMENT=development` re-derives the runtime environment family | 1.1.8 | Coverage-check rows 1 |
| 5.5.2 | Extend `features/common/env-files.test.mjs`: env-file HTTPS rendering; a `*.env.sh` input reaches the derived variables | 1.1.8 | Coverage-check rows 2 and 4 |
| 5.5.3 | Extend `features/common/derived-vars.test.mjs`: the derived body size renders as `client_max_body_size` | 1.1.8 | Coverage-check row 3 |
| 5.5.4 | Extend `features/common/user-owned-dirs.test.mjs`: a custom serve root from an env file gets its ownership fixed | 1.1.8 | Coverage-check row 5 |
| 5.5.5 | Extend `features/common/filename-markers.test.mjs`: `feat-*` markers select env files | 1.1.8 | Coverage-check row 6 |
| 5.5.6 | Extend `features/common/resolver.test.mjs`: the resolver detection collects several nameservers in order | 1.1.8, 1.1.4 | Coverage-check row 7; needs `dns` in the container specs |
| 5.5.7 | Extend the build-mode migration contract: work-data changes survive boots after `--allow-boot`; repeated runs keep working; `--allow-boot` removes an earlier marker | 1.1.8, 1.1.3 | Coverage-check rows 8 and 9; consumer images |
| 5.5.8 | Extend `features/node-nginx/worker-lifetime.test.mjs`: jitter spread; `SIGKILL` after the stop wait; crash keeps its exit code, the recycling exit is `0` | 1.1.8 | Coverage-check rows 10 to 12 |
| 5.5.9 | Write `features/node-nginx/worker-stop.test.mjs`: a graceful `docker stop` reaches a managed worker inside the grace period | 1.1.8, 1.1.4 | Coverage-check row 13; new contract; needs `stop` in `tests/lib/containers.mjs` |
| 5.5.10 | Extend `features/nginx/proxy-command-backends.test.mjs`: an explicit `PROXY_<KEY>_STOP_WAIT_SECS` renders as the program's `stopwaitsecs`, default `10` | 1.1.8 | Coverage-check row 14 |
| 5.5.11 | Write `features/php-nginx/fpm-home.test.mjs`: the `HOME` of the php-fpm workers comes from the passwd entry of www-data | 1.1.8 | Coverage-check row 15; new contract |
| 5.5.12 | Write `features/python-nginx/venv-owner.test.mjs`: `/opt/venv` belongs to `www-data` | 1.1.8 | Coverage-check row 16; new contract |

**Acceptance:** The 16 behaviours have assertions in their contract files. The coverage-check section of [`04-05-feature-coverage.md`](04-05-feature-coverage.md) and the task list agree.

## Phase 6 — Close

> **Status (2026-12-19):** Task 6.1 is done. The final review checked the criteria, the stable surfaces and the documentation pieces. Its findings are applied: the over-asserting contract, the validation of `--report` in list mode, a stale comment, documentation pointers. Task 6.2 is open: the maintainer decides whether the plan directory stays in the repository.

| # | Task | Dependencies | Notes |
|---|---|---|---|
| 6.1 | Final review: the S1–S8 checklist, the stable surfaces of [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md), the house rule for the documentation pieces | 5.5 | The review signs off each success criterion with evidence |
| 6.2 | Decide the fate of `ideas/test-refactor/plan/` | 6.1 | `[?]` OQ4 |

**Acceptance:** The checklist of 6.1 is complete. The OQ4 decision is recorded in [`07-open-questions.md`](07-open-questions.md).

## Appendix: Open Questions That Block Specific Tasks

| # | Question | Blocks |
|---|---|---|
| OQ1 | Does shellcheck become a gate for `src/`, and who cleans the 66 findings at warning level or above? | Nothing in this plan; report-only is the default |
| OQ2 | Is the runtime target of S7 reached? | 1.3.5, the caching tasks of [`04-07-ci.md`](04-07-ci.md) |
| OQ3 | Which base image does the deferred php-nginx build from the 8.2 directory use for tests? | The deferred phase only; no task in this plan |
| OQ4 | Is the plan directory removed when the suite lands? | 6.2 |

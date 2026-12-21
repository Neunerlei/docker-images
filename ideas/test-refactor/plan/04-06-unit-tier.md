# 4.6 Unit Tier

The unit tier tests the shipped bash function libraries inside the image, with bats-core. It is the second test kind next to the contracts: a unit test calls functions of the shipped files directly; it never boots the container.

## Where bats comes from

bats comes from the official image, pinned:

```text
bats/bats:1.14.0@sha256:5322b877351fda0cc435de8c6116de7d0a2ec79d7c680132a0ef329a633bc66f
```

The pin is multi-arch. bats is not installed on the host, not vendored into the repository, and not downloaded at test time.

## The throwaway image

A helper builds one throwaway image per build under test:

1. `FROM <image under test>` — the image under test, tag `nl-test/<build>:<label>`.
2. `COPY --from=bats/bats:1.14.0@sha256:5322b877351fda0cc435de8c6116de7d0a2ec79d7c680132a0ef329a633bc66f /opt/bats /opt/bats`
3. `RUN ln -sf /opt/bats/bin/bats /usr/local/bin/bats`
4. `COPY` of `tests/unit/` to `/nl-test/unit/` in the image.

Step 2 uses the equals form `COPY --from=<pinned reference>`; Docker 29 rejects the space form for a reference with a digest. Step 3 makes the link instead of a `COPY --from` of `/usr/local/bin/bats`. `COPY --from` of a symlink copies a regular file; measured, that file fails with `env: '/usr/local/libexec/bats-core/bats': No such file or directory`; with the link, `bats --version` prints `Bats 1.14.0`. The image is tagged `nl-test-unit/<build>:<label>` and never pushed. The image is disposable; every run rebuilds it from cache.

## The bats file header

A bats file starts with a fixed header order: the shellcheck directive line, then `# tests/unit/<name>.bats`, then `# Subject: <repository path of the subject>`, then `# Builds: <build>[, <build>…]` when the file applies to some builds only. The runner reads the `# Builds:` line and passes the running build as `NL_TEST_UNIT_BUILD`. A file skips itself with the reason `build not selected for this unit file: <build>` when the build is not in its list.

## What to test

Unit tests call functions of the shipped files:

| Subject | Files |
|---|---|
| Shared function libraries | `src/_common/v1/container/entrypoint/util.d/` — one bats file per library file worth testing: `default-var.sh`, `mask-var.sh`, `validate-worker-lifetime.sh`, `basic-auth.sh` (value validation), `for-each-filtered-file-in-dir.sh`, `file-marker-conditions.sh`, `render-template*.sh` |
| Shared environment derivation | `src/_common/v1/container/entrypoint/common-env.sh` — `derive_common_env()` |
| Compatibility layers | `src/_common/v1/container/entrypoint/legacy.d/` — the pure functions: the command fallback split, the bridge link logic, the legacy include-pattern matcher |
| Per-image environment | the `image_env_*` functions of each in-scope image's `container/entrypoint/image-env.sh` |

Files that only make sense mid-boot (steps, orchestrators) get no unit test; their behaviour is contract territory. A library file with no testable pure function gets no bats file; the ledger does not govern the unit tier.

## Isolation

1. One bats file per subject library. `setup()` sources the subject file. When the documented functions of the subject call sibling libraries, `setup()` sources those sibling libraries too. The node-nginx, python-nginx and php-nginx `image-env` files source `default-var.sh` and `validate-worker-lifetime.sh`. The nginx `image-env` file sources `default-var.sh` and `proxy-command.sh`; the nginx image has no worker lifetime validation. The include-pattern file of `legacy.d` sources `for-each-filtered-file-in-dir.sh`. A sibling library that is itself the subject of another bats file is replaced by a test double that records its calls. Every other file sources exactly one file.
2. Files that expect an environment (`common-env.sh` needs `entrypoint_dir`) get it from the test's `setup()`, with paths inside the throwaway image.
3. Every test starts with a clean variable state. bats runs each test in its own shell; the tests must not depend on execution order.
4. State that a function writes to disk goes into a temporary directory that `setup()` creates and `teardown()` removes.
5. A unit test never talks to Docker, never boots, never waits.
6. Each bats file defines its own small assertion functions; this bats copy ships no assertion library. A function whose effect is an export or a mutation is called directly, never through `run`: the subshell of `run` would lose the effect.
7. The shellcheck gate holds with a file-wide directive that disables `SC1091`, `SC2030` and `SC2031`. The reason: sources inside the image, and the isolation of the test bodies.

## Skip rules

D15 applies unchanged: a known-intermittent unit test is skipped with a reason and a date, and the summary lists it. A unit test should not be intermittent — if one is, the subject is probably stateful, and the test is wrong.

A bats file whose subject file does not exist in the image skips itself in `setup()` with the reason `subject not in image: <path>`. This skip is a normal skip; the summary lists it. bats prints TAP with a lowercase `# skip` directive; the runner's TAP parser accepts the lowercase and the uppercase form.

## The wrapper-bash constraint

The bash of the image under test is the wrapper the installer installs. The wrapper sources `/container/work/container-vars.sh` only when that file exists. Bats runs before any boot, so the file does not exist and the wrapper is a pass-through. This is a constraint, not a mechanism: unit tests must not create `container-vars.sh`.

If the wrapper interferes with a test anyway, the original interpreter is `/bin/_bash` — the installer moved it there. A test that needs the pristine interpreter calls bats through `/bin/_bash`. Phase 2b verifies this for every unit test; the constraint is resolved in [`07-open-questions.md`](07-open-questions.md).

## Running

The unit tier is part of a build's run. `node tests/run.mjs --build <name>` restricts the run to that build. The runner builds the image under test and the throwaway image first. It then runs the unit tier, and the contracts after it. There is no separate flag.

The runner starts each unit file with `docker run --rm --entrypoint /usr/local/bin/bats nl-test-unit/<build>:<label> /nl-test/unit/<file>.bats`. The reason: the image command and entry point belong to the product, so the runner replaces them for the test. Exit codes follow [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md). In CI, the unit tier runs in the same job as the build's contracts (see [`04-07-ci.md`](04-07-ci.md)).

`--no-build` uses the existing `nl-test-unit/<build>:<label>` tag and exits with code `2` when it is missing. `--image <build>=<ref>` builds the throwaway image from the given reference. The summary line of the runner states unit tests and contracts separately. A selection that matches nothing at all is a setup error; a selection that matches only contracts or only unit files runs what matched.

[`04-06-unit-tier.example.md`](04-06-unit-tier.example.md) shows one bats file in full.

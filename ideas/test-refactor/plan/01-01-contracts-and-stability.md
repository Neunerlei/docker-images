# 1.1 Contracts and Stability

This page states what the suite promises to its users: the maintainer, the implementing agent, and CI. Everything listed here is a stable surface. A change to a stable surface must update `tests/README.md` in the same change.

## The command surface

The suite has one entry point: `node tests/run.mjs`. The runner starts from the repository root. It needs Node.js 22 or newer and a working `docker` CLI. It installs nothing.

| Command | Effect |
|---|---|
| `node tests/run.mjs` | Runs the unit tier and every contract of all four builds. |
| `node tests/run.mjs --build <name>` | Restricts the run to one build. Repeatable for several builds; a build named twice is selected once. |
| `node tests/run.mjs --no-build` | Skips the build step. Uses the existing `nl-test/<build>:<label>` tags and fails with exit code `2` when one is missing. |
| `node tests/run.mjs --only <pattern>` | Runs only contracts whose path relative to the repository root, whose file name, or whose declared test name matches the pattern; the same rule selects unit files. Several `--only` flags form a union. For example, `--only migrations` selects the migration contracts and the ledger. |
| `node tests/run.mjs --source-image <ref>` | Overrides the base image of the run. Requires exactly one selected build. |
| `node tests/run.mjs --image <build>=<ref>` | Uses the given reference as the image under test for that build and does not build that build. Repeatable. Each given build must be selected. |
| `node tests/run.mjs --keep` | Keeps the containers of failed contracts for inspection; the networks of a failed contract stay. The failure output names kept containers and kept volumes separately, and kept networks under `kept networks:`. |
| `node tests/run.mjs --list` | Prints every contract file, its builds, and its test names. Runs nothing. |
| `node tests/run.mjs --parallel <n>` | Runs up to `n` contracts at the same time. Default `1`. |
| `node tests/run.mjs --report <path>` | After the run, the runner writes one JSON object to the path: the label, the builds, and per file the kind (`unit` or `contract`), the builds, every test with name, status, message and skip reason, the diagnostics, and the observed warning lines. The path must be outside the repository checkout; a path inside it is a setup error with exit code `2`. The exit code of the run does not change. `--list` ignores the option. |

The runner builds every selected image under test before it runs anything. `--build <name>` only restricts the selection; it is repeatable. When the run selects a unit tier, the runner also builds the throwaway image. The reason: a test against a stale image is a false pass. BuildKit's layer cache makes an unchanged rebuild cheap.

`tests/run.mjs` starts one `node --test --test-reporter=tap` child process per selected contract file, parses the TAP output, and owns the summary and the exit codes. The summary lists every failure with the contract, the test name, the assertion message, and the re-run command, and every skip with its reason. Exit code `1`: any failed unit test or contract, including a contract file that fails at import. Exit code `2`: an invalid option, a failed build, a missing image with `--no-build`, or an unreadable header. Exit code `2` also: a contract header that names an unknown build, and a selection that matches no contract or no unit file. A unit file that fails to start (an exit code above `1`, or no TAP result) is a setup error with exit code `2`. A bats exit code `1` is a test failure. `--parallel <n>` is the number of contract files that run at the same time.

Exit codes are part of the promise:

| Code | Meaning |
|---|---|
| `0` | Every selected unit test and contract passed. Skips do not fail the run. |
| `1` | At least one selected unit test or contract failed. |
| `2` | Setup error. A build failed, an image is missing, or an option is invalid. |

A missing docker CLI, an unreachable docker daemon, an invalid `NL_TEST_LABEL`, and an error thrown by the run pool are setup errors. They exit with code `2`.

## The directory and naming surface

The layout of [`04-01-suite-layout.md`](04-01-suite-layout.md) is stable. The naming rules are stable:

- A contract file name ends in `.test.mjs`.
- A migration contract file name is the guide or layer name, plus `.test.mjs`.
- A unit test file name is the subject library name, plus `.bats`.
- A contract file declares its builds in a first-line comment: `// Builds: nginx` or a comma-separated list. The runner reads this line for selection; it does not import the file for it.
- The ledger registry is `tests/contracts/migrations/registry.mjs`. It exports one entry per source file with the fields `source`, `kind`, `contract`, and `test`.

## The label and tag namespace

All Docker resources the suite creates carry the label `nl-test.suite=<label>` or a name that starts with `nl-test-`. The label is `local`, or the CI run id when `NL_TEST_LABEL` is set; the compare tool uses its own labels (`compare`, `cmpold`, `cmpnew`), see [`04-08-compare-and-discovery.md`](04-08-compare-and-discovery.md). The runner gives every selected contract file its number through the environment variable `NL_TEST_FILE_ID`, so two contract files may use the same slug. Without the variable (a file run directly with `node --test`), the file id is `0`. The namespace is stable:

| Kind | Pattern | Example |
|---|---|---|
| Image under test | `nl-test/<build>:<label>` | `nl-test/nginx:local` |
| Unit image | `nl-test-unit/<build>:<label>` | `nl-test-unit/nginx:local` |
| Consumer image | `nl-test-consumer/<slug>:<label>` | `nl-test-consumer/build-marker:local` |
| Container | `nl-test-<label>-f<file id>-<slug>-<n>` | `nl-test-local-f0-baseline-nginx-1` |
| Network | `nl-test-net-<label>-f<file id>-<slug>-<n>` | `nl-test-net-local-f0-resolver-1` |
| Volume | `nl-test-vol-<file id>-<slug>` | `nl-test-vol-0-legacy-mount` |

The suite never creates a tag that starts with `neunerlei/`. The suite never pushes.

## The helper surface

Contracts import only from `tests/lib/`, `node:test`, and `node:assert/strict`. These module names and exports are stable:

| Module | Exports |
|---|---|
| `tests/lib/builds.mjs` | `BUILDS`, `resolveBuild(name)`, `resolveTarget(build)`, `targetOrSkip(t, build)`, `selectedBuilds()`, `BuildNotSelected` |
| `tests/lib/image-build.mjs` | `buildImage(build, {label})`, `buildUnitImage(build, {label, base})`, `buildConsumerImage({base, dockerfile, slug, label})` |
| `tests/lib/containers.mjs` | `startDetached({image, name, cmd?, env?, custom?, network?, mounts?, readOnly?, dns?})`, `runAttached({image, name, cmd, env?, custom?, network?, mounts?, readOnly?, dns?})`, `exec(handle, cmd, options)`, `stateOf(handle)`, `stop(handle, {timeoutSeconds?})`, `createNetwork(slug)`, `remove(handle)`, `removeLeftovers(label)` |
| `tests/lib/boot.mjs` | `waitUntilReady(container, {http?})`, `envOf(container, name)`, `renderedNginxConfig(container)` |
| `tests/lib/wait.mjs` | `pollUntil(tryFn, {deadlineMs, intervalMs?})` |
| `tests/lib/boot-log.mjs` | `bootLog(handle)`, `warningLines(log)`, `assertWarningSet(log, phrases)` |
| `tests/lib/consumer-setup.mjs` | `createConsumerSetup({files, env})` |

`resolveTarget(build)` returns the image reference of the run for that build. When the run selected other builds only, `resolveTarget` throws `BuildNotSelected`; `targetOrSkip` turns it into a skip. `targetOrSkip(t, build)` returns what `resolveTarget(build)` returns. When `resolveTarget` throws `BuildNotSelected`, `targetOrSkip` calls `t.skip('build not selected: <build>')` and returns `null`. Every test that targets a build starts with exactly these two lines, and returns when the result is `null`:

```js
const image = targetOrSkip(t, 'nginx');
if (image === null) return;
```

`exec` always calls `docker exec` with `-i`. `stateOf(handle)` returns `{ status, exitCode }` of the container, read with `docker inspect`; `exitCode` is `null` while the container runs. `stop(handle, {timeoutSeconds})` is a graceful `docker stop`; it returns `{ exitCode }`, and the container stays until `remove`. The `dns?` field of a spec names the nameservers of the container (`--dns`). `buildUnitImage(build, {label, base})` builds the throwaway image from `base`; the runner passes the reference of `--image` through it, so the throwaway image matches the target under test. The fatal-exit contract of area 3.1 uses `stateOf` to observe that the container stopped and with which code. The two output streams stay separate everywhere; no helper merges them. `startDetached` spawns the container attached in the background and keeps the two pipes open; `bootLog` returns what the pipes collected. `docker logs` merges the streams, so no helper uses it for `bootLog`. `assertWarningSet` matches stable literal phrases, not complete lines.

`tests/lib/boot.mjs` carries the readiness poll: `waitUntilReady(container, {http})`, `envOf(container, name)`, and `renderedNginxConfig(container)`. Every contract imports these functions. A contract does not carry its own copy of the readiness poll. Reason: 51 copies of one poll invite 51 variants of the next harness defect.

## The contract anatomy as an interface

Every contract file follows the same shape. The shape is an interface; [`04-03-contracts.md`](04-03-contracts.md) states the rules.

1. The file starts with a structured comment header, in this order:

   ```text
   // Builds: nginx
   // Spec: docs/common.md › "Environment Files"      (or: // Guide: docs/migration/<name>.md)
   // Tests: <exact test name>
   // Tests: <exact test name>
   ```

   The `// Builds:` line is the first line of the file.
2. There is exactly one `// Tests:` line per test, with the exact string literal that the test passes as the first argument of `test()`. Test names are unique inside a file.
3. Imports from `tests/lib/`, `node:test`, `node:assert/strict` only. The coverage ledger also imports `node:fs`, `node:path`, `node:url` and its registry.
4. No recorded output, no sleep, no wall-clock assertion, no retry.

`--list` and the coverage ledger read the header as text and never import the file. At run time the runner compares the declared names with the tests that ran. A declared name that did not run, or a test that ran but is not declared, fails the contract file. The failure message lists the difference.

## What is free to change

Everything not listed above is free to change. That covers the number of contracts, helper internals, CI job details, the discovery diff format, and helper error messages. A change that touches a stable surface updates `tests/README.md` in the same change.

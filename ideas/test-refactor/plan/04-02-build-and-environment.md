# 4.2 Build and Environment

This page states how the suite builds the images under test and how inputs stay hermetic. It also states how consumer setups enter a container, and how containers live and die.

## Builds in scope

Phase 1 to 4 cover four builds. Each build comes from its newest source directory.

| Build | Source context | Named contexts | Base image (`SOURCE_IMAGE`) |
|---|---|---|---|
| `nginx` | `src/nginx/1.29` | `common=src/_common` | `library/nginx:1.29-trixie` |
| `node-nginx` | `src/node-nginx/24` | `common=src/_common` | `library/node:24-trixie-slim` |
| `python-nginx` | `src/python-nginx/3.13` | `common=src/_common` | `library/python:3.13-slim-trixie` |
| `php-nginx` | `src/php-nginx/8.6` | `common=src/_common`, `image-common=src/php-nginx/_common` | `library/php:8.6-fpm-trixie` |

`php-nginx` is the only in-scope build with an `image-common` directory. The named context is added only when the directory exists, mirroring the release build. The php-nginx build from `src/php-nginx/8.2` is deferred. The legacy images under `src/php/` are out of scope.

## Release parity

The suite builds every image under test with the same build as the release tooling:

- build context `src/<image>/<version>`,
- named context `common=src/_common`, plus `image-common=src/<image>/_common` when that directory exists,
- build argument `SOURCE_IMAGE=<base image reference>`,
- platform `linux/amd64`,
- tag `nl-test/<image>:<label>`.

The suite never uses a tag that starts with `neunerlei/`, and it never pushes. A published image may run as a target through `--image`; the suite still never creates such a tag.

The runner builds every selected image under test before it runs anything. When the run selects a unit tier, the runner also builds the throwaway image (see [`04-06-unit-tier.md`](04-06-unit-tier.md)). The reason: a test against a stale image is a false pass. BuildKit's layer cache makes an unchanged rebuild cheap. `--no-build` skips the build step and uses the existing `nl-test/<build>:<label>` tags; the run fails with exit code `2` when a tag is missing. `--image <build>=<ref>` uses the given reference as the image under test for that build and does not build that build. The option is repeatable; each given build must be selected. The helpers write the output of `docker build` to the standard error of the caller. The standard output stays free for the TAP stream of a contract file.

`--source-image` changes the base image of the suite's own build; it cannot test a downstream image.

## Tags, labels, and the base image override

The label is `local`, or the value of `NL_TEST_LABEL` (CI sets it to the run id). The label flows into every image tag, container name, and Docker label; see the namespace table in [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md).

`--source-image <ref>` overrides the `SOURCE_IMAGE` build argument of the single selected build. The suite uses it for S3: run the suite twice against two patch tags of one base image, for example `library/php:8.6.14-fpm-trixie` and `library/php:8.6.15-fpm-trixie`. Both runs must pass with zero test-file changes. The plan does not state patch tags; the implementing agent picks two current ones at run time.

## Hermetic inputs

The suite controls every input that reaches the images. The rules:

1. A consumer setup is declared in code: an object with environment variables, files, and the command. Nothing is read from the machine.
2. A helper writes the declared files into a temporary directory. The directory lives outside the repository checkout.
3. The files enter the container as a copy — a tar stream or `docker cp`. Never as a bind mount from the checkout. The only bind mounts are directories the suite created under its temporary directory.
4. A dead upstream is `127.0.0.1` with a closed port, never a hostname. DNS timing is not an input.
5. The container helpers start every container with `--network none` unless the spec names a `network`. Proxy contracts that need a sibling container use a dedicated `nl-test-net-<label>-f<file id>-<slug>-<n>` network.
6. HTTP probes run inside the container with `docker exec`, against `localhost`.
7. The suite has no normalizer and no output scrubbing. If a captured value would need scrubbing, the capture is wrong.

The legacy-mount migration contract bind-mounts a directory the suite created under its temporary directory at a legacy path. The reason: the legacy mount guard of the image detects a mount whose source is a host path. A named volume depends on the device name of the storage of the machine, so the suite does not use one for this contract.

## Consumer setups

Two forms exist. Both are declared in code and created by helpers.

**Run form** — `createConsumerSetup({files, env})`. It writes `files` into a fresh temporary directory and returns the setup: the temporary directory with the files, and the environment. A key of `files` that starts with `/` is an absolute path in the container. Any other key is relative to `/container/custom`. The helper rejects two keys that map to the same container path. `startDetached` and `runAttached` accept a `custom` field; its value is the return value of `createConsumerSetup`. The helper copies all files into a created, not started, container with one tar stream through `docker cp - <container>:/`; the stream creates missing parent directories. Files copied into the container are owned by `root`, the default of the copy; a contract does not assert the ownership of copied-in files.

**Container helpers** — `startDetached({ image, name, cmd?, env?, custom?, network?, mounts?, readOnly? })` starts a container and returns a handle. `cmd` is the container command as an argument array; without `cmd` the image command runs. `runAttached({ image, name, cmd, env?, custom?, network?, mounts?, readOnly? })` runs a container to exit and returns the exit code and the two streams; `cmd` is required. The `env` field adds environment variables; the `network` field selects a Docker network. The `readOnly` field makes the root filesystem of the container read-only.

**Mounts** — the optional `mounts` field is an array of `{ type: 'bind', source, target, readOnly? }`, `{ type: 'volume', name, target, readOnly? }`, or `{ type: 'tmpfs', target, sizeBytes?, readOnly? }`. A tmpfs entry mounts a tmpfs at an absolute path. A bind source must be a directory the suite created under its temporary directory. The helper rejects a source inside the repository checkout. The reason: principle 5; a bind mount from the checkout leaks the host user id and umask, and lets a chown change the checkout. For a volume, the helper creates the volume when it does not exist, and registers it for cleanup. The volume carries the label `nl-test.suite=<label>` and the name `nl-test-vol-<file id>-<slug>`. Within a contract file, the same `name` returns the same volume; different slugs give different volumes. The read-only filesystem contract and the PUID/PGID contract of area 3.6 use the `readOnly` field and tmpfs mounts.

**Networks** — `createNetwork(slug)` creates a bridge network named `nl-test-net-<label>-f<file id>-<slug>-<n>` with the label `nl-test.suite=<label>`. It registers the network for cleanup and returns its name. The `network` field of a spec takes that name. The resolver contract of area 3.8 uses it: on a user-defined network, `/etc/resolv.conf` names the embedded DNS server `127.0.0.11`, which is the value the documentation describes as "the container nameservers".

**Image form** — `buildConsumerImage({base, dockerfile, slug, label})`. It builds a small consumer image from a Dockerfile string whose first stage is `FROM <image under test>`. It is for the contracts that must run build mode or ship override files. Those are the build-mode migration contract, the environment-pipeline migration contract, and the compiler migration contract. The image is tagged in the `nl-test-consumer/` namespace and never pushed.

## Container lifecycle

1. Every container carries the label `nl-test.suite=<label>` and a name that starts with `nl-test-`.
2. Each test removes its containers when it ends. The container helpers register every container and network they create. The runner removes all registered containers and networks when the contract file ends, including after an assertion failure. A removal of a registered directory can fail: a container left files the invoking user cannot remove. The runner then removes the content through a throwaway container before it removes the directory.
3. Before the run starts, the runner removes leftover containers, volumes, and networks that carry the suite label. A crashed earlier run leaves nothing behind.
4. `--keep` spares the containers of failed tests. The failure output names the kept containers.
5. Containers run with `--rm`-equivalent cleanup semantics: `remove` stops and removes in one step.

## Parallelism

`--parallel <n>` bounds how many contracts run at the same time. Default `1`: contracts of one build run sequentially. The maintainer's Docker daemon runs many unrelated containers; the default must be safe there. A higher value is an explicit user decision.

Contracts never share containers, networks, or volumes. Every contract creates its own resources from the suite namespace, so parallel runs cannot collide.

## Waiting

S8 rules, restated as helper behaviour:

1. Every wait is `pollUntil(tryFn, {deadlineMs, intervalMs})`. It retries `tryFn` until it resolves truthy or the deadline passes. An error thrown by `tryFn` is recorded and retried; the deadline error carries the last error. An error thrown by `tryFn` that carries the property `retryable: false` is rethrown immediately and is not retried. A contract uses it when its container stopped during boot, so the failure comes at once with the named reason.
2. No fixed sleep exists anywhere in the suite.
3. Boot readiness has one definition: `docker exec ... supervisorctl status` reports every program `RUNNING`, and the HTTP probe answers. The readiness poll is the function `waitUntilReady` of `tests/lib/boot.mjs`; `http: false` is the readiness of worker mode. When the status table has lines and not every program is `RUNNING`, the poll attempt throws an error. The error carries the whole status table, so the deadline error carries it. When at least one program is in a terminal state (`FATAL`, `EXITED`, `STOPPED`), that error has `retryable: false` and the contract fails at once. The poll continues for `STARTING`, `BACKOFF` and `UNKNOWN`. The poll deadline is per contract, not global; the plan does not state the values. The implementing agent picks them in phase 1 and keeps them generous, because the daemon may be loaded.
4. No test asserts how long anything took. A deadline is a timeout, not an expectation.
5. Abort contracts (`runAttached`) need no poll: the attached run returns when the container exits.

## Streams

The two output streams stay separate everywhere; no helper merges them. This is a lesson-6 rule.

`startDetached` uses one sequence for every start: `docker create`, then the copy of the consumer setup, then `docker start --attach`, run in the background through `child_process.spawn` with two pipes. It returns a handle. `startDetached` returns its handle when the state of the container is `running` or `exited`. The helper polls the state with a deadline of 30 seconds and an interval of 100 milliseconds. The reason: without that wait, the first `docker exec` can reach a container that is still in the state `created` and fails with `is not running`. `bootLog` returns what the two pipes collected. `runAttached` uses the same sequence in the foreground and returns the exit code and the two streams. The two streams of an attached run contain the entrypoint's boot log before the output of the command. A contract matches the command output as lines, for example `/^hello world$/m`, never as the whole stream. When `docker start --attach` does not forward the exit code, the helper reads it with `docker inspect` before it removes the container. The Docker API over its socket is the allowed alternative. `docker logs` merges the streams, so it is not allowed for `bootLog`.

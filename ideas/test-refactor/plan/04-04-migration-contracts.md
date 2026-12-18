# 4.4 Migration Contracts

One migration contract per compatibility layer in `src/_common/v1/container/entrypoint/legacy.d/`, and one per note in `docs/breaking-changes/`. That is ten files. Each section below states five things. It names the guide that specifies the contract. It gives the consumer setup for the earlier behaviour. It lists the behaviour that must keep working. It quotes the promised warning or abort. It names the contract file.

Rules for every migration contract:

1. The guide is the specification. The `legacy.d` file and the entrypoint are read only to find names and literal phrases.
2. The contract asserts behaviour, never bytes: the old behaviour still works, and the promised warning or abort appears.
3. Warnings and aborts match stable literal phrases from this page. A contract asserts the `Migration guide: <url>` line with a plain substring assertion on the boot log, outside the warning set.
4. Every contract file and test name is registered in `tests/contracts/migrations/registry.mjs` (S4).

## 2026-02-05 — centralized container directory (legacy mounts)

| Aspect | Content |
|---|---|
| Guide | `docs/migration/2026-02-05-migrate-to-centralized-container-dir.md`; the stub `migrate-to-centralized-container-dir.md` maps to the same contract |
| Consumer setup | A bind mount of a suite-created temporary directory at the legacy path `/etc/ssl/certs` (the case the guide names). The directory carries no checkout content. |
| Must keep working | The boot aborts with exit code `1` and migration instructions. It must never silently ignore the mount. |
| Promised abort | `❌ [ERROR] Detected legacy mount paths. These are no longer supported.` and `Migration guide: https://github.com/Neunerlei/docker-images/blob/main/docs/migration/2026-02-05-migrate-to-centralized-container-dir.md` |
| Contract file | `tests/contracts/migrations/2026-02-05-migrate-to-centralized-container-dir.test.mjs` |
| Builds | `nginx` (the check is shared; the reference image carries it) |

## 2026-11-12 — build mode marker and variables

| Aspect | Content |
|---|---|
| Guide | `docs/migration/2026-11-12-build-mode-marker-and-variables.md` |
| Consumer setup | Image form: a consumer Dockerfile with `FROM <image under test>` and three variants — `RUN init-build-env`; `RUN init-build-env --allow-boot`; the legacy invocation `RUN /container/entrypoint/entrypoint.sh` without a command. A variant with a later shell-form `RUN` step asserts the variables. |
| Must keep working | (a) An image with the marker refuses to boot: exit `1` with the explanatory error. (b) `--allow-boot` produces a bootable image with no deprecation warning. (c) The legacy invocation stays bootable, prints the deprecation warning, and keeps the variables for later `RUN` steps. |
| Promised abort | `Error: this image ran 'init-build-env' (build mode) during its build.` |
| Promised warning | `Warning: build mode was invoked by running the entrypoint without a command.` and `Warning: this is deprecated and will fail in a future release. Use the 'init-build-env' command instead.` |
| Contract file | `tests/contracts/migrations/2026-11-12-build-mode-marker-and-variables.test.mjs` |
| Builds | `node-nginx` (build mode is a runtime-image behaviour; nginx ignores it by design) |

## 2026-11-12 — exact command arguments

| Aspect | Content |
|---|---|
| Guide | `docs/migration/2026-11-12-exact-command-arguments.md` |
| Consumer setup | None. The container command is the subject; the contract runs attached with two command forms. |
| Must keep working | (a) Separate arguments keep their boundaries: `sh -c 'echo A; echo B'` runs both lines. (b) The single-string form still runs, through the fallback: `echo hello world` as one argument prints `hello world`. |
| Promised warning | `Warning: the command was passed as a single string:` and `Warning: this is deprecated and will fail in a future release. Pass the command as separate arguments instead.` |
| Contract file | `tests/contracts/migrations/2026-11-12-exact-command-arguments.test.mjs` |
| Builds | `nginx` (the fallback is shared; the reference image carries it) |

## 2026-11-12 — www-data home directory

| Aspect | Content |
|---|---|
| Guide | `docs/migration/2026-11-12-www-data-home-directory.md` |
| Consumer setup | Run form: one file copied into the container at `/var/www/.npmrc` before the boot. |
| Must keep working | (a) The www-data home is `/container/work/www-data-home` and exists on boot. (b) A legacy dotfile under `/var/www` is bridged into the home as a symlink and stays readable through it. (c) The home is not part of the per-boot work-data reset. |
| Promised warning | `Warning: bridging legacy '/var/www/.npmrc' into the www-data home. Deprecated — move it to '/container/work/www-data-home'.` |
| Contract file | `tests/contracts/migrations/2026-11-12-www-data-home-directory.test.mjs` |
| Builds | `nginx` |

## 2026-11-16 — proxy snippet include pattern

| Aspect | Content |
|---|---|
| Guide | `docs/migration/2026-11-16-proxy-snippet-include-pattern.md` |
| Consumer setup | Run form on the nginx build in proxy mode: a dead upstream (`127.0.0.1`, closed port); files `nginx/proxy/api-cors.conf` (legacy name), `nginx/proxy/api.cache.conf` (new name), `nginx/proxy/api.conf` (exact form); a second case with keys `api` and `api_v2` and the file `api_v2.rewrite.conf`; a strict-mode case with `LEGACY_20261116_FORCE_EXPLICIT_SNIPPET_NAME=true`. |
| Must keep working | (a) A legacy-named snippet is still included, rendered as `api.legacy.api-cors.conf`, with one warning per file per boot. (b) Dotted names and the exact `<key>.conf` form include without a warning. (c) The prefix overlap is restored during the transition: `api_v2.rewrite.conf` lands in both locations when both keys are configured. (d) Strict mode aborts on legacy names instead. |
| Promised warning | `WARNING: Custom proxy snippet 'api-cors.conf' for service 'api' matches only the LEGACY include pattern` |
| Promised abort | `Error: Custom proxy snippet 'api-cors.conf' for service 'api' matches the LEGACY include pattern` with exit `1` |
| Contract file | `tests/contracts/migrations/2026-11-16-proxy-snippet-include-pattern.test.mjs` |
| Builds | `nginx` |

## 2026-11-17 — environment pipeline reordering

| Aspect | Content |
|---|---|
| Guide | `docs/migration/2026-11-17-environment-pipeline.md` |
| Consumer setup | Image form: a consumer image that ships `container/entrypoint/step.d/015-image-vars.sh` (exports one variable, for example `MY_LEGACY_VAR=legacy-value`) and `container/entrypoint/step.d/017-custom-env.sh`; plus a custom env file the override must replace. A second consumer image variant ships only `015-image-vars.sh`. |
| Must keep working | (a) Both override files are detected by existence and run with a deprecation warning. (b) The `015` override runs before the image's own features and defaults; its values count as user-set and are not overwritten. (c) The `017` override replaces both env-file loads: the env file is not loaded. |
| Promised warning | `WARNING: A custom 'step.d/015-image-vars.sh' was found in this image.` and `WARNING: A custom 'step.d/017-custom-env.sh' was found in this image.` |
| Contract file | `tests/contracts/migrations/2026-11-17-environment-pipeline.test.mjs` |
| Builds | `node-nginx` (the guide names a downstream image; a runtime build is the faithful stand-in) |

## 2026-12-17 — python-nginx without a compiler

| Aspect | Content |
|---|---|
| Guide | `docs/migration/2026-12-17-python-nginx-without-compiler.md` |
| Consumer setup | Image form: a python-nginx consumer image whose build compiles one trivial C file with the image's wrapped compiler — offline and deterministic. A second consumer image variant compiles nothing. |
| Must keep working | (a) The compiler stays in the image and works. (b) Every start of an image whose build compiled something prints the boot warning. (c) A build that compiled nothing shows no warning. The build-log `[DEPRECATION]` lines are not asserted: the guide calls the boot warning the reliable half, and build tools swallow compiler output. |
| Promised warning | Five lines, five phrases: `Warning: a build step of this image compiled '`; `Warning: that compiler is deprecated and will be removed on 2027-12-17`; `Warning: compiler used: `; `Warning: install the compiler in the stage of your Dockerfile that compiles instead, e.g.`; `Warning:     RUN apt-get update && apt-get install -y --no-install-recommends build-essential && rm -rf /var/lib/apt/lists/*` |
| Contract file | `tests/contracts/migrations/2026-12-17-python-nginx-without-compiler.test.mjs` |
| Builds | `python-nginx` |

## 2026-12-16 — packages installed without recommends

| Aspect | Content |
|---|---|
| Note | `docs/breaking-changes/2026-12-16-apt-install-without-recommends.md` |
| Consumer setup | None. The contract checks the documented absence and presence with `command -v` through `docker exec`. |
| Must keep working | The documented new state is sealed as D23. `patch` is present in every build (an explicit default dependency, as `less` is). `xauth` is absent in every build. `sq` is absent in python-nginx. `less` is present in every build. The note's php-nginx package `mesa-vulkan-drivers` is not asserted: it ships no checkable binary; this is an accepted limitation in [`07-open-questions.md`](07-open-questions.md). |
| Promised warning | None. A breaking change promises the new state, not a warning. |
| Contract file | `tests/contracts/migrations/2026-12-16-apt-install-without-recommends.test.mjs` |
| Builds | All four: one sub-case per build |

## 2026-12-16 — node-nginx on the slim base

| Aspect | Content |
|---|---|
| Note | `docs/breaking-changes/2026-12-16-node-nginx-slim-base.md` |
| Consumer setup | None. `command -v` checks through `docker exec`. |
| Must keep working | The documented new state. Absent: `gcc`, `make`, `ps`, `gpg`, `convert`. Present: `node`, `npm`, `npx`, `corepack`, `yarn`, `pnpm`, `nginx`, `supervisor`, `git`, `curl`, `wget`, `openssl`, `openssh-client`, `less`, `python3`, `7zip`, `nano`, `gosu`. `patch` stays (an explicit default dependency, decision D23); the apt contract asserts it on this build, so this contract does not repeat it. |
| Promised warning | None. |
| Contract file | `tests/contracts/migrations/2026-12-16-node-nginx-slim-base.test.mjs` |
| Builds | `node-nginx` |

## 2026-12-16 — php-nginx without the webp tools

| Aspect | Content |
|---|---|
| Note | `docs/breaking-changes/2026-12-16-php-nginx-without-webp-tools.md` |
| Consumer setup | None. `command -v` checks and one `php -r` check through `docker exec`. |
| Must keep working | The documented new state. Absent: `cwebp`, `dwebp`, `gif2webp`, `img2webp`, `vwebp`, `webpmux`, `webpinfo`, `anim_diff`, `anim_dump`. Present: the gd WebP support of PHP (`function_exists('imagewebp')` is true). |
| Promised warning | None. |
| Contract file | `tests/contracts/migrations/2026-12-16-php-nginx-without-webp-tools.test.mjs` |
| Builds | `php-nginx` |

## Ledger mapping notes

- The seven layer sections map one layer file and its same-named guide to one contract file. The registry carries both as two entries with the same `contract` and `test` fields.
- The three note sections map one note file to one contract file.
- The registry exclusion list names `docs/migration/README.md`, `docs/breaking-changes/README.md`, and the stub (as an alias entry, not an exclusion).
- When a layer expires, its file and call site are deleted, per `docs/contributing.md`. The contract is deleted with them, the registry entry is removed, and the ledger stays green. The guide stays.

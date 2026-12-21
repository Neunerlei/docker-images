# 7. Open Questions

No open question blocks the start of phase 1. Each open question names the tasks it blocks.

## Resolved during planning

| Question | Resolution |
|---|---|
| Where does the suite live? | Under `tests/` at the repository root; the plan in `ideas/test-refactor/plan/` (D1). |
| What runs the suite on the host? | Node.js with the built-in `node:test` runner, plain ES-module JavaScript, no third-party package (D2). |
| What runs the bash unit tests? | bats-core from the official pinned image, inside a throwaway image per build (D3). |
| Which builds are in scope? | Four builds, newest source directory each; php-nginx 8.2 deferred (D4). |
| When does CI run the suite? | On `pull_request` and on `push` to `main`, in its own workflow (D5). |
| Do linters gate the suite? | shellcheck and actionlint gate `tests/` from day one; `src/` stays report-only (D6). |
| What is the specification of a contract? | The product documentation; the source is read only for names and literal phrases (D7). |
| Where do expectations live? | In code. There is no recorded output and no update command (D8). |
| What may the suite assert? | Only what the images own (D9). |
| How often may one fact be tested? | Once, on the reference image, unless it is a documented per-image difference (D10). |
| How do inputs stay deterministic? | Declared consumer setups, copy-in instead of bind mounts, dead loopback upstreams, `--network none` (D11). |
| Do contracts boot or probe statically? | They boot, and keep the container running; abort contracts run attached (D12). |
| How are warnings asserted? | As an exact set of stable literal phrases over classified boot-log lines (D13). |
| What does a failure print? | Contract, expected, actual, and one re-run command (D14). |
| What happens to a flaky test? | Skip with reason and date; no automatic retry (D15). |
| How are images built? | With release parity: same contexts, same `SOURCE_IMAGE`, `linux/amd64`, `nl-test/` tags (D16). |
| Who cleans up containers? | Every test; the runner sweeps leftovers; `--keep` spares failed tests' containers (D17). |
| Does a golden tier exist? | No. The compare mode and the discovery diff replace it (D19). |
| How is migration coverage tracked? | The coverage ledger maps every layer, guide, and note to one contract (D20). |
| Do wrapper-bash unit tests work before any boot? | Before any boot the wrapper bash sources nothing (`/container/work/container-vars.sh` does not exist), and `exec /bin/_bash "$@"` keeps the arguments. Verified on 2026-12-18 for all 48 combinations of build and unit file: the TAP results are identical when bats starts through the wrapper and when it starts through `/bin/_bash`; nothing needs the fallback. |
| Do worker-lifetime contracts observe process replacement without asserting on time? | Yes. The lifetime contract implements the design; measured on 2026-12-18: the process id changed inside one poll deadline of 150 s, the test needs about 72 s, and no wall-clock value is asserted. |

## Open questions

| # | Question | Blocks | Notes |
|---|---|---|---|
| OQ1 `[?]` | Does shellcheck become a gate for `src/`, and who cleans the 66 findings at warning level or above (16 errors, 50 warnings) in 27 of 49 shell files (measured on 2026-12-18 at commit `bd9b8eb`, shellcheck v0.11.0 with `-S warning`, shell files of the build contexts of the four in-scope builds)? | Nothing in this plan; report-only is the default | Decide after the suite lands, when `tests/` shows what a clean gate looks like. |
| OQ2 `[?]` | Is the runtime target of S7 reached — at most 10 minutes per build on a GitHub-hosted runner? | Task 1.3.5, the caching tasks of [`04-07-ci.md`](04-07-ci.md) | Local measurement of 2026-12-18 on the maintainer's machine: the full suite (four baseline contracts and the ledger, 13 tests) passed twice in a row; wall-clock time 71 s each; build of the four images 3.2 s with a warm layer cache; tests 67.5 s (nginx 10 s, node-nginx 24 s, python-nginx 10 s, php-nginx 23 s, ledger below 1 s). The first build with a cold layer cache took longer: php-nginx 2 min 4 s (it compiles two PHP extensions), python-nginx 44 s, node-nginx 25 s. Local measurement after phase 3, 2026-12-18: the full suite (48 unit file runs with 489 unit tests, 55 contract files with 135 tests) passed twice in a row; wall-clock time 801 s each; build of the images 3.4 s with a warm layer cache; about 200 s per build at the default parallelism of 1 on the loaded daemon of the maintainer. A first build after a change to all Dockerfiles took 626 s. Local measurement of 2026-12-19 after phase 5: the full suite with 58 contract files and 153 contract tests plus 489 unit tests exited 0 in 1027 s; the worker-lifetime contracts add about four minutes to the node-nginx build. OQ2 stays open for the GitHub-hosted measurement. The CI-side half of task 1.3.3 and task 1.3.4 completes when the maintainer pushes the branch. |
| OQ3 `[?]` | Which base image does the deferred php-nginx build from the 8.2 directory use for tests? | The deferred phase only | The 8.6 build uses `library/php:8.6-fpm-trixie`; the 8.2 decision is its own. The publish configuration gives the deferred build the base image line `library/php:8.2.x-fpm-trixie`; only the patch number is open. Observation: `src/php-nginx/7.4` also exists and is treated like 8.2 — deferred, out of scope. |
| OQ4 `[?]` | Is the plan directory removed when the suite lands? | Task 6.2 | The earlier convention of this repository removes the plan when the work is done. |

## Documentation observations (not resolved by this plan)

Observed while reading the documentation and the source. Listed for a maintainer decision; no contract depends on them.

1. The size of the python-nginx C/C++ toolchain: `docs/migration/2026-12-17-python-nginx-without-compiler.md` says "about 290 MB" (twice); the header of `src/_common/v1/container/entrypoint/legacy.d/2026-12-17-python-nginx-without-compiler.sh` says "~345 MB". One of the two numbers is stale.
2. `docs/php-nginx.md` and the repository `README.md` describe php-nginx as ">= 8.2" / "from PHP 8.5 onwards". But `src/php-nginx/7.4` exists as a maintained source directory (the php-nginx documentation mentions a PHP 7.4 worker variable). The scope of this plan covers 8.6 only; 7.4 and 8.2 are deferred.
3. Resolved (2026-12-18): `docs/nginx.md` › "Default index.html" states that a static-mode boot without mounted files serves the default `index.html`. The nginx baseline contract asserts HTTP 200 and the page marker `<title>NGINX</title>`; a served page answers 200. The documentation and the contract are aligned.
4. The boot log prints the detected resolver list in the line `NGINX_RESOLVER=…`. That value depends on the machine. A contract that asserts a line with it sets `NGINX_RESOLVER` explicitly.
5. `docker build` prints `InvalidDefaultArgInFrom` for every image: the Dockerfiles declare `ARG SOURCE_IMAGE` without a default. The warning is harmless for the suite. The fix is a change under `src/`, outside this plan.
6. Six actionlint findings in five publish workflows (the `latest-tag` input typing). The maintainer fixes them; then the report-only actionlint step of the test workflow becomes a gate.
7. Fixed (D30, 2026-12-18): `for_each_filtered_file_in_dir` passes `-mindepth 1`, so the start directory is never offered as a template. The earlier observation about `for-each-filtered-file-in-dir.sh` (header says files, `find` had no `-type f`) is closed by that fix.
8. Two informational lines go to stdout, not stderr: the stale-link notice of the dotfile bridge in `legacy.d/2026-11-12-www-data-home-directory.sh`, and the note about an inert lifetime budget in `util.d/validate-worker-lifetime.sh`. A contract that asserts one of them reads the stdout stream.
9. `docs/common.md` › "Environment Files" does not state that a value with spaces in a `.env` file must be quoted. An unquoted value is executed as a command, and the boot aborts with exit code 127.
10. The nginx worker processes make their environment unreadable. A scan of process environments inside the container reads the nginx master, supervisord and every other process, never the workers.
11. `docs/nginx.md` › "Basic Authentication" promises that the error pages stay reachable without credentials; no contract covers that promise yet.
12. The row `NGINX_CLIENT_MAX_BODY_SIZE` of `docs/nginx.md` says it sets `client_max_body_size` without naming the mode. The plain nginx image renders the directive in proxy mode only; static mode has none.
13. The marker `feat-*` is documented in the migration guide of 2026-11-17 and in the skill. The marker table of `docs/common.md` › "Filename Markers" has no row for it.

## Undocumented behaviour (found by the coverage check, 2026-12-18)

| # | Behaviour | Note |
|---|---|---|
| 1 | An image without `container/entrypoint/image-env.sh` boots cleanly. | The optional file is absent, and nothing else changes. |
| 2 | Managed workers keep the default dispositions for `SIGINT` and `SIGQUIT`. | The wrapper passes both through with the shell defaults. |
| 3 | Boot-level pass-through tolerates a leading zero in `*_WORKER_STOP_WAIT_SECS`. | The pass-through path does not validate the shape. |
| 4 | The log-line formats of `limit-worker-lifetime` (armed, recycling, grace expired). | Three consumer-visible line formats. |
| 5 | The boot log announces the exact command arguments. | The log line quotes the command before the exec. |
| 6 | The supervisor program of gunicorn pins `environment=HOME` to the www-data home. | A rendered supervisor setting. |
| 7 | `/usr/local/lib/node_modules` belongs to `www-data`. | An ownership fact of the node-nginx image. |
| 8 | The record file of the compiler deprecation and its record-once semantics. | The guide describes the warning, not the record mechanics. |
| 9 | A `PROXY_<KEY>_COMMAND` delivered by an env file is a full citizen. | The documentation states the container environment only. |
| 10 | In static mode a proxy command from a `.env` file is ignored without a trace. | The static-mode mirror of item 9. |
| 11 | A carriage return in a proxy command aborts the boot. | The documentation names line breaks; the carriage return is a separate case. |
| 12 | A regular variable reaches a `docker exec` shell that runs as `www-data` with an empty stderr, and the 401 challenge carries exactly one `WWW-Authenticate` header. | Two exact wire-level observations. |
| 13 | The function-level edge cases of the previous unit tier. | openssl unavailable, `mask_var` internals, the registry of `default_var`, unknown markers, work-data staging sync, mount-guard listing, read-only ownership warnings. |

The suite asserts only documented behaviour. Each item needs a documentation statement before it gets a contract.

## Accepted limitations

- The outside-probe 403 promise of the php-nginx `/fpm-ping` opt-out is not testable from inside the container. The contract asserts the in-container success and the rendered access rule.
- The php-nginx package `mesa-vulkan-drivers` is not asserted: it ships no checkable binary, and the suite never compares package lists (D9).
- The build-log `[DEPRECATION]` lines of the python compiler migration are not asserted; the boot warning is the reliable half, per the guide.
- The exec pass-through of `limit-worker-lifetime --lifetime 0` is asserted by exit code and output, not by process-tree identity.
- Real downstream project repositories are not test inputs; `tests/README.md` documents a manual procedure instead (D22).
- The compare mode is a reporting tool; it does not fail a run on regressions (D19).
- The CI-side halves of tasks 1.3.2 to 1.3.4 complete when the maintainer pushes the branch. Local validation is actionlint plus the same commands run locally.
- A scan of process environments inside a container cannot read the environment of the nginx processes: nginx overwrites its own environment block with its process title. The secret-isolation contract asserts the environment that supervisord and every other process inherited, and that the nginx workers' blocks are the only unreadable ones.
- The build of `src/php-nginx/7.4` fails at the `apt upgrade` step of the installer since bullseye reached its end of life: the security mirror no longer serves the packages the base image lists. The failure exists without this plan. The 7.4 image is out of scope of the suite.
- Consumer images that run `init-build-env` are never served from the layer cache, because the build-mode marker carries a timestamp: every run of the build-mode contracts builds them again (about 40 s per run).
- The worker-lifetime recycling contract takes at least the smallest budget, one minute, plus its poll deadline. The suite runtime budget accounts for it (S7 target).

## Decisions that must not be reopened casually

| # | Decision |
|---|---|
| D1 | The suite lives under `tests/`; the plan lives in `ideas/test-refactor/plan/`. |
| D2 | Host-side runner: Node.js `node:test`, plain `.mjs`, no third-party npm package; Node 22+ locally, Node 24 in CI through `actions/setup-node@v7`. |
| D3 | bats-core from the pinned official image, copied into a throwaway image; bats never on the host. |
| D4 | Four builds in scope, one source directory each; php-nginx 8.2 deferred; `src/php/` out of scope. |
| D5 | CI on `pull_request` and `push` to `main`, own workflow, no publish gating, `linux/amd64`. |
| D6 | shellcheck and actionlint from pinned images; gate `tests/`, report-only `src/`. |
| D7 | The documentation is the specification; a disagreement stays red until a human decides. |
| D8 | No recorded expectations, no update command. |
| D9 | The suite asserts only what the images own. |
| D10 | Each fact once, on the reference image; per-image contracts only for documented differences. |
| D11 | Deterministic inputs, no output scrubbing; copy-in, dead loopback upstreams, `--network none`. |
| D12 | Live boots and attached runs; separate streams. |
| D13 | The warning set is part of a contract; literal markers; stable phrases. |
| D14 | Failure output: contract, expected, actual, one re-run command. |
| D15 | Skips carry reason and date; the summary lists them; no automatic retry. |
| D16 | Image build parity with the release tooling; `nl-test/` tags; never push. |
| D17 | Suite-wide container naming and labeling; per-test cleanup; leftover sweep; `--keep`. |
| D18 | The directory layout of [`04-01-suite-layout.md`](04-01-suite-layout.md). |
| D19 | Compare mode and discovery diff as a reporting tool; no golden tier. |
| D20 | The coverage ledger as the static check of S4. |
| D21 | Clean room: implementers never read the former suite; only reviewers use the external copy, in phase 5. |
| D22 | Out of scope and deferred: the 8.2 php-nginx build, other published tags, other architectures, publish gating, per-commit tags, the delivery-model change, real downstream repositories as inputs. |
| D23 | `patch` is an explicit default dependency of every image (the default dependency list of the installer), as `less` is. The note `docs/breaking-changes/2026-12-16-apt-install-without-recommends.md` is corrected; the contract asserts the presence of `patch`. Reason: the note said `patch` was gone from all images; measured, it was gone from nginx and node-nginx only (php-nginx ships it with its base image; python-nginx keeps it through `build-essential` → `dpkg-dev` → `patch`). The maintainer decided on 2026-12-18: the images become consistent. |
| D24 | A template that contains `[[DEBUG_VARS]]` stops the boot. The image was fixed on 2026-12-18: `render_template_with` ends the boot with the exit code of the render engine and writes no output file. Before, the boot continued with an empty rendered file. |
| D25 | Snippets in `nginx/location/` (root-location snippets) are a feature of the runtime images. The plain nginx image in static mode has no root location block and includes no such snippet. The documentation was corrected: `docs/nginx.md` section 1.3 is titled "Root Location Snippets (Runtime Images Only)". |
| D26 | The development scaffolding creates an empty `certs/` directory. The image was fixed, and the contracts were aligned, on 2026-12-18. |
| D27 | After a fatal supervised program the container exits with code `70`. `tini` is PID 1 of every image and is installed by the installer; a script of the image starts supervisord, forwards the stop signals and exits with `70` when the crash listener left a marker, otherwise with the exit code of supervisord. The script is `/container/bin/run-supervisor`, shipped in `src/_common/v1/container/bin/`. The marker is `/run/container-crashed-on-fatal`, written by `/container/bin/supervisor-crash-on-fatal` before it requests the shutdown. `run-supervisor` removes a stale marker at start, because a restart reuses the writable layer of the container. The command of every in-scope image is `CMD ["tini", "-g", "--", "/container/bin/run-supervisor"]`. The entrypoint is unchanged. |
| D28 | `DOCKER_SERVICE_ABS_PATH` ends without a trailing slash. The two examples of `docs/common.md` were corrected. |
| D29 | `pip` on python-nginx is environment-wrapped and runs as `www-data`, as the documentation promises. The image was fixed: the pip upgrade runs inside the installer through `--exec-after-dependencies`, before the installer generates the wrappers. |
| D30 | The file iterator of the entrypoint (`for_each_filtered_file_in_dir`) passes `-mindepth 1`, so the start directory is never offered as a template. The fix of D24 made this latent defect fatal. |
| D31 | Documentation conventions stated on 2026-12-18: an aborted boot exits with code `1`; `NGINX_KEEPALIVE_TIMEOUT` is, when omitted, the sum of the proxy connect, send and read timeouts in seconds. |

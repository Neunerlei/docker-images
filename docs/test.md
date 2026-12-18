# The test suite

The repository ships a three-tier test suite under top-level `tests/`: unit tests against the real entrypoint functions, golden captures of every scenario's rendered output, and integration tests against live containers. Bash and [bats-core](https://github.com/bats-core/bats-core) end to end. It runs on any machine with Docker and in CI as a pull-request guard.

> **Scope:** how the suite works and how to extend it. What it verifies — the entrypoint, container modes, customization, read-only operation — is documented once in [Shared Concepts](./common.md); repository conventions live in [Contributing](./contributing.md).

## Why the images are testable

The images are configured entirely through environment variables and mounts: the entrypoint reads the environment on every boot, renders every config file from templates, and finally `exec`s the container command. Two properties of the code turn that into testability:

- The entrypoint runs all of its steps and then `exec`s whatever command it receives. Hand it a probe instead of a service, and the complete post-boot state is observable from inside the container. No image modification, no test hooks in shipped code.
- `util.d/` and `legacy.d/` are function libraries. Nothing executes at source time, so tests can source the shipped files and call real functions directly, in the exact environment the image provides.

The suite never modifies image sources to make things testable. Everything it observes is reachable through env vars, mounts and `docker run`.

## The three tiers

| Tier | Command | What it checks | Why this shape |
|---|---|---|---|
| Unit | `tests/run.sh unit` | Real functions from `util.d/`/`legacy.d/`, plus the legacy-layer mapping check | Fast and precise: a function contract breaks, one test goes red. Runs inside the image so the functions see their production dependencies. |
| Golden | `tests/run.sh golden` | The full rendered surface: boot log, nginx config, supervisor config, env snapshot, ownership, checksums | A scenario fixes the inputs (env + mounts); the capture records the outputs. Diffing makes every rendered byte a regression test without per-field assertions. |
| Integration | `tests/run.sh integration` | Live behavior a capture cannot prove: an auth hash actually authenticates, a redirect actually redirects, an abort actually exits 1 | Boots real containers and asserts responses. The scenario data is the same files the golden tier consumes, so both tiers always describe the same boot. |

Bats-core is the only tooling added: a single bash project that runs wherever bash does, no compilation, no host dependencies. The pin (version + sha256) is downloaded on demand and checksum-verified, so the assertion engine cannot drift. The rest is bash driving docker directly. The suite's only network use is image pulls plus that one tooling download.

## Directory anatomy

```
tests/
├── run.sh                      # entry point: tiers, flags, the leftover-container sweep
├── lib/                        # host-side harness
│   ├── helpers.bash            # logging, sweep, readiness gates, the scenario parser
│   ├── build-image.sh          # docker build with release-tooling parity
│   ├── capture.sh              # boot one scenario/mode, collect, split, normalize
│   ├── probe.sh                # runs INSIDE the container, prints the sections
│   ├── normalize.sed           # the single volatility list (see Golden tier)
│   ├── bats.sh                 # pinned bats-core: download, checksum, cache
│   ├── integration-helpers.bash # boot/curl helpers loaded by every expect.bats
│   └── resolve-source-image.js # CI only: resolve the exact SOURCE_IMAGE tag
├── unit/                       # Tier 1: bats files run inside each image
│   ├── helpers.bash            # sandbox + "source the real files" bridge
│   ├── *.bats                  # one file per util.d/legacy.d subject
│   └── fixtures/               # real bind mounts for the mount-guard test
├── scenarios/<name>/           # Tier 2 + 3 input: data, not code
│   ├── scenario.conf           # required declaration
│   ├── env, docker-args, files/, Dockerfile   # optional inputs
│   ├── expect.bats             # optional Tier 3 assertions
│   └── golden/<image>/<mode>/  # recorded capture sections (committed)
├── .cache/                     # gitignored: bats pin, capture caches
└── .parity/                    # gitignored: one-time main-parity workspace (see History)
```

| I want to | Start at |
|---|---|
| run the suite | `tests/run.sh --help` (the header comment is the usage) |
| know what a capture records | `tests/lib/probe.sh`, the section collectors |
| follow a capture from boot to diff | `tests/lib/capture.sh` |
| add or change a scenario | the [scenario reference](#scenarios-are-data-not-code) and any existing `tests/scenarios/*/scenario.conf` |
| decide whether a diff is volatility | `tests/lib/normalize.sed`, every entry carries its reason |
| unit-test a util.d function | `tests/unit/helpers.bash` and an existing `tests/unit/*.bats` |
| assert live behavior | `tests/lib/integration-helpers.bash` and an existing `expect.bats` |
| test a new image in CI | [CI](#ci) |

## Running the suite

```bash
tests/run.sh unit              # Tier 1 + the legacy-layer mapping check
tests/run.sh golden            # Tier 2: capture every scenario, diff against goldens
tests/run.sh golden --update   # re-record goldens (only after reviewing a diff)
tests/run.sh integration       # Tier 3: expect.bats on the host, live containers
tests/run.sh all               # the three tiers in order
tests/run.sh bats-pin          # ensure the pinned bats-core exists (CI warm-up)
```

Global flags go before the subcommand; anything after the subcommand is forwarded to it (currently `golden`'s `--update`).

| Flag | Effect |
|---|---|
| `--only-image <name>` | Restrict every tier to one image. Validated against the suite's image list, so a typo fails loudly instead of silently running nothing. |
| `--image <name>=<ref>` | Use a pre-built tag for that image (repeatable). Iterate on tests without rebuilding. |
| `--tree <path>` | Source tree the default images build from (default: this checkout). Point it at a worktree to build another branch with the same tooling. |
| `--label <name>` | Suffix for test container names and tags. Keeps parallel sessions out of each other's way. |
| `--no-cache` | Build the default images with `docker build --no-cache` (full rebuild without layer reuse). The default already rebuilds on every run — BuildKit's layer cache makes an unchanged rebuild take seconds — so this flag exists only for the rare case where the cache itself is suspect. |

Every container and image the suite creates carries the `nl-test/` prefix or the `nl-test=1` label, and `run.sh` sweeps labeled leftovers before and after each run. Local test images are always tagged `nl-test/<image>:...`, never `neunerlei/*`: a local `neunerlei/nginx` tag would shadow the registry image for every other project on this machine that builds `FROM neunerlei/...`. The build library refuses such tags outright.

## Building the images under test

`tests/lib/build-image.sh` mirrors the release tooling's `docker build` invocation exactly: build from the resolved version directory, `--build-context common=<tree>/src/_common`, `--progress=plain`, `--build-arg SOURCE_IMAGE=<ref>`. For image types with a shared layer it adds `--build-context image-common=<tree>/src/<image>/_common`, and only when that directory exists — the same rule the release tooling follows, because docker refuses a named context whose directory is missing even when the Dockerfile never references it. That parity is the point: what the suite tests must be what the publish pipeline ships, byte for byte in tooling.

The version-directory fallback behaves like the release tooling's path resolution: the requested version maps to the newest version directory that is not newer than the request, so `php-nginx 8.5` builds from the `8.2` directory while consumers can already ask for 8.5. `latest` resolves to the newest directory.

The `SOURCE_IMAGE` base image tag has two derivation paths:

- Locally (the default path in `run.sh`): derived from the source-image table in `build-image.sh` as `<namespace>/<name>:<version>-<filter>`, mirroring the publish workflow's inputs. The table is kept in sync with those workflows by hand. No registry tag listing happens here; `docker build` fails loudly when the derived tag does not exist.
- In CI: `tests/lib/resolve-source-image.js` calls the release tooling itself (`docker-version-utils.js`, the same tag-discovery chain the publish pipeline uses) and hands the resolved exact tag to `--source-image`. Version logic exists once, in the release tooling.

Builds are pinned to `linux/amd64`. The release images publish multi-platform, but captures must be comparable on every development machine, so the suite fixes the architecture instead of matching the host.

## The capture pipeline

```mermaid
flowchart TB
    CONF["scenario data<br/>scenario.conf + env + docker-args"] --> CAP
    IMG["image under test<br/>nl-test/* tag"] --> CAP
    CAP["lib/capture.sh<br/>parse scenario, assemble docker run"] --> STATIC["static: attached run,<br/>entrypoint steps then exec the probe"]
    CAP --> LIVE["live: attached background run,<br/>readiness gates, probe via docker exec"]
    STATIC --> RAW["raw/ streams, one file per pipe"]
    LIVE --> RAW
    RAW --> SPLIT["split at section delimiters,<br/>one file per section"]
    SPLIT --> NORM["normalize.sed,<br/>the single volatility list"]
    NORM --> SECS["sections/: the only diffed part"]
    SECS --> CMP{"diff against<br/>golden/&lt;image&gt;/&lt;mode&gt;/"}
    CMP -->|"byte-identical"| PASS["pass"]
    CMP -->|"differs"| REVIEW["review the diff"]
```

The probe (`tests/lib/probe.sh`) is bind-mounted read-only at `/nl-test/`, a neutral path the image knows nothing about. It is never baked into the image, which is what lets the same probe run against any build and makes captures comparable at all.

The probe prints its observations as delimited sections on stdout, one delimiter line per section: `===== nl-test-section: <name> =====`. The delimiter doubles as the file name in the capture directory. A delimiter appearing on stderr is a probe bug and fails the capture loudly; a failing collector degrades to a marker line inside its section, never to a truncated capture.

The two modes answer different questions:

- **Static**: `docker run` attaches the container and passes the probe as the command. The entrypoint runs every step, then `exec`s the probe, so the container filesystem is in the exact post-boot state. Everything before the first delimiter on each stream is the entrypoint's own boot log, recorded as the `stdout`/`stderr` sections; the command's exit code becomes the `exit-code` section.
- **Live**: the container boots normally (the entrypoint `exec`s supervisord), and the probe runs afterward via `docker exec` alongside the services. Static sections are captured the same way, plus the live-only ones. The boot runs attached in the background rather than detached with a later `docker logs`: docker logs merges the container's stdout and stderr pipes, and the interleaving of two pipes is scheduler-dependent. Attached, each stream lands in its own single-pipe file and stays order-deterministic.

Live captures poll readiness in gates, in order:

1. Every supervised program reports RUNNING (`wait-running=false` swaps in a soft gate that only waits until supervisorctl is reportable at all, for scenarios where programs legitimately stay in BACKOFF/FATAL).
2. HTTP answers with any response. The poll accepts 4xx/5xx on purpose: a 401 from an auth scenario proves readiness just as well as a 200. `wait-http=false` skips this gate for scenarios without a web server.
3. The stability window (`stability=<seconds>`), opt-in: a bounded poll that records whether the container stayed up, as a verdict in `stability.txt`.

Gating on the supervisor state transition before polling HTTP keeps the boot log causal: boot lines, RUNNING lines, then request lines. That ordering is what makes the logs sections byte-stable.

The captured section set is the capture format:

| Section | Mode | Content |
|---|---|---|
| `argv` | both | The arguments the command received, one per line |
| `nginx-T.conf` | both | Fully expanded nginx configuration |
| `supervisor.conf` | both | Main supervisor config plus every conf.d program, sorted |
| `image-config.txt` | both | Rendered image-specific config (gunicorn, php ini/fpm) |
| `vars.sh` | both | The exported variable snapshot for later RUN steps. Holds UNMASKED values by design. |
| `passwd` | both | The www-data entry and id resolution |
| `ownership.txt` | both | Owner/group/mode of the user-owned directories, sorted, no timestamps |
| `work-data.checksums` | both | Sorted md5 list of the work data |
| `htpasswd.txt` | both | Generated basic-auth password files (hashes normalized) |
| `exit-code` | static | The container command's exit code |
| `stdout`, `stderr` | static | The boot-log preamble per stream |
| `supervisor-status` | live | `supervisorctl status` |
| `process-env` | live | Per program: user, group, HOME from the process itself |
| `exec-shell-env` | live | HOME/identity of the exec context (plain shell and `gosu www-data` CLIs) |
| `http.txt` | live | Status line and behavior headers of the probed paths |
| `logs`, `logs-stderr` | live | The container's own streams, boot log included |
| `probe-stdout`, `probe-stderr` | live | Normally empty preambles of the exec'd probe |

After splitting, every section goes through one normalization pass with `tests/lib/normalize.sed`, and the recorded goldens go through the same pass at `--update` time, so both sides of every diff are normalized identically. Nothing is normalized anywhere else in the suite.

## Scenarios are data, not code

A scenario is a directory under `tests/scenarios/<name>/`. The tiers read the same data, so a scenario declared once is captured in Tier 2 and asserted in Tier 3. Everything except `scenario.conf` is optional:

| File | Required | Role |
|---|---|---|
| `scenario.conf` | yes | Key=value declaration, parsed into the `SCENARIO_*` contract |
| `env` | no, auto-detected | Passed to `docker run --env-file`; values are taken verbatim, no shell quoting |
| `docker-args` | no, auto-detected | Extra `docker run` arguments, one shell-expanded line each; `${SCENARIO_DIR}` resolves to the scenario dir |
| `files/` | no | Content to bind-mount; mount lines in `docker-args` reference it via `${SCENARIO_DIR}` |
| `Dockerfile` | no | Build-time scenario: built ON TOP of the image under test (`ARG BASE` / `FROM ${BASE}`), the derived image is captured |
| `expect.bats` | no | Tier 3 assertions; its presence opts the scenario into the integration tier |
| `golden/<image>/<mode>/` | recorded | The Tier 2 expected sections for this image and mode |

A minimal complete `scenario.conf`:

```bash
# tests/scenarios/<name>/scenario.conf — key=value lines, '#' comments.
images=nginx               # images this scenario runs on (space separated)
modes=static live          # capture modes (default: "static live")
http-probe=/               # extra live GET paths, repeatable; "/" is always probed
```

The full key reference (parsed in `nl_parse_scenario_conf`, `tests/lib/helpers.bash`; unknown keys fail the run):

| Key | Meaning |
|---|---|
| `images` | Space-separated image names the scenario applies to |
| `modes` | Capture modes, default `static live` |
| `env` | Env file, relative to the scenario dir (default: `env` when present) |
| `docker-args` | Docker-args file, relative to the scenario dir (default: `docker-args` when present) |
| `legacy-layer` | `legacy.d/` file name(s) this scenario covers; checked by the mapping check |
| `http-probe` | Repeatable. Extra GET paths for the live HTTP section (default: `/`) |
| `command` | Container command, shell-quoted so argument boundaries stay exact |
| `command-mode` | `probe` (default) or `container`, see below |
| `dockerfile` | Scenario Dockerfile to build on top of the image under test |
| `wait-http` | `false` skips the HTTP readiness gate (worker scenarios) |
| `wait-running` | `false` swaps the strict all-RUNNING gate for the soft reportable gate |
| `stability` | Seconds of bounded stay-up poll after readiness; verdict in `stability.txt` |
| `timeout` | Capture timeout in seconds for this scenario (an explicit `--timeout` flag wins) |

The `command` mechanics deserve their why. By default (`command-mode=probe`), the capture runs `/nl-test/probe.sh static <command...>` as the container command: the entrypoint execs the probe, and the scenario command rides along as the probe's `argv` section. The legacy single-string fallback, however, only triggers when the first command argument is not an executable, and the probe path is an executable. A scenario that needs to observe that fallback therefore declares `command-mode=container`: the scenario command IS the container command, and the capture is the boot log plus the command's own stdout, stderr and exit code, which is precisely the observable there.

## Tier 1: unit

The pinned bats-core (version and sha256 in `tests/lib/bats.sh`) is downloaded on demand into the gitignored `tests/.cache/` and reused from there. Host and container use the same pin, so an assertion can never pass on the host and fail inside the image because of a bats version difference.

Unit tests run INSIDE a throwaway container per image rather than on the host, because the functions under test mutate the filesystem (compat bridges symlink real paths, auth files are written, work-data syncs move directories) and need the image's production dependencies: `findmnt`, `openssl`, `gosu` and the www-data user. The tests and bats are bind-mounted read-only at neutral `/nl-test/*` paths, so nothing of the suite can be mutated.

The image entrypoint is bypassed (`--entrypoint /bin/bash`): a boot would run all entrypoint steps and dump their log into the TAP stream. Instead, each test sources the real shipped files from `/container/entrypoint/util.d/` and `legacy.d/` and sets up exactly the environment the function contract requires. A drift between tests and shipped code is impossible; the unit under test is the file the image ships.

`tests/unit/helpers.bash` provides the bridge: `nl_unit_source` sources a real implementation file, `nl_unit_sandbox` creates a fresh per-test directory under /tmp that `nl_unit_teardown` removes, and `nl_unit_capture_stderr` runs a command in-process. The last one exists because bats' `run` executes in a subshell, which would swallow the global mutations the legacy fallbacks perform (they rewrite the global `entrypoint_command` array; capturing that mutation IS the assertion).

Every unit file runs inside EVERY image, so a file whose subject ships in one image only would fail its `nl_unit_source` in the others. Such a file skips itself instead: the first statement of its `setup()` checks the subject file under `UNIT_ENTRYPOINT_DIR` and calls bats' `skip` when it is missing — the way `tests/unit/proxy-command.bats` does for its nginx-only `util.d/proxy-command.sh`. Run the unit tier for EVERY image (`tests/run.sh unit`, no `--only-image`) before a new unit file is pushed: `--only-image` hides exactly this.

The unit container also gets a real host bind mount at `/etc/ssl/certs` (from `tests/unit/fixtures/`), so the legacy mount guard can classify an actual mount by findmnt's SOURCE shape rather than a simulated one. Hiding the CA bundle is harmless: unit tests make no network use.

The tier opens with the legacy-layer mapping check (`nl_check_legacy_layer_coverage` in `run.sh`), before any container starts. It is static repository data, costs nothing, and enforces the mapping in both directions: every file in `legacy.d/` must be referenced by at least one scenario's `legacy-layer=` tag, and every such tag must point at an existing file. A layer cannot land without a scenario exercising it, and removing a layer forces its scenarios to be removed with it. A layer's `until:` date is permission, not obligation: removal is allowed any time after it, an untouched layer may stay longer.

## Tier 2: golden

A golden is the `sections/` output of one capture, committed under `golden/<image>/<mode>/` inside the scenario directory. The cells are per image because the per-image overlays (a php ini template, a node service file, a proxy snippet) are exactly what drifts between images; the duplication is cheap and each diff reads in image context.

Recording is deliberate, never incidental: run the tier, review the diff it reports, and only then `tests/run.sh golden --update`. The goldens are reviewed like code in PRs. Never re-record to make a red run green without understanding the diff.

The determinism contract: `tests/run.sh golden` twice in a row must be green both times, on any machine. A red second run means something volatile leaked into a capture. The fix is in the probe or in `normalize.sed`, never in an edited diff. Two mechanisms keep captures stable:

- Normalization. `tests/lib/normalize.sed` is the ONLY place volatile values are normalized, one commented entry per volatility class: resolver addresses (normalized by context, not by value), salted password hashes, PIDs, log timestamps, certificate material, and host bind-mount ownership — an `ownership.txt` entry whose owner/group are NUMERIC ids (an id nothing in the container resolves to can only be a file bind-mounted straight from the machine running the suite) collapses mode+owner+group into the `<NL-TEST-BIND-MOUNT-OWNER>` placeholder; the path stays visible, and entries with named owners (`root`, `www-data`) stay fully visible because the name resolution IS the image's ownership behavior. Every entry states what is volatile and why; adding an entry to make a diff disappear is the one forbidden move. Values that would only pollute are dropped at the source instead (the HTTP collector keeps behavior headers and discards `Date`).
- Scenario mounts over entrypoint-repaired paths. The ownership normalization above only covers files whose in-container owner stays a NUMERIC (host) id. Bind-mounting a host directory onto a path the entrypoint CHOWNS to a named user (anything in the `user_owned_directories_registry`: `/var/www/html`, `/var/www`, `/container`, …) defeats it: the chown lands on the repo fixture through the mount (mutating the working tree — git does not track ownership, so the next checkout behaves differently) and the fixture's host-side file MODES (checkout-umask dependent: 664/775 vs 644/755) surface in `ownership.txt` as named-owner entries that normalization cannot touch. Hide such paths with `--tmpfs` instead (see `env-file-node-web-command`); the same mode leak is why scenario Dockerfiles pin every `COPY` with `--chmod`.
- Sorting at the source. Unordered output (variable snapshots, find listings, checksum lists, conf.d files) is sorted in the probe before it is written, not normalized afterward.

A scenario that needs a backend that is down points its proxy key at a loopback address with an explicit port nothing listens on (for example `127.0.0.1` with port `9`), never at a hostname. An IP in the `$upstream` variable is not resolved at all — nginx answers `502` by connection refused in under a millisecond, on every machine. A hostname, however nonexistent (`*.invalid`), is resolved at request time through the machine's resolver: when that resolver is slow or drops answers, nginx waits out its `resolver_timeout` (5 s) while the capture's clients (`curl --max-time 2`/`5`) give up first — the readiness polls abort as `499`, the HTTP collector records `!! request failed`, and the whole capture becomes a timing race that drifts machine by machine. The explicit port matters too: the default upstream port is 80, which is nginx itself inside the container — a proxy loop. The scenarios that exercise a dead upstream (`proxy-mode-multi`, `env-file-upload-size-proxy`, `basic-auth-per-proxy`, `proxy-command-env-file-proxy`) all follow this rule.

Scenario credentials are throwaway. Clear passwords appear unmasked in the captured variable snapshot by design: that snapshot exists to hand real values to later RUN steps, so masking it would lie about the image's behavior. Only synthetic values may therefore ever appear in a scenario env file.

### Goldens are version agnostic

A golden records what our images DO, not which upstream patch the base image happened to carry when it was recorded. The suite builds from floating source tags (`library/nginx:1.29-trixie`), which move with every upstream patch release — if version numbers were recorded data, an upstream release nobody made could turn the suite red, or tempt a silent `--update` that records somebody else's patch bump.

The mechanism is one normalization class in `lib/normalize.sed`: the VALUE of every variable whose name ends in `_VERSION`, `_RELEASE`, `_SHA256` or `_URL`, plus exactly `GPG_KEY`, `GPG_KEYS` and `PHPIZE_DEPS` (the base images' upstream bookkeeping — `NGINX_VERSION`, `PHP_URL`, `PYTHON_SHA256`, `DYNPKG_RELEASE`, …; `PHPIZE_DEPS` is the official PHP image's build-dependency list, which changed with the `pkg-config` → `pkgconf` rename), collapses to `<NL-TEST-UPSTREAM>` in the three shapes such values appear in (the `export NAME=…` snapshot line, the `- Exporting variable: NAME="…"` boot-log line, and a bare `NAME=…` assignment dump), plus gunicorn's `Starting gunicorn <version>` banner. The NAME stays visible: a renamed or vanished variable still diffs. What the class does NOT cover is asserted elsewhere or stays visible on purpose — the resolver list, for instance, has its own context-anchored rule, and the explicit-list scenario asserts its exact servers in Tier 3.

The flip side is a naming ban: `src/` must never DEFINE a variable with one of these names, or the normalizer would silently hide that value from every golden diff — a real behavior change carried in it would become unreviewable. `nl_check_src_version_suffix_guard` (in `tests/run.sh`, runs at the top of the unit tier) statically fails the run when such a definition appears in `src/`. A future variable that legitimately needs such a name is exempted in the guard's allowlist — one `<path>:<line>` entry with a comment saying why the name is safe despite hiding its value. Because goldens are version agnostic, an upstream patch bump needs no golden re-record at all; the proof is part of the suite's history: goldens recorded from one patch tag pass unchanged against builds from an older one.

## Tier 3: integration

Integration scenarios carry an `expect.bats`, and the pinned bats runs ON THE HOST over each scenario-image combination (selected via `NL_TEST_*` environment variables that `run.sh` hands over). The assertions are plain bats tests backed by `tests/lib/integration-helpers.bash`:

```bash
#!/usr/bin/env bats
load '../../lib/integration-helpers'

setup()         { nl_int_load_state; }  # reload boot facts in each test process
setup_file()    { nl_int_boot; }        # boot the scenario's live container once
teardown_file() { nl_int_teardown; }    # remove containers + state file

@test "GET / without credentials answers 401" {
    [ "$(nl_int_curl_status "/")" == "401" ]
}
```

The state-file hand-off is the one non-obvious mechanism. bats runs `setup_file`, every `@test`, and `teardown_file` in separate bash processes, so variables set during the boot are invisible to the tests. The boot helpers therefore write their facts (container name, static exit code, stream dir) as key=value lines to a small state file under /tmp, and each test's `setup()` loads it back via `nl_int_load_state`. Values never contain `=`: container names are sanitized, exit codes are numeric, paths are plain.

Container lifecycle mirrors the capture harness: `nl_int_boot` starts the container detached with the scenario's env and docker-args, then applies the same readiness gates the live captures use. Scenarios whose observable is an abort use `nl_int_run_static` instead: an attached run whose exit code and streams are recorded. Every container carries the `nl-test=1` label, teardown removes containers and state files, and the `run.sh` sweep catches anything a hard kill leaves behind.

All waiting is bounded polling with deadlines, never fixed sleeps. Curl runs inside the container (`docker exec`), so there is no host port mapping and no port juggling: identical answers on every machine. Helpers cover status codes and response headers, with optional basic-auth credentials, which is how the auth matrix (401 without credentials, 200 with the right ones, 401 for a wrong password) is asserted against the live server.

**`docker exec` gotchas** (all three have produced silently-vacuous or self-defeating tests in this suite — each has live examples in `worker-mode`/`basic-auth-global`'s `expect.bats`):

- `docker exec` **without `-i` does not attach stdin**. A script piped as `docker exec … bash -s <<'EOF'` never reaches the container: bash reads EOF, runs nothing, exits 0 — and assertions on empty output pass vacuously. Always `docker exec -i … bash -s`.
- An exec session **carries the container's configured environment** (the documented `printenv` troubleshooting probe). A `/proc/<pid>/environ` leak scan must skip its own pid (`self="$$"`), or it finds the credentials it is looking for in its own scanner.
- A scan loop piped into its matcher (`for …; done | grep …`) scans its own pipeline: bash forks the pipeline members before the `/proc` glob expands, so those children — inheriting the exec env — land inside the scanned set, and `$$` in a pipeline subshell stays the parent's pid. Collect inside the loop, grep after it.

Scenarios that declare a `Dockerfile` (the `dockerfile=` key) are build-time scenarios: the Dockerfile is built ON TOP of the image under test (`ARG BASE` / `FROM ${BASE}`) and the DERIVED image is booted and asserted, because the behavior under test — typically build-time `RUN` steps — only exists in the derived image. Both tiers share one builder (`nl_build_scenario_image`), under a per scenario/per image/per label tag (`nl-test/scenario/<name>:<image>-<label>`), so the golden tier captures and the integration tier boots the same derived image and a multi-image scenario never overwrites its own tag from image to image. The Dockerfile's own `RUN test …` statements double as the assertions: a failing build fails the tier.

## CI

CI is a pull-request guard only. There is deliberately no push or schedule trigger: the publish pipelines own push and scheduled builds, and the test suite never pushes images. Docker Hub credentials do reach the engine, but pull-only: the login step authenticates the buildkit builder image and the source image, because GitHub-hosted runners share egress IPs and anonymous pulls fail intermittently on the shared per-IP rate limit.

`.github/workflows/tests-engine.yml` is the reusable engine, the counterpart of the release `build-engine.yml`: checkout, log in to Docker Hub (pull-only, see above), resolve the exact `SOURCE_IMAGE` tag through the release tooling, expose the Actions runtime to the `gha` cache backend (`crazy-max/ghaction-github-runtime` — required because the build runs from an inline `run:` step, which does not receive the cache credentials the official docker actions get), buildx build (amd64, GitHub Actions cache scoped per image and week, `nl-test/*` tag, no push), warm the bats pin, then run all three tiers via `run.sh --only-image <image>`.

Each image has one thin caller, `tests-<image>.yml`, triggering on `pull_request` with global paths (`src/**` and `tests/**`): a common-layer or test-harness change must test every image. Adding the test workflow for a new image means copying one caller file, adjusting its `with:` block (the same source-image values its publish workflow passes; the version line under test is derived from the newest version directory under `src/<image>/` via `tests/lib/resolve-latest-source-version.js`, so there is no version to bump), then adding the image to `SUITE_IMAGES` in `tests/run.sh` and to the source-image table in `tests/lib/build-image.sh`. The legacy `src/php/` images are out of scope and have no test workflow.

## History

> **History note:** the suite was built alongside the `feature/basic-auth` branch. Before the goldens were recorded, a one-time main-vs-branch parity run validated the branch: the capture tooling ran every scenario against a main build and a branch build (synthetic scenarios plus real consumer setups), and every diff was reviewed against an explicit expected-diffs allowlist, with a run-over-run determinism check on top. That workspace lives gitignored under `tests/.parity/` and is not part of the committed suite; the same comparison remains re-runnable against any two tags via `--tree` and `--image`. The design rationale lives in `docs/proposals/2026-11-12-test-suite-implementation-plan.md`.

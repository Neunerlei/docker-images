# 4.5 Feature Coverage

This page lists the documented behaviours the feature contracts cover, grouped by the eleven areas of phase 3. Each row names the documentation that states the behaviour and the contract file that will cover it. The tables point; they do not copy the documentation.

Rules for this page:

1. A contract is written from its documentation pointer, not from this table's wording.
2. One behaviour, one contract file (D10). When two documents state one fact, both appear in the pointer.
3. A behaviour without a documentation statement gets no row, and later no contract (D7).
4. The sub-phases of phase 3 are parallel, because their files are disjoint.
5. A pointer names the heading text without trailing marker tags and without bold markers. Four headings of `docs/nginx.md` carry the marker tags. A pointer may also name a table row (a variable name) when the documentation states the behaviour in a variable table; the format is `file › "heading" › row VARIABLE`.
6. A contract asserts a formula only when the documentation states the formula (D31).

Pointer format: `file › "heading"`. Build column: the build the contract runs on.

## Area 3.1 — Boot modes and the container command

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| `ENVIRONMENT=development` plus an empty custom mount scaffolds the customization skeleton on boot | `docs/common.md` › "The ENVIRONMENT Switch"; `docs/common.md` › "The Custom Directory" | `features/common/dev-scaffolding.test.mjs` | nginx |
| `reload-supervisor` applies changed supervisor configuration without a container restart | `docs/common.md` › "Utility Commands" | `features/common/reload-supervisor.test.mjs` | nginx |
| A supervisor program that fails repeatedly exits the whole container with code `70` (no dead worker hides) | `docs/common.md` › "Supervisor and Fatal Failures"; `docs/node-nginx.md` › "Automatic Container Restart on Fatal Failures" | `features/common/fatal-exit.test.mjs` | nginx |

Command handling (exact argv, single-string fallback) is a migration contract; see [`04-04-migration-contracts.md`](04-04-migration-contracts.md). The documented default HTTP response of each build is part of its baseline contract (see [`04-03-contracts.md`](04-03-contracts.md)).

## Area 3.2 — Environment files and precedence

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| `*.env` files load in alphabetical order; assignments are auto-exported | `docs/common.md` › "Environment Files" | `features/common/env-files.test.mjs` | nginx |
| `*.env.sh` files run real shell; they must export explicitly | `docs/common.md` › "Environment Files" | `features/common/env-files.test.mjs` | nginx |
| Env-file inputs reach derived variables (`MAX_UPLOAD_SIZE=500M` moves `MAX_UPLOAD_SIZE_BYTES` and `NGINX_CLIENT_MAX_BODY_SIZE`) | `docs/common.md` › "Environment Files"; `docs/migration/2026-11-17-environment-pipeline.md` › "Behavior Changes on Rebuild" | `features/common/env-files.test.mjs` | nginx |
| `${VAR}` references in the same `.env` file see the load-time (pass 1) value | `docs/common.md` › "Environment Files" (caveat 1); `docs/migration/2026-11-17-environment-pipeline.md` › "Caveats" | `features/common/env-files.test.mjs` | nginx |
| A derived variable set to exactly its default counts as not set and is recomputed | `docs/common.md` › "Environment Files" (caveat 2); `docs/migration/2026-11-17-environment-pipeline.md` › "Caveats" | `features/common/env-files.test.mjs` | nginx |
| Markers apply per pass; an env-file `ENVIRONMENT=dev` selects `.dev.`-marked `.env.sh` files | `docs/common.md` › "Environment Files" (caveat 3); `docs/migration/2026-11-17-environment-pipeline.md` › "Markers" | `features/common/env-files.test.mjs` | nginx |
| Mode and features cannot come from env files (`NODE_WORKER_COMMAND` in a `.env` does nothing) | `docs/common.md` › "Environment Files" (caveat 4); `docs/migration/2026-11-17-environment-pipeline.md` › "Caveats" | `features/node-nginx/env-files-mode.test.mjs` | node-nginx |
| An env-file `MAX_UPLOAD_SIZE=500M` reaches `PHP_UPLOAD_MAX_FILESIZE` and `PHP_POST_MAX_SIZE` | `docs/migration/2026-11-17-environment-pipeline.md` › "Behavior Changes on Rebuild" | `features/php-nginx/env-files-upload.test.mjs` | php-nginx |
| Boot-time derivations: `MAX_UPLOAD_SIZE_BYTES` parses `MAX_UPLOAD_SIZE`; `DOCKER_SERVICE_ABS_PATH` composes project and service path without a trailing slash; `NGINX_KEEPALIVE_TIMEOUT` derives from the proxy timeouts | `docs/common.md` › "MAX_UPLOAD_SIZE and Friends"; `docs/common.md` › "Path Composition"; per-image tables of `docs/nginx.md` | `features/common/derived-vars.test.mjs` | nginx |
| `NODE_ENV` derives from `ENVIRONMENT`; an explicit value always wins | `docs/node-nginx.md` › "ENVIRONMENT and `NODE_ENV` Derivation" | `features/node-nginx/env-derivation.test.mjs` | node-nginx |
| `APP_ENV`, `FLASK_ENV` and `APP_DEBUG` derive from `ENVIRONMENT`; explicit values win | `docs/python-nginx.md` › "ENVIRONMENT, `APP_ENV`, and `FLASK_ENV` Derivation" | `features/python-nginx/env-derivation.test.mjs` | python-nginx |
| `APP_ENV` and `APP_DEBUG` derive from `ENVIRONMENT` and `PHP_PROD_DEBUG`; explicit values win | `docs/php-nginx.md` › "ENVIRONMENT, `APP_ENV` and `APP_DEBUG` Derivation" | `features/php-nginx/env-derivation.test.mjs` | php-nginx |
| `PHP_PROD_DEBUG=true` relaxes the production php.ini settings | `docs/php-nginx.md` › "A word on `PHP_PROD_DEBUG`" | `features/php-nginx/php-ini.test.mjs` | php-nginx |

## Area 3.3 — nginx routing and proxy (nginx image)

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| A proxy key routes its path to a backend that runs inside the container (`PROXY_<KEY>_COMMAND` + `PROXY_<KEY>_PORT`) | `docs/nginx.md` › "Backends inside the container"; `docs/nginx.md` › "Proxy Mode In-Depth" | `features/nginx/proxy-routing.test.mjs` | nginx |
| `PROXY_<KEY>_DEST` rewrites the request path (`_PATH=/api`, `_DEST=/`) | `docs/nginx.md` › "Proxy Service Configuration Variables" | `features/nginx/proxy-routing.test.mjs` | nginx |
| `DOCKER_PROJECT_PATH` prefixes the routed locations | `docs/nginx.md` › "Project Base Path in Proxy Mode" | `features/nginx/proxy-routing.test.mjs` | nginx |
| A dead upstream answers 502 with the built-in error page | `docs/common.md` › "Custom Error Pages"; dead-upstream rule of [`04-02-build-and-environment.md`](04-02-build-and-environment.md) | `features/nginx/proxy-routing.test.mjs` | nginx |
| Per-service snippets (`<key>.<name>.conf`) land in that key's location; the exact `<key>.conf` form works; the dot is the key boundary | `docs/nginx.md` › "1.2 Per-Service Snippets (Proxy Mode Only)"; `docs/migration/2026-11-16-proxy-snippet-include-pattern.md` | `features/nginx/proxy-snippets.test.mjs` | nginx |
| Static mode serves `NGINX_DOC_ROOT` with the default `try_files` | `docs/nginx.md` › "Static Mode In-Depth" | `features/nginx/static-mode.test.mjs` | nginx |
| A backend command is supervised as `proxy-<key>` as `www-data`; a missing port aborts; case-colliding keys abort; a line break in the command aborts; a non-integer stop wait aborts; `%` is escaped; `${VAR}` is not expanded | `docs/nginx.md` › "Backends inside the container" | `features/nginx/proxy-command-backends.test.mjs` | nginx |

## Area 3.4 — Basic authentication

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| `NGINX_BASIC_AUTH` protects the whole server; numbered users combine in any order; empty values are ignored; the realm is configurable | `docs/common.md` › "Basic Authentication" | `features/common/basic-auth.test.mjs` | nginx |
| A malformed value, a password over 256 characters, and an invalid realm abort the boot | `docs/common.md` › "Basic Authentication" | `features/common/basic-auth.test.mjs` | nginx |
| A server-level snippet with `auth_basic` takes ownership; `auth_basic off;` takes ownership; one nested in a `location` block does not | `docs/common.md` › "Custom snippets and ownership" | `features/common/basic-auth.test.mjs` | nginx |
| Per-proxy auth protects only that location and replaces the global users there; the password file path is available to owning snippets | `docs/common.md` › "Basic Authentication"; `docs/nginx.md` › "Basic Authentication" | `features/nginx/proxy-basic-auth.test.mjs` | nginx |
| `/fpm-ping` and `/fpm-status` answer from inside the container without credentials | `docs/common.md` › "Health check opt-out (php-nginx)" | `features/php-nginx/fpm-ping.test.mjs` | php-nginx |

The outside-probe 403 promise of the fpm-ping opt-out is not testable from inside the container; it is an accepted limitation in [`07-open-questions.md`](07-open-questions.md).

## Area 3.5 — Templates and the file name markers

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| `${VAR}` substitution works in every custom file; lowercase and `_`-prefixed names are ignored | `docs/common.md` › "Templating" | `features/common/templating.test.mjs` | nginx |
| `[[DEBUG_VARS]]` prints every substitutable variable and stops the boot | `docs/common.md` › "Templating" | `features/common/templating.test.mjs` | nginx |
| `prod`/`dev`, `env-*`, `mode-*` and `https` markers select files; `.` builds AND groups; `-or-` builds OR clauses | `docs/common.md` › "Filename Markers" | `features/common/filename-markers.test.mjs` | nginx |
| `errorPage.html` and `errorPage.json` replace the built-in error pages; `${ERROR_CODE}`, `${ERROR_TITLE}`, `${ERROR_DESCRIPTION}` substitute | `docs/common.md` › "Custom Error Pages" | `features/common/error-pages.test.mjs` | nginx |
| A core template override at its exact path replaces the default wholesale; markers do not apply | `docs/common.md` › "Overriding Core Templates (Advanced)" | `features/common/template-override.test.mjs` | nginx |

## Area 3.6 — Users, ownership, PUID and PGID, read-only filesystem

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| `USER_OWNED_DIRECTORIES` creates missing directories and gives them to `www-data` | `docs/nginx.md` › "Configuration via Environment Variables" › row `USER_OWNED_DIRECTORIES` | `features/common/user-owned-dirs.test.mjs` | nginx |
| `PUID`/`PGID` remap the service user to the given ids | `docs/nginx.md` › "Configuration via Environment Variables" | `features/common/puid-pgid.test.mjs` | nginx |
| `PUID`/`PGID` with a read-only root filesystem aborts with the documented sentence; `PUID=33`/`PGID=33` still boots | `docs/common.md` › "Running on a Read-Only Filesystem" (PUID/PGID limitation) | `features/common/puid-pgid.test.mjs` | nginx |
| A read-only root with tmpfs runtime directories and a writable work volume boots and serves | `docs/common.md` › "Running on a Read-Only Filesystem" | `features/common/read-only-filesystem.test.mjs` | nginx |
| Work data resets to the staging state on every boot; the www-data home survives restarts and is the `HOME` of www-data processes | `docs/common.md` › "Running on a Read-Only Filesystem"; `docs/common.md` › "The www-data Home Directory" | `features/common/read-only-filesystem.test.mjs` | nginx |

## Area 3.7 — Worker mode and worker lifetime

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| `<RUNTIME>_WORKER_COMMAND` disables the web server and runs the command under supervisor; `*_WORKER_PROCESS_COUNT` runs several | `docs/common.md` › "Worker Mode"; `docs/node-nginx.md` › "Worker Mode In-Depth" | `features/node-nginx/worker-mode.test.mjs` | node-nginx |
| Worker lifetime recycling replaces the worker process within a poll deadline at the smallest budget; the container keeps running | `docs/common.md` › "Worker lifetime recycling"; resolved design note OQ5 in [`07-open-questions.md`](07-open-questions.md) | `features/node-nginx/worker-lifetime.test.mjs` | node-nginx |
| A non-integer lifetime or jitter aborts the boot with the named error; a budget without a worker command logs an informational note and changes nothing | `docs/common.md` › "Worker lifetime recycling" | `features/node-nginx/worker-lifetime.test.mjs` | node-nginx |
| `limit-worker-lifetime` with `--lifetime 0` runs the command unchanged as the command itself | `docs/common.md` › "Utility Commands"; `docs/python-nginx.md` › "`limit-worker-lifetime`" | `features/common/limit-worker-lifetime.test.mjs` | nginx |
| `GUNICORN_STOP_WAIT_SECS` defaults to `GUNICORN_GRACEFUL_TIMEOUT + 10` and follows an override | `docs/python-nginx.md` › "Configuration via Environment Variables" › row `GUNICORN_STOP_WAIT_SECS`; `docs/common.md` › "Behavior Changes" | `features/python-nginx/gunicorn-stop-wait.test.mjs` | python-nginx |

Recycling observation design (OQ5, resolved): set the budget to the smallest allowed value, `1`, with zero jitter. The worker command writes its process id to a file in a loop. The contract polls that file until the process id changes, inside one poll deadline. The contract asserts that the id changed and the container still runs. It asserts no wall-clock time.

## Area 3.8 — TLS and the resolver

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| Direct HTTPS: certificates from `certs/` are used; 443 answers; 80 redirects to 443 | `docs/common.md` › "HTTP vs. HTTPS"; `docs/common.md` › "SSL Certificates" | `features/common/tls-direct.test.mjs` | nginx |
| HTTPS without certificates generates self-signed certificates with a warning | `docs/common.md` › "HTTP vs. HTTPS"; `docs/common.md` › "SSL Certificates" | `features/common/tls-direct.test.mjs` | nginx |
| Gateway termination: project protocol https plus service protocol http speaks plain HTTP internally, without a redirect | `docs/common.md` › "HTTP vs. HTTPS" | `features/common/tls-gateway.test.mjs` | nginx |
| The resolver directive is filled from the container nameservers; `NGINX_RESOLVER` overrides it; `NGINX_RESOLVER_VALID_TIMEOUT` and `NGINX_RESOLVER_TIMEOUT` tune it | `docs/common.md` › "NGINX DNS Resolution" | `features/common/resolver.test.mjs` | nginx |

## Area 3.9 — Build mode and `init-build-env`

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| A separate shell-form `RUN` after `init-build-env` sees the production variables through the bash wrapper | `docs/common.md` › "Variables in Later `RUN` Steps" | `features/node-nginx/build-mode-variables.test.mjs` | node-nginx |
| An exec-form `RUN` receives the variables through the wrapped binaries; a chained same-line `RUN` does not reach the outer shell | `docs/common.md` › "Variables in Later `RUN` Steps" | `features/node-nginx/build-mode-variables.test.mjs` | node-nginx |
| The snapshot takes precedence over `ENV` lines declared after it; the exec form re-runs after an `ENV` change; `HOME` is not in the snapshot | `docs/common.md` › "Variables in Later `RUN` Steps" | `features/node-nginx/build-mode-variables.test.mjs` | node-nginx |
| The nginx image ignores build mode; `init-build-env` performs an ordinary bootstrap and the image stays bootable | `docs/nginx.md` › "Build Mode"; `docs/common.md` › "Container Modes" | `features/nginx/build-mode-ignored.test.mjs` | nginx |

The refuse-to-boot marker, `--allow-boot`, and the legacy invocation are migration contracts; see [`04-04-migration-contracts.md`](04-04-migration-contracts.md).

## Area 3.10 — The shell wrapper and environment re-sourcing

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| `docker exec ... bash` sees the entrypoint-exported variables; `/bin/sh` behaves the same | `docs/common.md` › "The Shell Environment and the Bash Wrapper" | `features/common/bash-wrapper.test.mjs` | nginx |
| Container values take precedence over inline overrides (`docker exec -e`) | `docs/common.md` › "The Shell Environment and the Bash Wrapper" | `features/common/bash-wrapper.test.mjs` | nginx |
| `node` is env-wrapped; `_node` is the original and keeps an inline override | `docs/node-nginx.md` › "npm and pnpm"; `docs/common.md` › "The Shell Environment and the Bash Wrapper" | `features/node-nginx/wrapped-cli.test.mjs` | node-nginx |
| `npm` and `pnpm` always run as `www-data` | `docs/node-nginx.md` › "npm and pnpm" | `features/node-nginx/wrapped-cli.test.mjs` | node-nginx |
| `python` is env-wrapped; `pip` is environment-wrapped and always runs as `www-data` (restored, D29); `_python`/`_pip` are the originals | `docs/python-nginx.md` › "The Shell Environment and the Bash Wrapper"; `docs/python-nginx.md` › "Installing Custom Dependencies" | `features/python-nginx/wrapped-cli.test.mjs` | python-nginx |
| `php` is env-wrapped and runs as the invoking user; `composer` always runs as `www-data`; `_php`/`_composer` are the originals | `docs/php-nginx.md` › "Composer"; `docs/common.md` › "The Shell Environment and the Bash Wrapper" | `features/php-nginx/wrapped-cli.test.mjs` | php-nginx |

## Area 3.11 — Secret isolation

| Behaviour | Documentation pointer | Contract file | Build |
|---|---|---|---|
| The clear-text basic auth credentials are absent from the environment of supervisord and of its children | `docs/common.md` › "The credentials never leave the entrypoint" | `features/common/secret-isolation.test.mjs` | nginx |
| The credentials are excluded from the `container-vars.sh` snapshot; the boot log reports each excluded variable; the `_REALM`, `_FILE` and `_DIR` companions are exported normally | `docs/common.md` › "The credentials never leave the entrypoint" | `features/common/secret-isolation.test.mjs` | nginx |
| A generated-auth proxy location does not forward the Authorization header; a snippet-owned location decides for itself | `docs/common.md` › "Authorization headers are not forwarded" | `features/nginx/proxy-auth-header.test.mjs` | nginx |

The boot log promise of the secret-isolation contract is the `Not exporting variable: ` line prefix. That line is an information line, not a warning line. The warning set is not the tool for it. Whole-word matching also keeps the variable export lines of the boot log out of the warning set.

## Behaviours from the coverage check

The reviewer's coverage check of phase 5 found 16 documented behaviours without a contract. This section lists them; the tasks of phase 5.5 in [`06-implementation-phases.md`](06-implementation-phases.md) turn them into contract changes and new contract files.

| Behaviour | Documentation pointer | Contract file | Builds |
|---|---|---|---|
| An env-file `ENVIRONMENT=development` re-derives the runtime environment family (`APP_ENV`, `APP_DEBUG`, `FLASK_ENV`, `NODE_ENV`) | `docs/migration/2026-11-17-environment-pipeline.md` › "Behavior Changes on Rebuild"; `docs/common.md` › "The ENVIRONMENT Switch" | the three `features/<image>/env-derivation.test.mjs` | node-nginx, python-nginx, php-nginx |
| An env-file `DOCKER_PROJECT_PROTOCOL=https` renders the HTTPS configuration (port 443, the redirect, the self-signed warning) | `docs/migration/2026-11-17-environment-pipeline.md` › "Behavior Changes on Rebuild"; `docs/common.md` › "HTTP vs. HTTPS" | `features/common/env-files.test.mjs` | nginx |
| The derived body size renders as `client_max_body_size` in the running configuration | `docs/nginx.md` › "Configuration via Environment Variables" › row `NGINX_CLIENT_MAX_BODY_SIZE` | `features/common/derived-vars.test.mjs` | nginx |
| A `*.env.sh` input reaches the derived variables | `docs/migration/2026-11-17-environment-pipeline.md` › "What Changed" | `features/common/env-files.test.mjs` | nginx |
| A custom serve root from an env file gets its ownership fixed | `docs/migration/2026-11-17-environment-pipeline.md` › "Behavior Changes on Rebuild" | `features/common/user-owned-dirs.test.mjs` | nginx |
| `feat-*` markers select env files | `docs/migration/2026-11-17-environment-pipeline.md` › "What Changed" | `features/common/filename-markers.test.mjs` | nginx |
| The resolver detection collects several nameservers in order | `docs/common.md` › "NGINX DNS Resolution" | `features/common/resolver.test.mjs` (needs `dns`) | nginx |
| Changes a later `RUN` step makes to the work data survive boots after `init-build-env --allow-boot` | `docs/migration/2026-11-12-build-mode-marker-and-variables.md` › "Who Is Affected" | `tests/contracts/migrations/2026-11-12-build-mode-marker-and-variables.test.mjs` | node-nginx |
| Repeated build-mode runs in one stage keep working; `--allow-boot` removes an earlier marker | `docs/migration/2026-11-12-build-mode-marker-and-variables.md` › "Notes" | `tests/contracts/migrations/2026-11-12-build-mode-marker-and-variables.test.mjs` | node-nginx |
| The jitter of the worker lifetime spreads the budget between workers | `docs/common.md` › "Worker lifetime recycling" | `features/node-nginx/worker-lifetime.test.mjs` | node-nginx |
| A managed worker that ignores `SIGTERM` gets `SIGKILL` after `*_WORKER_STOP_WAIT_SECS` | `docs/common.md` › "Worker lifetime recycling" | `features/node-nginx/worker-lifetime.test.mjs` | node-nginx |
| A crash of a managed worker keeps its exit code; the recycling exit is `0` | `docs/common.md` › "Worker lifetime recycling" | `features/node-nginx/worker-lifetime.test.mjs` | node-nginx |
| A graceful `docker stop` reaches a managed worker and completes inside the grace period | `docs/common.md` › "Worker lifetime recycling"; `docs/common.md` › "Utility Commands" | `features/node-nginx/worker-stop.test.mjs` (new contract; needs `stop`) | node-nginx |
| An explicit `PROXY_<KEY>_STOP_WAIT_SECS` renders as the `stopwaitsecs` of the program, default `10` | `docs/nginx.md` › "Backends inside the container" | `features/nginx/proxy-command-backends.test.mjs` | nginx |
| The `HOME` of the php-fpm workers comes from the passwd entry of www-data | `docs/common.md` › "The www-data Home Directory" | `features/php-nginx/fpm-home.test.mjs` (new contract) | php-nginx |
| `/opt/venv` belongs to `www-data` | `docs/python-nginx.md` › "Installing Custom Dependencies" | `features/python-nginx/venv-owner.test.mjs` (new contract) | python-nginx |

## Sources without their own contracts

- `docs/suggested-setup-and-usage.md` recommends consumer setups; it states no image behaviour beyond what the areas above cover. Its compiled-binary recipe is exercised by the proxy-command contracts of area 3.3, and its test-target recipe by the build-mode contracts of area 3.9.
- `README.md` documents the repository, the build pipeline, and the skill; it states no container behaviour.
- `docs/php.md` covers the deprecated legacy `php` image, which is out of scope.

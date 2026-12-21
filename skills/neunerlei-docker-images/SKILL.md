---
name: neunerlei-docker-images
description: Neunerlei docker image family (nginx, node-nginx, php-nginx, python-nginx, legacy php) — self-configuring service containers driven by environment variables and a filename-marker DSL. Use when configuring these images in docker-compose/Dockerfiles, scaffolding a project setup around them (multi-target Dockerfile, dev/prod compose), working with /container/custom mounts, templates or env vars, debugging a running container, or when modifying/adding images in the docker-images repo.
---

# Neunerlei Docker Images

Self-configuring "service-in-a-box" containers: NGINX plus a runtime (PHP-FPM, Node.js, Gunicorn, or none), managed by Supervisor. Smart entrypoint reads env vars at startup, renders config templates, starts services. One image covers dev/prod, web/worker/build — reconfigure by env, not rebuild.

## Image index

| Image | Runtime | Modes | Reference |
|---|---|---|---|
| `neunerlei/nginx` | standalone NGINX | `proxy` (also runs a backend inside the container via `PROXY_<KEY>_COMMAND`), `static` | [references/nginx.md](references/nginx.md) |
| `neunerlei/node-nginx` | Node.js | `web`, `worker`, `build` | [references/node-nginx.md](references/node-nginx.md) |
| `neunerlei/php-nginx` (PHP ≥ 8.2) | PHP-FPM | `web`, `worker`, `build` | [references/php-nginx.md](references/php-nginx.md) |
| `neunerlei/python-nginx` | Gunicorn (WSGI) | `web`, `worker`, `build` | [references/python-nginx.md](references/python-nginx.md) |
| `neunerlei/php` (legacy, ≤ 8.4, deprecated) | PHP-FPM only | — | [references/php-legacy.md](references/php-legacy.md) |

Tag lists: `https://docker.neunerlei.eu/neunerlei-<image>-tags.html` (e.g. `neunerlei-php-nginx-tags.html`).

Read the matching reference for exact env vars, defaults, and image-specific dirs — they differ per image. Everything below applies to all images. Setting up a project on these images (recommended multi-target Dockerfile, dev/prod compose split, containerized tests, CI wiring): [references/suggested-setup.md](references/suggested-setup.md).

Human-facing docs mirror this skill: `docs/common.md` (shared concepts) + `docs/<image>.md` (quick starts, complete ENV tables, per-image examples) + `docs/suggested-setup-and-usage.md` (project setup → [references/suggested-setup.md](references/suggested-setup.md)). When image behavior changes, update both the docs and this skill.

## Entrypoint model

`/container/entrypoint/entrypoint.sh` is a dumb orchestrator: sources `util.d/` and `legacy.d/` (deprecated compat layers, one file per migration guide), runs `step.d/` scripts in numeric order, then `exec`s the command. Steps build on each other:

```
005-init-custom-on-dev   020-nginx              050-export-vars    080-custom (hooks)
015-environment          030-git               060-user-setup     090-export-custom-vars
   (pipeline, see below) 040-supervisor         070-user-permissions  100-execute-command
```

Step 015 is the environment pipeline orchestrator: it sources the per-image `container/entrypoint/image-env.sh` (three optional functions — `image_env_features`, `image_env_defaults`, `image_env_validate`), derives the framework defaults, loads `custom/env/`, and re-derives after each pass — so env-file values reach derived variables (`MAX_UPLOAD_SIZE`, `APP_ENV` family, HTTPS, upload limits, ...) while `${VAR}` references inside `.env` still expand against pass-1 values. Defaults go through the tracked `default_var` helper: user-set values survive every pass. The former `015-image-vars.sh` (image) and `017-custom-env.sh` steps no longer exist; downstream overrides keep working via a legacy layer until **2027-11-17** (migration guide: `docs/migration/2026-11-17-environment-pipeline.md`).

`CONTAINER_MODE` (read-only, exported for templates) is derived by the image's `image_env_features()`:
- `<RUNTIME>_WORKER_COMMAND` set (e.g. `PHP_WORKER_COMMAND`) → `worker`: web server disabled, Supervisor runs your command.
- `RUN init-build-env` in a Dockerfile → `build` (see [Build mode](#build-mode-multi-stage-builds)).
- Otherwise → `web` (nginx image: any `PROXY_*_CONTAINER` or `PROXY_*_COMMAND` → `proxy`, else `static`; nginx's `image_env_features()` also overrides a `build` mode — there is no build-time config for a plain web server).

`mode-*` filename markers match against `CONTAINER_MODE`.

## ENVIRONMENT switch

`ENVIRONMENT` = `production` (default) | `development`/`dev`. Any value other than `development`/`dev` counts as production. Drives NGINX tuning, error pages, scaffolding. Framework-standard vars derive from it per image (`NODE_ENV`, `APP_ENV`/`APP_DEBUG`, `FLASK_ENV` — see references). Explicit values always win, so `ENVIRONMENT=production` + `APP_ENV=staging` is valid: prod-tuned container, staging app config.

Dev-only: with `ENVIRONMENT=development` and `/container/custom` mounted, step 005 scaffolds the full custom directory structure as a discoverable guide.

## Shared environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PUID` / `PGID` | `33` / `33` | Run processes as www-data with this uid/gid — match host file permissions. |
| `ENVIRONMENT` | `production` | See above. |
| `CONTAINER_MODE` | (derived) | Read-only; see Entrypoint model. |
| `MAX_UPLOAD_SIZE` | `100M` | Sets all upload-related limits at once. Read-only byte form: `MAX_UPLOAD_SIZE_BYTES`. |
| `DOCKER_PROJECT_HOST` | `localhost` | Public hostname, for app URL generation. |
| `DOCKER_PROJECT_PATH` | `/` | Public base path of the whole project group. |
| `DOCKER_PROJECT_PROTOCOL` | `http` | Public protocol; `https` switches NGINX to SSL listen + HTTP→HTTPS redirect. |
| `DOCKER_SERVICE_PROTOCOL` | = project protocol | Protocol an outer proxy uses to talk to THIS container. |
| `DOCKER_SERVICE_PATH` | `/` | This service's sub-path within the project. |
| `DOCKER_SERVICE_ABS_PATH` | (derived) | Read-only `PROJECT_PATH` + `SERVICE_PATH`; apps use it for absolute URLs. |
| `NGINX_DOC_ROOT` | `/var/www/html/public` | Static document root. |
| `NGINX_CLIENT_MAX_BODY_SIZE` | = `MAX_UPLOAD_SIZE` | Override only with a specific need. |
| `NGINX_CERT_PATH` / `NGINX_KEY_PATH` | `/etc/ssl/certs/custom/{cert,key}.pem` | Cert paths when serving HTTPS directly. |
| `NGINX_PROXY_CONNECT_TIMEOUT` | `5s` | Backend connect timeout (php-nginx: `fastcgi_connect_timeout`). |
| `NGINX_PROXY_READ_TIMEOUT` | `60s` | Response read timeout (php-nginx: `fastcgi_read_timeout`). |
| `NGINX_PROXY_SEND_TIMEOUT` | `60s` | Request send timeout (php-nginx: `fastcgi_send_timeout`). |
| `NGINX_KEEPALIVE_TIMEOUT` | (calculated) | If omitted, the value is the sum of the proxy connect, send and read timeouts, in seconds. |
| `NGINX_RESOLVER` | auto-detected | DNS servers for dynamic upstream names (see [NGINX DNS resolution](#nginx-dns-resolution)); detected from `/etc/resolv.conf` each boot, fallback `127.0.0.11`. Space-separated list = multiple servers. |
| `NGINX_RESOLVER_VALID_TIMEOUT` | `30s` | `valid=` cache TTL for resolved addresses. |
| `NGINX_RESOLVER_TIMEOUT` | `5s` | DNS query timeout (`resolver_timeout`). |
| `NGINX_TRY_FILES` | per image | Root-location routing; see references. |
| `NGINX_BASIC_AUTH` | (disabled) | Basic auth for the whole server: `username clear-password`; extra users `NGINX_BASIC_AUTH_1..n`, realm `NGINX_BASIC_AUTH_REALM`. Per-proxy: `PROXY_<KEY>_BASIC_AUTH(_1..n/_REALM)` replaces it for that location. Directives are generated as snippets (`/etc/nginx/snippets/basicAuth.nginx.conf` server-wide, `proxy.d/<key>.auth.conf` per service — always present, empty when disabled); passwords hashed with `openssl passwd -apr1`; malformed values abort boot, passwords over 256 chars are rejected (openssl would silently truncate). A custom snippet with an `auth_basic` directive at brace depth 0 (enabled or `off`) takes ownership and suppresses the generated directives — a directive nested inside a `location {}` does not. The credential variables are entrypoint-only: kept out of the `container-vars.sh` snapshot and unset before exec, so no process of the container command inherits them — `docker exec` sessions still see them because Docker injects the configured environment into exec sessions (that is what makes `docker exec <container> printenv NGINX_BASIC_AUTH` a valid troubleshooting probe). php-nginx keeps `/fpm-ping`/`/fpm-status` probeable in-container (`auth_basic off` + `allow 127.0.0.1; deny all;`): external HTTP probes (K8s `httpGet`, load balancers) get 403 — use exec-based checks. Locations under generated auth strip the incoming `Authorization` header before proxying (client credentials authenticated against this server must not leak upstream); custom-snippet-owned locations and the app runtime are untouched. Full concept: `docs/common.md` → Basic Authentication. |
| `USER_OWNED_DIRECTORIES` | (none) | Space-separated extra dirs to create/own as www-data at boot (volumes the app writes into). Image-level dirs are declared at build via the installer's `--user-owned-dir` flag. |
| `CONTAINER_WWW_DATA_HOME_DIR` | `/container/work/www-data-home` | Read-only constant: writable home of every www-data process (supervisor `user=` programs need `environment=HOME="${CONTAINER_WWW_DATA_HOME_DIR}"`; gosu and php-fpm workers derive it from the passwd entry). Lives in the work dir → writable on read-only filesystems; not reset per boot. Legacy `/var/www` dotfiles are bridged in as symlinks with a deprecation warning. Don't bake build-time content into `$HOME` (tmpfs hides it; named volumes go stale) — use `PLAYWRIGHT_BROWSERS_PATH`/`COMPOSER_HOME`/etc. |

Rule of thumb: use `MAX_UPLOAD_SIZE` and only override individual limits when values must differ.

## Path composition

Multiple services behind one reverse proxy compose their public URL from:
- `DOCKER_PROJECT_PATH` — base path of the service group (`/myapp/`)
- `DOCKER_SERVICE_PATH` — this service's sub-path (`/api/`)
- `DOCKER_SERVICE_ABS_PATH` (read-only) — both combined

Outer proxy routes on `SERVICE_PATH`; application code generates links with `SERVICE_ABS_PATH`. Example: project at `/project-alpha`, API at `/api` → `DOCKER_PROJECT_PATH=/project-alpha`, `DOCKER_SERVICE_PATH=/api` → `ABS_PATH=/project-alpha/api`.

## HTTPS / SSL termination

- **Direct HTTPS:** `DOCKER_PROJECT_PROTOCOL=https` → NGINX listens on 443, redirects 80→443. Mount certs to `/container/custom/certs/{cert,key}.pem`. Without certs, self-signed ones are generated (warning printed; dev only).
- **Terminated at outer gateway (recommended):** `DOCKER_PROJECT_PROTOCOL=https` + `DOCKER_SERVICE_PROTOCOL=http` → container speaks plain HTTP internally but knows the public side is secure.
- App code should trust `X-Forwarded-Proto`, not the internal listen port.

## NGINX DNS resolution

NGINX resolves dynamic upstream names — a variable in `proxy_pass` (`proxy_pass http://$backend;`), `server … resolve` — on every request via its `resolver` directive; it never consults `/etc/resolv.conf` for those. The entrypoint therefore detects the servers from `/etc/resolv.conf` on every boot, so one image works everywhere: Docker user-defined networks → embedded DNS `127.0.0.11`, Kubernetes → cluster DNS, Podman/host networking → runtime or host resolvers (fallback: `127.0.0.11`). Override with `NGINX_RESOLVER`.

Kubernetes caveat: the resolver ignores `search`/`ndots` from `/etc/resolv.conf` — use FQDNs (`service.namespace.svc.cluster.local`) for variable-based upstreams; short names like `my-service` will not resolve.

## The /container/custom mount

Single mount point for ALL customization, usually `./docker/custom:/container/custom`. Read-only mounts (Kubernetes config maps) are fully supported — the entrypoint only reads from it, rendered copies land in the work dir, and it never chowns the mounted files:

```
custom/
├── env/            # *.env / *.env.sh variable declarations (loaded before services)
├── nginx/          # server-level snippets → /etc/nginx/snippets/…
│   ├── global/     # http-level snippets
│   ├── location/   # root-location snippets (runtime images, web mode)
│   └── proxy/      # nginx image only: per-service snippets in proxy mode
├── certs/          # cert.pem + key.pem
├── entrypoint/     # startup hook scripts
└── <runtime>/      # image-specific (php/, php/fpm/ …) — see references
```

Legacy mounts (`/etc/ssl/certs`, `/etc/container/templates/.../custom`) abort startup with migration instructions (legacy.d guard in `entrypoint.sh`). Migration guide: `docs/migration/2026-02-05-migrate-to-centralized-container-dir.md`.

## Read-only filesystems

`readOnlyRootFilesystem: true` (Kubernetes) and `docker run --read-only` are fully supported. Everything written at runtime goes to two places:

1. `/container/work` — all rendered configuration. May start **empty** (tmpfs, `emptyDir`): the entrypoint seeds it on every boot from the image's pristine build state (`/container/work-data-staging`) and resets it on every restart, so stale config from a previous boot is discarded. Mount it writable.
2. Runtime dirs as tmpfs: `/run`, `/tmp`, `/var/lib/nginx`, `/var/log/nginx`.

`PUID`/`PGID` are **not supported** on a read-only root filesystem: the user remap rewrites `/etc/passwd`/`/etc/group`, which cannot be written there — the boot aborts cleanly before any `usermod`/`groupmod` runs (exit 1, named error in the log). Only `PUID=33`/`PGID=33` (already the built-in ids) boots, since it needs no write.

```bash
docker run --read-only \
  --tmpfs /run --tmpfs /tmp --tmpfs /var/lib/nginx --tmpfs /var/log/nginx \
  -v my-work:/container/work \
  my-image
```

## Filename markers (DSL)

Loading conditions live in filenames — behavior visible at a glance. Applies to custom snippets, env files, entrypoint hooks and internal templates. NOT to core template overrides.

- `.` splits AND groups: every group containing a known marker must be satisfied. Non-marker groups (`.conf`, `.ini`, `.sh`) are ignored.
- `-or-` splits OR clauses within one group; one true clause satisfies the group.

| Marker | Condition | Example |
|---|---|---|
| `prod` / `dev` | `ENVIRONMENT` is production / development | `10-security.prod.conf` |
| `env-*` | `ENVIRONMENT` matches suffix; `env-prod`/`env-dev` alias production/development; custom values (`env-staging`) work | `30-analytics.prod-or-env-staging.conf` |
| `mode-*` | `CONTAINER_MODE` matches suffix | `02-clear-cache.mode-web.sh` |
| `https` | `DOCKER_SERVICE_PROTOCOL=https` | `03-websockets.https.conf` |
| `feat-*` | Feature present in `feature_registry` (mostly internal) | `nginx.service.feat-nginx.conf` |

`20-hsts.prod.https.conf` = production AND https. New markers for the repo's own images are defined in `docs/contributing.md`.

## Templating

Every config file — built-in templates in `/container/templates/` AND custom files in `/container/custom/` — is rendered with `${VAR}` substitution from exported env (bash parameter expansion, no external engine). Add `[[DEBUG_VARS]]` on its own line anywhere in a file → entrypoint prints all substitutable vars and exits. Not available in entrypoint hooks (use `printenv | sort` there).

Note: `get_all_vars()` filters out bash internals, system vars, and anything starting lowercase or `_` — name template vars UPPERCASE.

## Custom env files (`custom/env/`)

The single place for project-level derived/dynamic variables, instead of scattering them across Dockerfile `ENV`, Compose `environment:`, and `-e` flags. Loaded by the environment pipeline (step 015), which re-derives the framework/image defaults after each pass — so env-file values flow into derived variables; a reference to a derived value *in the same file that sets its input* still expands to the old (pass-1) value.

- `*.env` — plain `KEY=VALUE`; auto-exported; `${VAR}` references expand at source time.
- `*.env.sh` — real shell for dynamic lookups; MUST `export` explicitly (`set -a` is not active).
- Order: all `.env` alphabetically, then all `.env.sh` alphabetically. Numeric prefixes control order. Markers apply.

```dotenv
# 10-routing.env
APP_URL=${APP_PROTOCOL}://${APP_HOST}
# 10-routing.prod.env → production-only extension/override
```

```bash
# 20-dynamic.env.sh
export CACHE_TTL=$(redis-cli get cache_ttl 2>/dev/null || echo "3600")
```

## Entrypoint hooks (`custom/entrypoint/`)

`.sh` scripts run during startup, before `supervisord`; full env available. Markers apply (`01-migrations.mode-build.sh`). Plain scripts, not templates.

## Core template overrides (advanced)

Mount a file at the exact path of a default template (e.g. `/container/templates/nginx/nginx.conf`) to replace it wholesale. All-or-nothing; markers do NOT apply.

## Supervisor & fatal failures

All services run under Supervisor. Apply changed configs without a container restart:

```bash
docker exec my-container reload-supervisor   # supervisorctl restart all
```

A process failing to start 3 times in quick succession is marked `FATAL`. A Supervisor eventlistener then exits the whole container with exit code `70` — a dead worker can never hide inside a healthy-looking container. `tini` is PID 1 (it reaps orphans and forwards stop signals) and `container/bin/run-supervisor` starts supervisord and owns the exit code; a clean `docker stop` still exits `0`. Combine with `restart: unless-stopped` for self-healing; in dev (no restart policy) the visible stop surfaces the failure immediately.

Graceful worker shutdown: `*_WORKER_STOP_WAIT_SECS` only takes effect if Docker waits longer than it. Raise `stop_grace_period` above it:

```yaml
stop_grace_period: 120s
environment:
  - PHP_WORKER_COMMAND=php /var/www/html/artisan queue:work
  - PHP_WORKER_STOP_WAIT_SECS=90
```

Worker lifetime recycling (all images with a worker mode): `<RUNTIME>_WORKER_MAX_LIFETIME` (minutes, `0` = off) wraps the worker command in `/container/bin/limit-worker-lifetime` — on expiry SIGTERM, then SIGKILL after `*_WORKER_STOP_WAIT_SECS`, exit 0 so Supervisor restarts a fresh worker; jitter (`_JITTER`, random extra minutes) de-syncs `PROCESS_COUNT > 1` pools. Safe only when durable state lives outside the process and interrupted work is retried externally (queue broker, Temporal) — full criterion and example in `docs/common.md` → "Worker lifetime recycling". Framework workers with an in-app knob (Laravel `queue:work --max-time`) should keep using it.

## Bash wrapper (env in `docker exec`)

Entrypoint-exported vars are normally invisible to `docker exec` sessions. Build moves `/bin/bash` → `/bin/_bash` and installs a wrapper that sources `/container/work/container-vars.sh` first (`/bin/sh` symlinks to it too). Result: `docker exec my-container bash` sees `DOCKER_SERVICE_ABS_PATH` etc. Other shells (zsh) must source that file in their rc. Runtime CLIs are env-wrapped the same way (`php`; `python`/`pip`; `node` — see references); prefix `_` accesses originals.

Container values take precedence over inline overrides: the wrapper exports every var unconditionally, so `NODE_ENV=test node --test` or `docker exec -e APP_ENV=testing … php artisan test` run with the container's values. For a one-off override invoke the original binary (`NODE_ENV=test _node --test`); for a permanent change set the var where the container gets its env (compose `environment:` or `custom/env/`).

## Build mode (multi-stage builds)

`RUN init-build-env` in a Dockerfile → `CONTAINER_MODE=build`: full env setup, services skipped, final `exec` skipped, plus the build mode marker `/container/build-mode.marker`. **Builder stages only** — booting an image containing the marker aborts with `exit 1` before anything runs, because the boot would reset the build-time work data and discard later build-step changes (expected behavior for `init-build-env` images). Builder stages that must stay bootable (CI test stages) use `RUN init-build-env --allow-boot`: no marker, bootable AND consistent — later-`RUN` work-data writes survive boots (staging sync-back via `util.d/sync-work-data.sh`). Invoking the entrypoint directly with NO command is the deprecated legacy path (until 2027-11-12: same behavior as `--allow-boot` plus a deprecation warning — see migration notes; internals in `docs/contributing.md`).

```dockerfile
FROM neunerlei/php-nginx:latest AS builder
ARG DOCKER_PROJECT_PROTOCOL
ENV DOCKER_PROJECT_PROTOCOL=${DOCKER_PROJECT_PROTOCOL}
COPY --chown=www-data:www-data ./src ./src
RUN init-build-env                             # set up environment
RUN composer install --no-dev --optimize-autoloader
RUN ./vendor/bin/phpunit

FROM neunerlei/php-nginx:latest
COPY --from=builder /var/www/html ./
```

Later `RUN` steps see the exact variables production will have: shell-form `RUN` via the bash wrapper (`/bin/sh` sources `container-vars.sh`), exec-form only via env-wrapped binaries — run build commands in a **separate `RUN`** (chaining in the same line leaves the outer shell without the variables). It's a **snapshot**: it wins over `ENV` lines declared after the build-mode run — declare `ENV` before `init-build-env`, and re-run after a change only via the exec form `RUN ["init-build-env"]` (the shell form goes through the wrapper and would keep the old snapshot values). Builder images pushed to a registry contain the derived variables (incl. `custom/env` computations) — no build-time secrets.

Hooks can target the build phase only: `01-migrations.mode-build.sh`.

## Utility commands

Anything in `$CONTAINER_BIN_DIR` (`/container/bin`, prepended to `PATH`) is callable as a shell command — works on read-only filesystems, no Dockerfile changes. kebab-case names, no extension. Ships `reload-supervisor`, `supervisor-crash-on-fatal`, `run-supervisor` (the container command `tini` runs — starts supervisord and owns the exit code, not meant for direct calls), `limit-worker-lifetime` (worker recycling, see [Supervisor & fatal failures](#supervisor--fatal-failures)); images add their own (see references).

## Migration notes (behavior changes)

Changes that will probably affect some users are documented in `docs/migration/`, one dated file per change (`YYYY-MM-DD-…`). Each comes with a compatibility layer that keeps the old behavior working until the date in the note. Check them when a container behaves differently after a rebuild, since rolling tags pick up changes without an opt-in. Changes that should normally affect nobody who is not doing something really special are [breaking changes](#breaking-changes) instead.

- **2026-12-17 — python-nginx without a compiler** (`docs/migration/2026-12-17-python-nginx-without-compiler.md`):
  - The C/C++ toolchain in python-nginx is deprecated and removed on **2027-12-17**. Until then it keeps working, and a build step that compiles from source warns: `[DEPRECATION]` in the build log (naming the package and the build step) and `[ENTRYPOINT] Warning: a build step of this image compiled '…' from source` at every container start. Fix: `apt-get install -y --no-install-recommends build-essential` in the stage that compiles. Wheel-only installs are not affected.
- **2026-11-17 — environment pipeline reordering** (`docs/migration/2026-11-17-environment-pipeline.md`):
  - Env-file values now reach derived variables (upload limits, `APP_ENV`/`APP_DEBUG`/`FLASK_ENV`/`NODE_ENV` family, HTTPS, `DOCKER_SERVICE_ABS_PATH`, `NGINX_SERVE_ROOT` ownership, `NODE_WEB_COMMAND`). ⚠️ An env file with `ENVIRONMENT=development` now really enables dev behavior (`APP_DEBUG=1`) — check env files before rebuilding. `PYTHON_APP_MODULE`'s default lost its literal quotes. The per-image `step.d/015-image-vars.sh` and the shared `step.d/017-custom-env.sh` steps no longer exist (image environment logic moved to `container/entrypoint/image-env.sh`); downstream overrides keep working with a deprecation warning until **2027-11-17**.
- **2026-11-12 — exact command arguments** (`docs/migration/2026-11-12-exact-command-arguments.md`):
  - Commands keep their exact argument boundaries (`sh -c '…'` works). Passing a command as a **single string** (`command: ["npm run dev"]`, K8s `args: ["php artisan queue:work"]`) still runs but logs a deprecation warning and will fail in a future release. Use separate arguments. `$entrypoint_command` is now an array.
- **2026-11-12 — www-data home directory** (`docs/migration/2026-11-12-www-data-home-directory.md`):
  - The www-data home moved from `/var/www` to `/container/work/www-data-home`. Dotfiles in `/var/www` (`.npmrc`, `.ssh`, `.gitconfig`, …) are bridged in as symlinks with a deprecation warning. The npm and composer caches moved with the home. Don't bake build-time content into `$HOME`. Dev containers now really add `/var/www/html` to git's `safe.directory` (the step never ran before).
- **2026-11-12 — build mode marker + variables for later `RUN` steps** (`docs/migration/2026-11-12-build-mode-marker-and-variables.md`):
  - New `init-build-env` command is the supported way to run build mode; it writes `/container/build-mode.marker`, and images containing it refuse to boot (the new work-data model would otherwise silently discard build-time changes). CI test stages use `init-build-env --allow-boot` (bootable, no marker, later-`RUN` work-data writes survive boots via staging sync-back). Legacy no-command invocation (`RUN entrypoint.sh`) keeps working as a deprecated compatibility layer until **2027-11-12** — identical to `--allow-boot` plus a deprecation warning.
  - **Fixed:** later `RUN` steps in a builder stage receive the container variables again (a regression had deleted `container-vars.sh` at the end of a build-mode run).
- **2026-11-16 — proxy snippet include pattern** (`docs/migration/2026-11-16-proxy-snippet-include-pattern.md`):
  - Per-service proxy snippets (nginx image, `nginx/proxy/`) must be named `<key>.<name>.conf` — a dot after the service key; a file named exactly `<key>.conf` still works. The old `<key>*.conf` pattern globbed across the key boundary, so keys sharing a prefix (`api`, `api_v2`) included each other's snippets. Files the old pattern still matched (`api-cors.conf`, `apicache.conf`) are not included anymore; a compatibility layer warns for each at boot until **2027-11-16**.
- **2026-11-12 — gunicorn stop timeout (python-nginx)** (no separate guide — feature documentation lives in `docs/python-nginx.md`):
  - New `GUNICORN_TIMEOUT`/`GUNICORN_GRACEFUL_TIMEOUT`/`GUNICORN_MAX_REQUESTS(_JITTER)` knobs (opt-in, defaults match gunicorn's own). Supervisor now waits `GUNICORN_GRACEFUL_TIMEOUT + 10` (default 40s) for gunicorn to stop instead of 10s — a behavior change on rolling rebuilds, configurable via `GUNICORN_STOP_WAIT_SECS`. Raise `NGINX_PROXY_READ_TIMEOUT` together with `GUNICORN_TIMEOUT`.
- **2026-02-05 — centralized container dir** (`docs/migration/2026-02-05-migrate-to-centralized-container-dir.md`): all custom mounts go to `/container/custom`. Legacy mount paths abort startup (legacy.d guard).

## Breaking changes

Changes that should normally not affect a project that is not doing something really special — unlike the [migration notes](#migration-notes-behavior-changes), which will probably affect some users and therefore come with a period. Documented in `docs/breaking-changes/` (one dated file per change: what changed, who is affected, how to fix it). When a project's build breaks after a rebuild, check here first:

- **2026-12-16 — node-nginx on the slim base** (`docs/breaking-changes/2026-12-16-node-nginx-slim-base.md`):
  - node-nginx is built on `node:<version>-<codename>-slim` (≈ 0.7 GB instead of ≈ 1.6 GB). No compiler toolchain (gcc, g++, make, dev headers), no imagemagick, mercurial, subversion, `ps` (procps) or `gpg` (gnupg). Still there: node, npm, npx, corepack, yarn, pnpm, nginx, supervisor, git, curl, wget, openssl, openssh-client, less, patch, python3. An install that has to compile a native addon (no prebuilt binary) fails in node-gyp — add `build-essential` in the stage that compiles; add other tools the same way.
- **2026-12-16 — apt packages without recommends** (`docs/breaking-changes/2026-12-16-apt-install-without-recommends.md`):
  - Images are installed with `--no-install-recommends`: they contain only the packages they list plus hard dependencies. php-nginx loses `mesa-vulkan-drivers`, every image loses `xauth`; `patch` and `less` stay (explicit defaults). python-nginx keeps its C/C++ toolchain for now — deprecated, see the [migration note](#migration-notes-behavior-changes).
- **2026-12-16 — php-nginx without the WebP tools** (`docs/breaking-changes/2026-12-16-php-nginx-without-webp-tools.md`):
  - php-nginx no longer preinstalls the `webp` command-line tools (`cwebp`, `dwebp`, `webpmux`, …) — they dragged ≈ 280 MB of OpenGL/Mesa/LLVM dependencies into the image. gd keeps WebP support (`libwebp-dev` stays). A project that calls the tools installs `webp` in its own base stage.

---

# Working in this repo

The skill documents how to *use* the images. Repo-internal information stays out of the skill and lives in the human-facing docs:

- Architecture and extension guides — the layered model (`src/_common/v1/`, the per-image-type `_common`, version layers), installer/template registries, Dockerfile patterns, the automated build engine, adding a new base image: `docs/contributing.md`.
- Testing — the repo ships a test suite under `tests/`; a behaviour change comes with its contract; `tests/README.md` is the entry point (short version in the Testing section of `docs/contributing.md`).

Image behavior is mirrored between this skill and `docs/common.md` + `docs/<image>.md`; when image behavior changes, update both. Behavior changes across releases are listed under [Migration notes](#migration-notes-behavior-changes) and [Breaking changes](#breaking-changes) above.


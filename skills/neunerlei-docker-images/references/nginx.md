# `neunerlei/nginx` — Smart Reverse Proxy / Static Server

Not an app runtime: a standalone NGINX that either reverse-proxies to sibling containers or serves static files. The entrypoint detects the mode from env.

## Modes

- **proxy** (main mode): any `PROXY_*_CONTAINER` or `PROXY_*_COMMAND` variable present → builds one `location` block per service key. Project base path supported via `DOCKER_PROJECT_PATH` (combined with each service path).
- **static** (fallback, no `PROXY_*` vars): serves files from `NGINX_DOC_ROOT` (`/var/www/html/public`). Ships a default `index.html` — mount your own files to replace it.

No build mode: this image deliberately ignores it — its variable step always sets `proxy`/`static`, and there is no build-time-only configuration (see `docs/nginx.md` → Build Mode).

`MAX_UPLOAD_SIZE` sets `client_max_body_size` only in proxy mode (all uploads pass through the proxy).

## Proxy service variables

Define a group per service with a unique key (`FRONTEND`, `API`, …):

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `PROXY_<KEY>_CONTAINER` | yes, unless `_COMMAND` is set | `127.0.0.1` with `_COMMAND` | Hostname of the backend (usually the Compose service name); an explicit value wins. |
| `PROXY_<KEY>_COMMAND` | no | — | Command line of a backend running INSIDE the container (supervisor program `proxy-<key>` as `www-data`) — see below. |
| `PROXY_<KEY>_STOP_WAIT_SECS` | no | `10` | With `_COMMAND`: seconds the backend may finish after SIGTERM (`stopwaitsecs`). Plain integer without leading zeros — anything else aborts the boot. |
| `PROXY_<KEY>_PATH` | no | `/` | Public path for this service. |
| `PROXY_<KEY>_DEST` | no | — | Rewrite target. `_PATH=/api` + `_DEST=/` routes `/api/users` → `/users`. |
| `PROXY_<KEY>_PROTOCOL` | no | `http` | Backend protocol. |
| `PROXY_<KEY>_PORT` | no (required with `_COMMAND`) | `80` | Backend HTTP port. With `_COMMAND` an empty port aborts the boot (nginx would proxy to port 80 — itself). |
| `PROXY_<KEY>_HTTPS_PORT` | no | `443` | Backend HTTPS port. |
| `PROXY_<KEY>_BASIC_AUTH` | no | — | Basic auth for only this service's location: `username clear-password`. |
| `PROXY_<KEY>_BASIC_AUTH_1..n` | no | — | Additional users for this service. |
| `PROXY_<KEY>_BASIC_AUTH_REALM` | no | `Restricted` | Login-dialog realm for this service. |

```yaml
proxy:
  image: neunerlei/nginx:latest
  ports: ["80:80"]
  environment:
    - PROXY_FRONTEND_CONTAINER=frontend-app   # / → frontend-app:3000
    - PROXY_FRONTEND_PORT=3000
    - PROXY_API_CONTAINER=backend-app        # /api/* → backend-app:80 as /*
    - PROXY_API_PATH=/api
    - PROXY_API_DEST=/
```

Backends are addressed via `proxy_pass $upstream` (dynamic name) → resolution runs through the auto-detected NGINX resolver on every request; in Kubernetes backend names must be FQDNs (see SKILL.md → NGINX DNS resolution).

## Backends inside the container

`PROXY_<KEY>_COMMAND` runs a backend INSIDE the container instead of proxying to a sibling service — nginx stays on in front of it, `CONTAINER_MODE` remains `proxy`. Supervisor runs the command as `www-data` (`gosu`) as program `proxy-<key>` (key in lowercase: `APP` → program `proxy-app`, file `/etc/supervisor/conf.d/proxy-app.conf`); one program per key with a command, several keys allowed; autostart/autorestart, output in the container log, starts after nginx.

- Any `PROXY_*_COMMAND` in the container environment selects proxy mode, exactly like `PROXY_*_CONTAINER` — the mode is decided from the container environment only, before `custom/env/*` loads: a command arriving only through an env file does not switch the image into proxy mode, and outside proxy mode it has no effect (no defaults, no validation, no program); in a container already in proxy mode via another proxy variable in its environment, it is supervised like any proxy variable from an env file.
- `PROXY_<KEY>_PORT` is required then: an empty port aborts the boot with an error naming both variables (nginx would otherwise proxy to port 80, which is nginx itself). nginx talks to the backend at `<PROXY_<KEY>_CONTAINER>:<port>` — `127.0.0.1:<port>` unless `PROXY_<KEY>_CONTAINER` is set.
- `PROXY_<KEY>_STOP_WAIT_SECS` (default `10`) is the supervisor `stopwaitsecs` — plain integer without leading zeros, anything else aborts the boot with a named error (exit 1). Raise `stop_grace_period` above it, or Docker SIGKILLs the container first.
- Two more boot-time checks abort the boot (exit 1, named error): command keys that differ only in case (`PROXY_APP_COMMAND` and `PROXY_App_COMMAND` — both would become the program `proxy-app`) and a command containing a line break (the program file is rendered line by line).
- A `%` in the command passes through literally (the image escapes it to `%%` for supervisor's `%(name)s` interpolation) — `date +%s` works as written.
- The command is used exactly as written — the only change the image makes is the `%` escape for supervisor (see above); no `${VAR}` is replaced at boot. Supervisor starts it without a shell (through `gosu`), so `${VAR}`, pipes and glob patterns are not expanded either — a command needing shell features is wrapped in `sh -c '...'`, which then expands at run time using the container's environment.
- Everything else about the key stays proxy behavior (path, `nginx/proxy/<key>.*.conf` snippets, basic auth, timeouts, `MAX_UPLOAD_SIZE`). State the backend writes to → a volume in `USER_OWNED_DIRECTORIES` (replaces chown hooks in `custom/entrypoint/`). Read-only root filesystems are supported — the program file renders into `/container/work`.

```yaml
proxy:
  image: neunerlei/nginx:latest
  stop_grace_period: 45s   # above PROXY_APP_STOP_WAIT_SECS, or Docker kills first
  environment:
    - PROXY_APP_COMMAND=/usr/local/bin/my-app --listen 8080
    - PROXY_APP_PORT=8080
    - PROXY_APP_STOP_WAIT_SECS=30
```

## Static mode

| Variable | Default | Purpose |
|---|---|---|
| `NGINX_DOC_ROOT` | `/var/www/html/public` | Document root for static files. |
| `NGINX_TRY_FILES` | `$uri $uri/ /index.html /index.htm =404` | Root-location routing (SPA-friendly). |

## Basic authentication

Env-var driven, regenerated every boot; passwords hashed with `openssl passwd -apr1`, htpasswd files land in `/container/work/nginx-basic-auth/`. The generated `auth_basic` directives are regular snippets: `/etc/nginx/snippets/basicAuth.nginx.conf` (server context, registered via the `nginx-snippets-basic-auth` tpl) and `proxy.d/<key>.auth.conf` per service (auto-included by the location's custom-snippet glob) — always present, empty when disabled.

- **Global (all images, whole server):** `NGINX_BASIC_AUTH="user clear-pass"`, extra users `NGINX_BASIC_AUTH_1..n` (any suffix combo, empty values ignored), realm `NGINX_BASIC_AUTH_REALM` (default `Restricted`). First space separates user/password — passwords may contain spaces. Generated file path available as `NGINX_BASIC_AUTH_FILE`.
- **Per service (this image, proxy mode):** `PROXY_<KEY>_BASIC_AUTH(_1..n/_REALM)` — replaces the global auth for that location only (its users apply, global users don't).
- **Ownership rule:** a snippet manages basic auth when it declares an `auth_basic` directive — enabled or `auth_basic off;` — at **brace depth 0** of the context the snippet is included in (server context for server snippets, location context for proxy snippets), evaluated after `#` comment stripping; a directive nested inside a `location { }` block does NOT take ownership. An owning snippet suppresses the entrypoint's generated directives there (NGINX forbids the directive twice). Password files are always written, so an owning snippet can point `auth_basic_user_file` at `${NGINX_BASIC_AUTH_DIR}/proxy.<key>.htpasswd` (or `${NGINX_BASIC_AUTH_FILE}`) and keep the env-managed users. Credentials are entrypoint-only: the `*_BASIC_AUTH(_<n>)` variables are never exported — kept out of the `docker exec` snapshot and unset before the command exec, so no process inherits them (full concept: `docs/common.md` → Basic Authentication).
- Boot log prints every configured user with password length — compare against expectations when logins fail (env parsers may truncate at `#`/`$`); verify with `printenv NGINX_BASIC_AUTH` in the container.
- Error pages stay reachable without credentials (the `@error_handler` location disables auth).
- Malformed values abort the container at boot instead of serving unprotected.

## Image-specific customization (`/container/custom`)

Beyond the shared dirs (`env/`, `certs/`, `entrypoint/`, `errorPage.html/json`):

| Dir | Loaded into | Notes |
|---|---|---|
| `nginx/` | server block | Server-level snippets → `/etc/nginx/snippets/custom.d/`. |
| `nginx/global/` | `http` block | Global rules, headers, `map` blocks. |
| `nginx/location/` | **not included** on this image | Root-location snippets are a feature of the runtime images (`php-nginx`, `node-nginx`, `python-nginx`): the nginx static-mode template has no root `location` block to include them. The snippets still render to `/etc/nginx/snippets/location.d/`. |
| `nginx/proxy/` | per-service `location` block (proxy mode) | Filename = lowercase service key + `.` + any name: `api.cache.conf` targets `PROXY_API_*` (the dot is the key boundary — `api` and `api_v2` don't collide); markers allowed: `api.prod-or-env-staging.https.conf`; bare `api.conf` works for backward compat. |

Example per-service snippet:

```nginx
# nginx/proxy/api.cache.conf — inside the API service's location block
proxy_cache_valid 200 10m;
proxy_cache_key "$scheme$request_method$host$request_uri";
```

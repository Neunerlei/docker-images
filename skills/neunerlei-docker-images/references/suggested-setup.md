# Suggested project setup

Recommended repository layout for a project running on these images: one multi-target `Dockerfile`, a dev compose (sources bind-mounted), a prod compose (pushed images behind an outer proxy), tests running in containers. Everything optional. Full guide with CI wiring: `docs/suggested-setup-and-usage.md`.

## Contents

- [Idea](#idea) — one Dockerfile, four targets; tests need only Docker
- [Multi-target Dockerfile](#multi-target-dockerfile) — base/dev/test/builder/prod stages
- [Dev compose](#dev-compose) — bind mounts, host ids, localhost ports
- [Tests](#tests) — `run --rm`, profiles, heavy deps
- [Prod compose](#prod-compose) — baked image, external proxy network, no ports
- [CI pipeline](#ci-pipeline) — test → push (sha tags) → deploy webhook
- [Compiled binaries](#compiled-binaries-on-the-nginx-image) — official toolchain image as builder, `neunerlei/nginx` as runtime
- [Adapting to other images](#adapting-to-other-images) — per-runtime commands

## Idea

One `Dockerfile`, four targets: **dev** (repo bind-mounted over the image at runtime), **test** (sources + dev dependencies baked in, runs the suite), **builder** (prod env, install + build), **prod** (boot artifacts + custom dir baked). One compose file per environment selects the target, so dev and prod share one definition instead of drifting apart. Tests run inside the test target — contributors and CI need nothing but Docker.

```
.
├── Dockerfile                  # one file, four targets
├── docker-compose.yml          # dev: builds dev target, bind-mounts sources
├── docker-compose.prod.yml     # prod: runs pushed images, no published ports
├── docker/
│   ├── app/                    # the project's /container/custom content
│   │                           # (nginx snippets, entrypoint hooks, env files)
│   └── certs/                  # optional TLS certs for local https (gitignored)
└── .github/workflows/deploy.yml  # tests → build & push → deploy webhook
```

`docker/app` IS the custom-dir content. Dev bind-mounts it (edits live, no rebuild); prod bakes it into the image (self-contained; entrypoint never needs write access to the custom dir).

## Multi-target Dockerfile

Node example; the shape is identical for every image — only install/build commands and the web-process variable change.

```dockerfile
FROM neunerlei/node-nginx:24 AS app_base
RUN apt-get update && apt-get install -y --no-install-recommends <runtime-tools> \
    && rm -rf /var/lib/apt/lists/*

FROM app_base AS app_dev        # usually empty; exists so dev/prod differ explicitly

FROM app_base AS app_test       # sources + FULL install (dev deps included)
COPY --chown=www-data:www-data . .
RUN init-build-env --allow-boot # test target IS booted → no boot-refusal marker
RUN pnpm install --frozen-lockfile

FROM app_base AS builder        # prod env; never booted, artifacts copied out
COPY --chown=www-data:www-data . .
RUN init-build-env              # writes marker → stage refuses to boot later
RUN pnpm install --frozen-lockfile && pnpm build && pnpm prune --prod

FROM app_base AS app_prod
WORKDIR /var/www/html
COPY --from=builder --chown=www-data:www-data /var/www/html/build ./build
COPY --from=builder --chown=www-data:www-data /var/www/html/node_modules ./node_modules
COPY --from=builder --chown=www-data:www-data /var/www/html/package.json ./
COPY --chown=www-data:www-data docker/app /container/custom
ENV NODE_WEB_COMMAND="node /var/www/html/build/index.js"
```

- `init-build-env`, never a bare `RUN /container/entrypoint/entrypoint.sh` (deprecated). The marker makes a builder stage un-bootable — it can never ship as a final image by accident; the booted test target uses `--allow-boot`.
- Dependencies before sources: keep the lockfile-only `COPY` + install ahead of the source `COPY` where the toolchain allows, so source edits don't invalidate dependency layers.

## Dev compose

```yaml
services:
  app:
    build: { context: ., target: app_dev }
    restart: no                 # a dead dev container stays dead and visible
    volumes:
      - ./:/var/www/html        # live sources
      - ./docker/app:/container/custom
      - app_data:/data          # persistent state
    environment:
      ENVIRONMENT: dev
      PUID: ${PUID:-1000}       # host ids → bind-mount writes land host-owned
      PGID: ${PGID:-1000}
      NODE_SERVICE_PORT: '5173'
      # quoting keeps the && chain in ONE sh argument (supervisor shlex-splits)
      NODE_WEB_COMMAND: "sh -lc 'pnpm install && pnpm dev --host'"
    ports: ['127.0.0.1:5173:5173']  # localhost only
    extra_hosts: [host.docker.internal:host-gateway]  # reach host services

  node-test:
    build: { context: ., target: app_test }
    profiles: ['test']          # keeps it out of plain `docker compose up`
    restart: no
    command: sh -lc 'pnpm check && pnpm test'

volumes:
  app_data: {}
```

## Tests

```sh
docker compose --profile test run --rm node-test
```

`run --rm`, not `up`: `run` propagates the suite's exit code; `up` reports compose's own status — green pipeline, red suite. Same image runs locally and in CI (exact runtime version + system packages, no host toolchain, no CI setup steps). Heavy dependencies fine: install browsers in the base/test target (`RUN playwright install …`) and give the service `shm_size: 1gb`.

## Prod compose

```yaml
services:
  app:
    image: ${APP_IMAGE}         # from the registry; build: docker build --target app_prod
    restart: always
    volumes: [app_data:/data]   # state only — code and config are baked in
    env_file: [.env]
    environment:
      PUID: ${PUID:-1000}       # match whatever wrote /data first
      PGID: ${PGID:-1000}
    healthcheck:
      test: curl --fail http://localhost/api/health || exit 1
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 30s
    networks: [default, proxy-network]

networks:
  proxy-network:
    external: true              # created by the outer proxy (Traefik, Dokploy, …)

volumes:
  app_data: {}
```

Notable by absence: no `ports` (the proxy routes + terminates TLS over `proxy-network`), no code/config mounts. Workers (queues, schedulers): same image, a `*_WORKER_COMMAND` instead of the web stack.

## CI pipeline

1. **test** — build + `docker compose --profile test run --rm <test-service>`.
2. **build-and-push** — `target: app_prod` (the deployable image is never the default target); registry paths must be lowercase (`${GITHUB_REPOSITORY,,}` — owner names may contain uppercase); push `<sha>` + `latest` tags.
3. **deploy** — curl the deploy webhook; the platform pulls. Pin production to sha tags; `:latest` is for local convenience.

## Compiled binaries on the nginx image

No `neunerlei/rust-nginx` image exists on purpose: a compiled binary needs no runtime toolchain, the official language image is the on-demand toolchain. Two-stage Dockerfile — builder stage from the official image, runtime stage `neunerlei/nginx`; the binary runs inside the proxy container via `PROXY_<KEY>_COMMAND` with nginx in front of it (details: `references/nginx.md` → Backends inside the container).

```dockerfile
# Debian codename must match the neunerlei/nginx base (trixie today) — a
# binary built against a newer glibc than the runtime image's does not start.
# Source of truth: source-image-os in the repo's publish workflow.
FROM rust:<minor>-slim-<codename> AS builder
WORKDIR /build
# Keep target/ out of the build context (.dockerignore) — the binary is copied out of the cache mount anyway.
COPY . .
# The cache mount is not part of the layer → copy the binary out in the SAME
# RUN. On CI without a persistent cache expect a full build.
RUN --mount=type=cache,target=/build/target cargo build --release --locked \
    && install -m 0755 target/release/my-app /usr/local/bin/my-app

FROM neunerlei/nginx:latest
COPY --from=builder /usr/local/bin/my-app /usr/local/bin/my-app
# Smoke test: --version or any command that loads the binary and exits — a glibc mismatch then fails the build, not the first container start.
RUN /usr/local/bin/my-app --version
```

- `init-build-env` is only needed if a `build.rs` of the crate reads container variables.
- Compose: `PROXY_<KEY>_COMMAND` + `PROXY_<KEY>_PORT` (quote the port only in mapping style: `PROXY_APP_PORT: "8080"`), optional `PROXY_<KEY>_STOP_WAIT_SECS` with `stop_grace_period` above it, `USER_OWNED_DIRECTORIES` for the state volume.

```yaml
services:
  app:
    image: myapp:prod
    ports: ["80:80"]
    stop_grace_period: 45s    # above PROXY_APP_STOP_WAIT_SECS, or Docker kills first
    volumes: [app_state:/data]
    environment:
      - PROXY_APP_COMMAND=/usr/local/bin/my-app --listen 8080
      - PROXY_APP_PORT=8080
      - PROXY_APP_STOP_WAIT_SECS=30
      - USER_OWNED_DIRECTORIES=/data
volumes:
  app_state: {}
```

A project that ships its own supervisor program template for the binary deletes it and sets `PROXY_<KEY>_COMMAND` instead; its chown hook becomes `USER_OWNED_DIRECTORIES`.

## Adapting to other images

| Concern | node-nginx | php-nginx | python-nginx | nginx |
|---|---|---|---|---|
| Web process | `NODE_WEB_COMMAND`, `NODE_SERVICE_PORT` | PHP-FPM, automatic | `PYTHON_APP_MODULE` + gunicorn vars | proxy mode; a compiled backend runs inside the container via `PROXY_<KEY>_COMMAND` (see [Compiled binaries](#compiled-binaries-on-the-nginx-image)) |
| Dependency install | `pnpm install --frozen-lockfile` | `composer install` | `gosu www-data pip install -r requirements.txt` | — (bake the binary in) |
| Test command | `pnpm test` | `phpunit` / `pest` | `pytest` | — (smoke test in the Dockerfile) |
| Build-mode env for tests | `init-build-env --allow-boot` | same | same | — |

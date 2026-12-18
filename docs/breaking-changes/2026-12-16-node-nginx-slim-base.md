# Breaking Change: node-nginx Is Built on the Slim Node Image

## What Changed

`node-nginx` is built on the official **slim** Node image (`node:<version>-<codename>-slim`) instead of the full one. The image shrinks from about 1.6 GB to about 0.7 GB.

The full Node image is Debian plus the `buildpack-deps` toolchain: compilers, headers, image and version-control tools that Node.js itself never needs. None of it was listed anywhere in this image's documentation; it was simply inherited. What the change removes:

- **The C/C++ toolchain** from `buildpack-deps`: `gcc`, `g++`, `make`, `autoconf`, `automake`, `binutils` and the development headers (`libc6-dev`, `libssl-dev`, `zlib1g-dev`, …).
- **Tools that came with it:** ImageMagick (`convert`, …), `mercurial`, `subversion`, `procps` (`ps`, `top`, …) and `gnupg` (`gpg`).

What stays, because the image installs it itself or Node ships it: `node`, `npm`, `npx`, `corepack`, `yarn`, `pnpm`, nginx, supervisor, `git`, `curl`, `wget`, `openssl`, `openssh-client`, `less`, `patch`, `python3` (supervisor's runtime — also what node-gyp needs), `7zip`, `nano`, `gosu`.

## Who Is Affected

Normally nobody. The images are built for Debian on the two common platforms, `amd64` and `arm64`, and current native addons come with prebuilt binaries for both: an ordinary `npm ci` or `pnpm install` installs those and never touches a compiler, so there should normally be nothing failing.

What fails is an install that compiles for a reason of its own:

- **A private addon without prebuilt binaries**, or a dependency pinned to an old version that has no prebuilt binary for these platforms or the current Node version. `npm install` / `pnpm install` then falls back to `node-gyp`, which needs `make` and a C++ compiler, and fails in that step.
- **A build that is forced to compile**, for example `npm rebuild --build-from-source` or `npm_config_build_from_source=true` in the environment.

Separate from compiling: **Dockerfile steps, entrypoint hooks or scripts that call one of the removed tools** — a `ps` in a health check, `gpg` for a signature check, `convert` for an image resize.

- **Not affected:** projects that install pure-JS dependencies or addons with prebuilt binaries, and everything that uses only what the image ships.

## How to Fix It

Install what a step needs in the stage that runs it, and keep it out of the final stage so the image stays small:

```dockerfile
FROM neunerlei/node-nginx:24 AS app_base
# Only if dependencies have to be compiled in this stage:
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && rm -rf /var/lib/apt/lists/*
```

The same line works for the tools: add `procps`, `gnupg` or `imagemagick` to the `apt-get install` list. `wget` did not need this treatment — the image installs it itself since this change.

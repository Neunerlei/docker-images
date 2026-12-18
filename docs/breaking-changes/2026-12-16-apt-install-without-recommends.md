# Breaking Change: Packages Are Installed Without Recommends

## What Changed

The image installer (`installer.sh`) installs its apt packages with `--no-install-recommends`. What ends up in an image is what its Dockerfile lists (`--add-dependency` and the defaults) plus the hard dependencies of those packages. Until now every *recommended* package came along as well, unlisted and unaccounted for.

The recommended packages this removes, measured on the images of 2026-12-16:

| Image | Gone | Size |
|---|---|---|
| php-nginx | `mesa-vulkan-drivers` (recommended by `libvulkan1`) | ≈ 79 MB |
| python-nginx | `sq` (Sequoia PGP, recommended by `dpkg-dev`), `manpages`, a few small libraries. The C/C++ toolchain that used to arrive the same way is listed explicitly now and stays — deprecated, see [python-nginx Without a Compiler](../migration/2026-12-17-python-nginx-without-compiler.md) | ≈ 30 MB |
| all images | `patch` (recommended by `git`) and `xauth` (recommended by `openssh-client`) | < 1 MB |

`less` was in the same position — recommended by `git`, never listed — and is now an explicit default dependency, so `git log` keeps working in a terminal.

## Who Is Affected

Normally nobody. The packages that disappeared were never part of any list — they arrived as recommended companions of other packages — and an ordinary project does not call them. What stops working:

- **Anything that shells out to `/usr/bin/patch`** in a `RUN` step, an entrypoint hook or a build script — for example Composer's `cweagans/composer-patches` plugin, which applies patches with the `patch` command.
- **Anyone using X11 forwarding over ssh** (`xauth`).
- **Anyone using `sq`, `sqv` or the man pages** inside python-nginx.
- **Not affected:** everything that only uses what the image lists — nginx, supervisor, git, ssh, curl, openssl, the runtime itself, `less`. Compiling in python-nginx keeps working too; its end date is a separate, announced [migration](../migration/2026-12-17-python-nginx-without-compiler.md).

## How to Fix It

Install what your build needs in the stage that needs it, as for any other tool (see "The multi-target Dockerfile" in [suggested-setup-and-usage.md](../suggested-setup-and-usage.md)):

```dockerfile
FROM neunerlei/php-nginx:8.6 AS app_base
RUN apt-get update \
    && apt-get install -y --no-install-recommends patch \
    && rm -rf /var/lib/apt/lists/*
```

`xauth` or `sq` go on the same `apt-get install` line.

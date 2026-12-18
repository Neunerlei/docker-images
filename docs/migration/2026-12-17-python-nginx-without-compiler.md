# Migration Guide: python-nginx Without a Compiler

> **Compatibility layer:** Since the images are bound to the software version they contain, breaking changes can not be introduced easily. Therefore we provide an internal compatibility layer for this migration — here: the compiler stays in the image and keeps working. A build step that compiles something from source is told about the deprecation, at build time where possible and otherwise at every container start. The layer will be present until **2027-12-17**. After that point, it may be removed at any time, and a build that still needs the image's compiler fails — so move the compiler into your own build until then.

## What Changed

python-nginx ships a complete C/C++ toolchain — `gcc`, `g++`, `make`, `binutils`, the development headers, about 290 MB — that nothing in the image itself uses. It arrived by accident: `python3-pip` *recommends* `build-essential` and `python3-dev`, and the installer used to install recommended packages without anyone asking for them.

Its only effect: `pip install`, `uv sync`, `poetry install` and the like can compile a package that has no wheel for the platform. That is rare for current releases on `amd64` and `arm64`, but it happens — an old version pinned below the first release with `arm64` wheels, a private package published as an sdist, a git dependency with a C extension.

On 2026-12-16 the installer stopped installing recommended packages. To keep such builds working, python-nginx now lists the toolchain explicitly — **deprecated**:

- **Until 2027-12-17** the compiler stays and works as before. It is wrapped, so that a build relying on it says so:
  - The **first compile in a build step** is recorded and warned about in the build log: `[DEPRECATION] A package is being compiled from source (gcc, package: <name>)`, with the build step and a pointer to this guide.
  - Every **container start** of an image whose build compiled something prints the warning again: `[ENTRYPOINT] Warning: a build step of this image compiled '<name>' from source …`.
- **On 2027-12-17** the compiler is removed and the image shrinks by about 290 MB. A build that still compiles then fails with `error: [Errno 2] No such file or directory: 'gcc'`.

The warning at container start is the reliable half of the mechanism. Build tools handle the compiler's output differently: pip passes it through, a build running as root can write to the build step's stderr, but a tool that captures the compiler's output in a non-root build (uv behind `gosu www-data`) shows nothing during the build — the record inside the image still reaches the next container start.

## Who Is Affected

- **Projects whose Docker build compiles with the image's compiler.** They do not have to find out by reading package lists: the warning names the package, the compiler and the build step, at build time and at container start.
- **Not affected:** projects that install from wheels only. They see no warning at all.
- **Projects that install their own compiler in the meantime** keep seeing the warning until the image drops its compiler: `apt-get install build-essential` finds the compiler already present and changes nothing, so their build still runs the image's wrapped compiler. That is expected; the warning disappears with the first image that no longer ships the compiler.

## What to Do

Install the compiler in the stage of your Dockerfile that compiles, and keep it out of the final stage:

```dockerfile
FROM neunerlei/python-nginx:3.13 AS builder
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && rm -rf /var/lib/apt/lists/*
RUN pip install -r requirements.txt

FROM neunerlei/python-nginx:3.13
COPY --from=builder /opt/venv/lib/python3.13/site-packages /opt/venv/lib/python3.13/site-packages
```

`build-essential` is enough: the headers of the image's own Python ship with it, so `python3-dev` is not needed.

To find out whether a project is affected, rebuild it and look for `[DEPRECATION]` in the build log, or start the container and look for `compiled '…' from source` in its log.

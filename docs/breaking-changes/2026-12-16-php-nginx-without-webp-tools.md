# Breaking Change: php-nginx Without the WebP Command-Line Tools

## What Changed

The php-nginx images no longer install Debian's `webp` package — the WebP command-line tools `cwebp`, `dwebp`, `gif2webp`, `img2webp`, `vwebp`, `webpmux`, `webpinfo`, `anim_diff` and `anim_dump`.

gd keeps its WebP support: the headers and libraries the extension is compiled against (`libwebp-dev`) are still installed and listed in the Dockerfile.

The reason is size. The tools package itself is half a megabyte, but its `vwebp` viewer needs OpenGL, and that dependency chain (`libglut3.12` → `libglx0` → `libglx-mesa0` → `libgl1-mesa-dri` → `libgbm1` and `libvulkan1` → Mesa → LLVM 19) is about 200 MB, LLVM 19 alone being 124 MB — software no PHP extension uses. In the images built before this date the same chain brought `mesa-vulkan-drivers` (79 MB) along as a recommended package, so their content shrinks by roughly 280 MB in total with the [recommends change](./2026-12-16-apt-install-without-recommends.md) of the same day.

## Who Is Affected

Normally nobody: PHP and the gd extension work through the library (`libwebp`), not through the command-line tools, and the tools were never part of the image's documented contents.

Affected are projects that call one of these tools inside a php-nginx container: `webpmux` or `cwebp` in a `RUN` step, an entrypoint hook, a queue job or at runtime.

## How to Fix It

Install the tools in the stage that uses them, as for any other tool (see "The multi-target Dockerfile" in [suggested-setup-and-usage.md](../suggested-setup-and-usage.md)):

```dockerfile
FROM neunerlei/php-nginx:8.6 AS app_base
RUN apt-get update \
    && apt-get install -y --no-install-recommends webp \
    && rm -rf /var/lib/apt/lists/*
```

For a project that needs the tools this brings the graphics stack back — that is the price of `vwebp`, paid only by the images that want the package.

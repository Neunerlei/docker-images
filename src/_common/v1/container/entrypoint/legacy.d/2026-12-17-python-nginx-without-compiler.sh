# LEGACY LAYER — compiler deprecation (a build step compiled with the image's compiler)
# Migration guide: docs/migration/2026-12-17-python-nginx-without-compiler.md
# Compatibility layer until: 2027-12-17
#
# When this layer expires: delete this file and its call site in
# entrypoint.sh (search for "legacy_warn_about_compiled_sources"), drop the
# "--deprecate-compilers" flag together with the compiler packages from the
# Dockerfile that uses it (src/python-nginx/<version>/Dockerfile), remove the
# scenario tests/scenarios/compiler-deprecation and the unit test
# tests/unit/legacy-compiler-deprecation.bats, then note the removal in the
# migration guide. See docs/contributing.md, "Legacy compatibility layers
# (legacy.d)".
#
# WHY THIS LAYER EXISTS
#
# python-nginx used to carry a complete C/C++ toolchain that nothing in the
# image itself uses (~345 MB). It arrived as a Recommends of python3-pip, so a
# `pip install` of a package that has no wheel for the platform could compile
# it silently — and nothing told anyone. The toolchain is deprecated, but it
# stays for a year so that such builds keep working.
#
# THE MECHANISM (two halves)
#
#  1. BUILD TIME — the installer wraps the compiler drivers of an image that
#     opted in (--deprecate-compilers). The first compile in a consumer's
#     build step writes what was compiled (compiler, package, caller) into the
#     record file, and — when the build runs as root — prints the warning into
#     the build log as well. That second part is best effort only: pip and uv
#     swallow the compiler's own output when the build succeeds, and a
#     non-root build (pip runs as www-data in these images) can not write to
#     the build step's stderr.
#  2. BOOT TIME — this function. It is the reliable half: the record file is
#     part of the image, so every container start of an image whose build
#     compiled something prints the warning, until the image no longer ships
#     the compiler.
#
# This file provides functions only — it must not execute anything at source
# time. entrypoint.sh sources it before any state is changed.

# Prints the compiler deprecation warning when the build of this image
# compiled something with the compiler the image ships.
# Call site: entrypoint.sh, right after the installer registry is sourced
# (the registry carries the record path for images that opted in).
function legacy_warn_about_compiled_sources() {
    # Lowercase on purpose: an internal record path, not a template variable.
    # An exported CONTAINER_* constant would change the variable snapshot of
    # every scenario on every image for the sake of one image. The installer
    # writes the path into the generated installer registry for images that
    # opted in; everywhere else the variable is unset and this layer is inert.
    local record="${container_compile_deprecation_record:-}"
    [ -n "${record}" ] && [ -e "${record}" ] || return 0

    # "key: value" lines written by the compiler wrapper — plain text on
    # purpose, never sourced: the values describe a consumer's build.
    local compiler="unknown" package="unknown" caller="unknown" line
    {
        while IFS= read -r line; do
            case "${line}" in
                "compiler: "*) compiler="${line#compiler: }" ;;
                "package: "*)  package="${line#package: }" ;;
                "caller: "*)   caller="${line#caller: }" ;;
            esac
        done
    } < "${record}" 2>/dev/null || true

    echo "[ENTRYPOINT] Warning: a build step of this image compiled '${package}' from source with the compiler this image ships."
    echo "[ENTRYPOINT] Warning: that compiler is deprecated and will be removed on 2027-12-17 — from then on, rebuilding this image fails at that step."
    echo "[ENTRYPOINT] Warning: compiler used: ${compiler} (called by: ${caller})"
    echo "[ENTRYPOINT] Warning: install the compiler in the stage of your Dockerfile that compiles instead, e.g."
    echo "[ENTRYPOINT] Warning:     RUN apt-get update && apt-get install -y --no-install-recommends build-essential && rm -rf /var/lib/apt/lists/*"
    echo "Migration guide: https://github.com/Neunerlei/docker-images/blob/main/docs/migration/2026-12-17-python-nginx-without-compiler.md"
}

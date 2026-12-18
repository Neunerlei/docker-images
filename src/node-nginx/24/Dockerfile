# syntax = docker/dockerfile:1.14
ARG SOURCE_IMAGE
FROM ${SOURCE_IMAGE}

LABEL org.opencontainers.image.authors="Martin Neundorfer <code@neunerlei.eu>"
LABEL org.opencontainers.image.description="Lean Node.js image with an nginx server based on debian"

ENV TZ=UTC
# Make the utility commands in /container/bin callable by name from fresh
# shells (docker exec, Dockerfile RUN steps in builder stages). The entrypoint
# prepends the directory at runtime, but that only reaches its own processes.
ENV PATH="/container/bin:$PATH"

RUN --mount=type=cache,id=apt-cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lib,target=/var/lib/apt,sharing=locked\
    --mount=type=bind,from=common,source=v1,target=/tmp/installer \
    bash /tmp/installer/installer.sh \
    --exec-after-dependencies "npm install -g pnpm" \
    --env-wrap "/usr/local/bin/node" \
    --user-owned-dir "/usr/local/lib/node_modules" \
    --www-data-wrap "/usr/local/bin/npm" \
    --www-data-wrap "/usr/local/bin/pnpm" \
    --add-dependency "wget"
    # The base is the SLIM node image (node:<version>-<codename>-slim): no
    # compilers, no imagemagick/mercurial/subversion, no procps. wget came with
    # the former full base and is asked for often enough to ship it explicitly.
    # Anything else a project needs belongs in its own base stage (see the
    # breaking-change note for the slim switch).

# Load image specific files.
# --chmod makes the copied modes independent of the checkout umask: COPY
# otherwise preserves the build context's modes verbatim, so a umask-002
# tree would bake 664/775 into the image where the umask-022 registry builds
# bake 644/755. u=rwX,go=rX fixes that: capital X sets the execute bit only
# on directories and on files that already carry it, and git preserves the
# executable bit across checkouts regardless of umask — so the result is
# stable (directories 755, files 644, executable files 755) and matches the
# umask-022 builds. The common layer needs no equivalent: installer.sh
# copies it inside a RUN step, which always runs with the daemon's fixed
# umask. Symbolic --chmod needs Dockerfile frontend 1.14+ (the syntax pin
# above): older frontends accept the flag and silently ignore it.
COPY --chown=www-data:www-data --chmod=u=rwX,go=rX container /container
COPY --chown=www-data:www-data --chmod=u=rwX,go=rX src /var/www/html

SHELL ["/bin/bash", "-c"]
WORKDIR /var/www/html

# The global node_modules directory is created and handed to www-data by the
# installer (--user-owned-dir above), so www-data can install global packages
# — there is nothing left to do here. Do NOT re-chown it in a separate RUN
# step: a chown over files of an earlier layer copies every file into the new
# layer (322 MB with pnpm) and splits pnpm's hard-linked command names into
# separate copies of the executable. The npm cache needs no dedicated
# directory either: npm writes it into the www-data home
# (/container/work/www-data-home) on demand.

# Remove the "node" user, so we do not create conflicts with www-data
RUN userdel -r node || true

EXPOSE 80

USER root

ENTRYPOINT ["/container/entrypoint/entrypoint.sh"]

# tini (a default dependency, installed by the installer) becomes PID 1: it
# reaps orphaned processes and forwards the stop signals to supervisord.
# run-supervisor starts supervisord and owns the container exit code — 70
# after a fatal program failure (see docs/common.md, "Supervisor and Fatal
# Failures").
CMD ["tini", "-g", "--", "/container/bin/run-supervisor"]

# syntax = docker/dockerfile:1.14
ARG SOURCE_IMAGE
FROM ${SOURCE_IMAGE}

LABEL org.opencontainers.image.authors="Martin Neundorfer <code@neunerlei.eu>"
LABEL org.opencontainers.image.description="Lean Python image with Nginx, Gunicorn, and Flask support, based on Debian."

ENV TZ=UTC
# Make the utility commands in /container/bin callable by name from fresh
# shells (docker exec, Dockerfile RUN steps in builder stages). The entrypoint
# prepends the directory at runtime, but that only reaches its own processes.
ENV PATH="/container/bin:$PATH"

# Use the installer to add Python's package manager and venv tool.
# Also ensure net-tools is installed for some legacy networking commands if needed.
#
# DEPRECATED: the C/C++ toolchain (build-essential, python3-dev, ~250 MB).
# Nothing in this image uses it. It used to arrive unasked for, as a Recommends
# of python3-pip, and made `pip install` able to compile a package that has no
# wheel for the platform. It stays for a grace period so such builds keep
# working, but it is listed explicitly now and its compilers are wrapped
# (--deprecate-compilers): a build step that compiles is told at build time
# (when it runs as root) and at every container start. On 2027-12-17 the three
# flag lines below go — the image then builds without a compiler.
# Guide: docs/migration/2026-12-17-python-nginx-without-compiler.md
RUN --mount=type=cache,id=apt-cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lib,target=/var/lib/apt,sharing=locked\
    --mount=type=bind,from=common,source=v1,target=/tmp/installer \
    bash /tmp/installer/installer.sh \
      --user-owned-dir "/var/www/html/public" \
      --add-dependency "python3-pip" \
      --add-dependency "python3-venv" \
      --add-dependency "net-tools" \
      --exec-after-dependencies "python3 -m venv /opt/venv" \
      --exec-after-dependencies "/opt/venv/bin/pip install --no-cache-dir --upgrade pip" \
      --user-owned-dir "/opt/venv" \
      --env-wrap "/opt/venv/bin/python" \
      --env-wrap "/opt/venv/bin/pip" \
      --www-data-wrap "/opt/venv/bin/pip" \
      --add-dependency "build-essential" \
      --add-dependency "python3-dev" \
      --deprecate-compilers "2027-12-17" \
        "docs/migration/2026-12-17-python-nginx-without-compiler.md" \
      --tpl "gunicorn-conf" \
        --source "/container/templates/python/gunicorn.conf.py" \
        --target "/etc/gunicorn.conf.py"

# Set up the application directory and a virtual environment.
# This isolates our Python packages from the system's Python.
WORKDIR /var/www/html

# Make the venv's Python the default for subsequent commands.
ENV PATH="/opt/venv/bin:$PATH"

# Copy image-specific files (these are new files we will create).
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

# Creating a symlink to the global venv, so it is easily accessible when writing commands.
RUN ln -s /opt/venv /var/www/venv

# The pip upgrade runs inside the installer above (the second
# --exec-after-dependencies): the installer executes the post-dependency
# commands after the venv creation and BEFORE it generates the script wrappers
# (--env-wrap / --www-data-wrap). pip's self-upgrade overwrites its own
# console script at /opt/venv/bin/pip — run as a separate RUN here it would
# replace the generated wrapper (and its www-data switch) with a plain console
# script, so the upgrade has to happen before the wrapper step. The absolute
# path is required because /opt/venv/bin is not on the installer's PATH.
# Install Python dependencies from our requirements.txt into the virtual
# environment. This RUN stays after the COPY above because the installer
# already ran when requirements.txt enters the image; pip resolves through the
# generated wrapper, so the install runs as www-data.
RUN pip install --no-cache-dir -r requirements.txt

SHELL ["/bin/bash", "-c"]
EXPOSE 80

ENTRYPOINT ["/container/entrypoint/entrypoint.sh"]

# tini (a default dependency, installed by the installer) becomes PID 1: it
# reaps orphaned processes and forwards the stop signals to supervisord.
# run-supervisor starts supervisord and owns the container exit code — 70
# after a fatal program failure (see docs/common.md, "Supervisor and Fatal
# Failures").
CMD ["tini", "-g", "--", "/container/bin/run-supervisor"]

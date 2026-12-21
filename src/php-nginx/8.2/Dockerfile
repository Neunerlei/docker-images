# syntax = docker/dockerfile:1.14
ARG SOURCE_IMAGE
FROM ${SOURCE_IMAGE}

LABEL org.opencontainers.image.authors="Martin Neundorfer <code@neunerlei.eu>"
LABEL org.opencontainers.image.description="Lean PHP FPM image with an nginx server based on debian"

ENV TZ=UTC
# Make the utility commands in /container/bin callable by name from fresh
# shells (docker exec, Dockerfile RUN steps in builder stages). The entrypoint
# prepends the directory at runtime, but that only reaches its own processes.
ENV PATH="/container/bin:$PATH"

# Print the current PHP version
RUN php -v

# Add Composer (MUST be done before the installer)
COPY --from=index.docker.io/library/composer:latest /usr/bin/composer /usr/bin/composer

RUN --mount=type=cache,id=apt-cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lib,target=/var/lib/apt,sharing=locked\
    --mount=type=bind,from=common,source=v1,target=/tmp/installer \
    bash /tmp/installer/installer.sh \
      --env-wrap "/usr/local/bin/php" \
      --www-data-wrap "/usr/bin/composer" \
      --user-owned-dir "/usr/local/etc/php/conf.d" \
      --user-owned-dir "/usr/local/etc/php-fpm.d" \
      --add-dependency "libxml2-dev" \
      --add-dependency "tzdata" \
      --add-dependency "libicu-dev" \
      --add-dependency "libedit-dev" \
      --add-dependency "libzip-dev" \
      --add-dependency "libwebp-dev" \
      --tpl "php-ini" \
        --source-dir "/container/templates/php" \
        --source-dir "/container/custom/php" \
        --target-dir "/usr/local/etc/php/conf.d" \
        --pattern "*.ini" \
      --tpl "php-fpm" \
        --source-dir "/container/templates/php/fpm" \
        --source-dir "/container/custom/php/fpm" \
        --target-dir "/usr/local/etc/php-fpm.d" \
        --pattern "*.conf"

# Load image specific files.
# The files of this image type live in src/php-nginx/_common and reach the
# image through the "image-common" build context (the release tooling and the
# test suite pass it next to "common"). This version directory ships nothing
# of its own on top. Should this version ever need a file to differ from
# _common, put ONLY that file here at the same relative path and copy it
# below, after the two lines here — a later COPY replaces a shared file of the
# same path, it never removes one (dropping a shared file takes a RUN rm).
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
COPY --chown=www-data:www-data --chmod=u=rwX,go=rX --from=image-common container /container
COPY --chown=www-data:www-data --chmod=u=rwX,go=rX --from=image-common src /var/www/html

SHELL ["/bin/bash", "-c"]
WORKDIR /var/www/html

# @todo remove xmlrpc in the next release with breaking changes, it is a niche remnant from the TYPO3 era and not really used anymore.
RUN --mount=type=cache,id=apt-cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lib,target=/var/lib/apt,sharing=locked \
    --mount=type=bind,from=mlocati/php-extension-installer:latest,source=/usr/bin/install-php-extensions,target=/usr/local/bin/install-php-extensions \
    install-php-extensions \
        apcu \
        bcmath \
        bz2 \
        ctype \
        curl \
        exif \
        gd \
        iconv \
        intl \
        mbstring \
        mysqli \
        opcache \
        pcntl \
        pdo_mysql \
        pdo_pgsql \
        pdo_sqlite \
        pgsql \
        redis \
        xmlrpc \
        zip

# Remove default fpm pool config (This causes issues, because we want to listen to a socket, not port 9000)
RUN rm -rf /usr/local/etc/php-fpm.d/zz-docker.conf

EXPOSE 80

ENTRYPOINT ["/container/entrypoint/entrypoint.sh"]

# tini (a default dependency, installed by the installer) becomes PID 1: it
# reaps orphaned processes and forwards the stop signals to supervisord.
# run-supervisor starts supervisord and owns the container exit code — 70
# after a fatal program failure (see docs/common.md, "Supervisor and Fatal
# Failures").
CMD ["tini", "-g", "--", "/container/bin/run-supervisor"]

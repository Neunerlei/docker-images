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

# PHP 8.6 note: the official PHP docker images dropped the PEAR/pecl binaries
# with PHP 8.6 (PEAR is discontinued upstream, PECL is being sunset in favor
# of PIE), and the extension installer needs pecl for remotely pinned
# extensions — its "Supported PHP extensions" table marks apcu and redis
# unsupported on PHP 8.6 anyway. Two extensions of the shared 8.2 list are
# therefore compiled from source in the step AFTER the installer (which keeps
# handling the bundled ones):
# - apcu: 5.1.28 does not compile against PHP 8.6 (php_verror signature
#   change, XtOffsetOf removal). The fix is committed upstream, but the
#   5.1.29 release is blocked indefinitely by a GitHub billing issue on the
#   maintainer's account (krakjoe/apcu#634). We build the would-be 5.1.29
#   release commit.
# - redis: 6.3.0 does not compile against PHP 8.6 either. phpredis publishes
#   8.6-ready release candidates, so we build the latest RC.
# - xmlrpc is not supported on PHP 8.6 at all. It was already scheduled for
#   removal in the 8.2 Dockerfile @todo, so the 8.6 line drops it.
RUN --mount=type=cache,id=apt-cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lib,target=/var/lib/apt,sharing=locked \
    --mount=type=bind,from=mlocati/php-extension-installer:latest,source=/usr/bin/install-php-extensions,target=/usr/local/bin/install-php-extensions \
    install-php-extensions \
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
        zip

# The two pinned extensions (see the note above) — compiled without pecl:
# phpize, php-config, gcc and make are still present in the PHP 8.6 base
# images. apcu comes from GitHub codeload (the pinned commit carries no
# submodules); redis needs the PECL release archive instead, because the
# GitHub tarball omits the vendored liblzf submodule that its lzf
# compression builds from.
# @todo Drop this step and list "apcu" and "redis" in the
#       install-php-extensions call above again, once both have stable
#       releases for PHP 8.6 AND the extension installer supports them there
#       (or the suite migrates to its pecl-free successor
#       mlocati/install-php-extensions).
RUN --mount=type=cache,id=apt-cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lib,target=/var/lib/apt,sharing=locked \
    set -eux; \
    # Header packages for redis' zstd/lz4 compression, purged again below
    # (the runtime libraries stay: redis.so links them).
    apt-get update; \
    apt-get install -y --no-install-recommends liblz4-dev libxxhash-dev libzstd-dev; \
    cd /tmp; \
    curl -fsSL -o apcu.tgz https://codeload.github.com/krakjoe/apcu/tar.gz/66300e28647c16fef7672a5add532f4262b23a75; \
    tar xzf apcu.tgz; \
    cd apcu-66300e28647c16fef7672a5add532f4262b23a75; \
    phpize; \
    ./configure --enable-apcu --enable-apcu-debug=no; \
    make -j"$(nproc)"; \
    make install; \
    docker-php-ext-enable apcu; \
    cd /tmp; \
    curl -fsSL -o redis.tgz https://pecl.php.net/get/redis-6.4.0RC3.tgz; \
    tar xzf redis.tgz; \
    cd redis-6.4.0RC3; \
    phpize; \
    # Mirror the extension installer's redis recipe: sessions and json on
    # (defaults), igbinary/phpser/msgpack off (defaults), lzf compression
    # (bundled) plus zstd and lz4 compression against the system libraries
    # (--with-liblz4 is mandatory: phpredis supports ONLY system liblz4).
    ./configure --enable-redis-lzf --enable-redis-zstd --enable-redis-lz4 --with-liblz4; \
    make -j"$(nproc)"; \
    make install; \
    docker-php-ext-enable redis; \
    strip --strip-all "$(php-config --extension-dir)/apcu.so" "$(php-config --extension-dir)/redis.so"; \
    apt-get purge -y liblz4-dev libxxhash-dev libzstd-dev; \
    rm -rf /tmp/apcu* /tmp/redis*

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

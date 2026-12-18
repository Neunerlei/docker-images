# shellcheck shell=bash disable=SC1091,SC2030,SC2031,SC2016
# (why: the subjects are sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031); the try_files default is a single-quoted literal on purpose (SC2016).)
# tests/unit/image-env-php-nginx.bats
# Subject: src/php-nginx/_common/container/entrypoint/image-env.sh
# Builds: php-nginx
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The image environment of php-nginx (docs/contributing.md › "Image-specific
# defaults"): image_env_features selects CONTAINER_MODE before the custom env
# files load (PHP_WORKER_COMMAND switches to worker mode), image_env_defaults
# runs after every derive pass — the PHP, FPM and app defaults included — and
# image_env_validate checks the final values. The PHP_PROD_DEBUG branch is
# documented to recompute its local defaults on EVERY pass, so a value from a
# custom env file flips the tracked defaults on the next pass. Every tracked
# default routes through util.d/default-var.sh — the shared helper the
# entrypoint loads before image-env.sh, so setup() sources it alongside the
# subject.

setup() {
  # The "# Builds:" line selects the file in the runner; this guard repeats
  # the rule for direct bats runs, where NL_TEST_UNIT_BUILD carries the
  # running build (empty outside the runner).
  case "${NL_TEST_UNIT_BUILD:-}" in
    php-nginx) ;;
    *) skip "build not selected for this unit file: ${NL_TEST_UNIT_BUILD:-}" ;;
  esac
  if [ ! -e /container/entrypoint/image-env.sh ]; then
    skip "subject not in image: /container/entrypoint/image-env.sh"
  fi
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-image-env-php-XXXXXX)"
  export NL_TEST_TMP_DIR
  # The shared helper every documented default of the subject routes through.
  source /container/entrypoint/util.d/default-var.sh
  # The shared validator image_env_validate() delegates to (one home for the
  # shape of the PHP worker lifetime knobs).
  source /container/entrypoint/util.d/validate-worker-lifetime.sh
  # feature_registry starts empty in the entrypoint (declare -g).
  feature_registry=""
  # Source the subject file. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/image-env.sh
}

teardown() {
  if [ -n "${NL_TEST_TMP_DIR:-}" ]; then
    rm -rf "${NL_TEST_TMP_DIR}"
  fi
}

# This bats-core build ships no assertion library: a failing assertion is a
# command that returns non-zero, and bats renders its TAP failure block from
# whatever that command printed to stderr. The helpers below print
# "expected / actual" first, so every failure message names both values.
fail_test() {
  printf '%s\n' "${1:-assertion failed}" >&2
  return 1
}

in_registry() {
  # Features are matched as space-padded tokens (docs/contributing.md › 6).
  case " ${feature_registry-} " in
    *" ${1-} "*) return 0 ;;
  esac
  return 1
}

@test "image_env_features selects web mode and registers nginx with supervisor without a worker command" {
  unset CONTAINER_MODE PHP_WORKER_COMMAND
  image_env_features
  [ "${CONTAINER_MODE-}" = "web" ] || fail_test "expected CONTAINER_MODE: 'web', actual: '${CONTAINER_MODE-}'"
  in_registry nginx || fail_test "expected the 'nginx' feature in web mode, actual registry: '${feature_registry-}'"
  in_registry supervisor || fail_test "expected the 'supervisor' feature, actual registry: '${feature_registry-}'"
}

@test "image_env_features selects worker mode for PHP_WORKER_COMMAND and registers no nginx" {
  unset CONTAINER_MODE
  export PHP_WORKER_COMMAND="php artisan queue:work"
  image_env_features
  [ "${CONTAINER_MODE-}" = "worker" ] || fail_test "expected CONTAINER_MODE: 'worker', actual: '${CONTAINER_MODE-}'"
  in_registry supervisor || fail_test "expected the 'supervisor' feature in worker mode, actual registry: '${feature_registry-}'"
  if in_registry nginx; then
    fail_test "expected no 'nginx' feature in worker mode (the web server is disabled), actual registry: '${feature_registry-}'"
  fi
}

@test "image_env_features respects a preset mode" {
  export CONTAINER_MODE="web"
  unset PHP_WORKER_COMMAND
  image_env_features
  [ "${CONTAINER_MODE-}" = "web" ] || fail_test "expected the preset mode to be respected, actual: '${CONTAINER_MODE-}'"
}

@test "image_env_defaults applies the php defaults on a clean environment" {
  unset PHP_TIMEZONE PHP_UPLOAD_MAX_FILESIZE PHP_POST_MAX_SIZE PHP_MEMORY_LIMIT \
    PHP_PROD_DISPLAY_ERRORS PHP_PROD_DISPLAY_STARTUP_ERRORS PHP_PROD_ERROR_REPORTING \
    PHP_PROD_OPCACHE_VALIDATE_TIMESTAMPS PHP_WORKER_PROCESS_COUNT PHP_WORKER_STOP_WAIT_SECS \
    PHP_WORKER_MAX_LIFETIME PHP_WORKER_MAX_LIFETIME_JITTER \
    WORKER_MAX_LIFETIME WORKER_MAX_LIFETIME_JITTER WORKER_STOP_WAIT_SECS \
    PHP_FPM_MAX_CHILDREN PHP_FPM_START_SERVERS PHP_FPM_MIN_SPARE_SERVERS \
    PHP_FPM_MAX_SPARE_SERVERS PHP_FPM_MAX_REQUESTS NGINX_TRY_FILES APP_ENV APP_DEBUG \
    TZ MAX_UPLOAD_SIZE PHP_PROD_DEBUG
  export ENVIRONMENT="production"
  image_env_defaults
  [ "${PHP_TIMEZONE-}" = "" ] || fail_test "expected PHP_TIMEZONE: '' without TZ, actual: '${PHP_TIMEZONE-}'"
  [ "${PHP_MEMORY_LIMIT-}" = "1024M" ] || fail_test "expected PHP_MEMORY_LIMIT: '1024M', actual: '${PHP_MEMORY_LIMIT-}'"
  [ "${PHP_FPM_MAX_CHILDREN-}" = "20" ] || fail_test "expected PHP_FPM_MAX_CHILDREN: '20', actual: '${PHP_FPM_MAX_CHILDREN-}'"
  [ "${PHP_FPM_START_SERVERS-}" = "2" ] || fail_test "expected PHP_FPM_START_SERVERS: '2', actual: '${PHP_FPM_START_SERVERS-}'"
  [ "${PHP_FPM_MIN_SPARE_SERVERS-}" = "1" ] || fail_test "expected PHP_FPM_MIN_SPARE_SERVERS: '1', actual: '${PHP_FPM_MIN_SPARE_SERVERS-}'"
  [ "${PHP_FPM_MAX_SPARE_SERVERS-}" = "4" ] || fail_test "expected PHP_FPM_MAX_SPARE_SERVERS: '4', actual: '${PHP_FPM_MAX_SPARE_SERVERS-}'"
  [ "${PHP_FPM_MAX_REQUESTS-}" = "500" ] || fail_test "expected PHP_FPM_MAX_REQUESTS: '500', actual: '${PHP_FPM_MAX_REQUESTS-}'"
  [ "${NGINX_TRY_FILES-}" = '$uri $uri/ /index.php$is_args$args' ] \
    || fail_test "expected NGINX_TRY_FILES: '\$uri \$uri/ /index.php\$is_args\$args', actual: '${NGINX_TRY_FILES-}'"
  [ "${PHP_CONFIG_DIR-}" = "/usr/local/etc/php/conf.d" ] || fail_test "expected PHP_CONFIG_DIR: '/usr/local/etc/php/conf.d', actual: '${PHP_CONFIG_DIR-}'"
  [ "${PHP_FPM_CONFIG_DIR-}" = "/usr/local/etc/php-fpm.d" ] || fail_test "expected PHP_FPM_CONFIG_DIR: '/usr/local/etc/php-fpm.d', actual: '${PHP_FPM_CONFIG_DIR-}'"
  [ "${APP_ENV-}" = "prod" ] || fail_test "expected APP_ENV: 'prod' in production, actual: '${APP_ENV-}'"
  [ "${APP_DEBUG-}" = "0" ] || fail_test "expected APP_DEBUG: '0' in production without PHP_PROD_DEBUG, actual: '${APP_DEBUG-}'"
}

@test "image_env_defaults follows MAX_UPLOAD_SIZE into the php limits" {
  # docs/common.md › "Environment Files": MAX_UPLOAD_SIZE=500M in a .env
  # now really sets the PHP upload limits too.
  unset PHP_UPLOAD_MAX_FILESIZE PHP_POST_MAX_SIZE CONTAINER_MODE PHP_WORKER_COMMAND
  export MAX_UPLOAD_SIZE="500M"
  image_env_defaults
  [ "${PHP_UPLOAD_MAX_FILESIZE-}" = "500M" ] || fail_test "expected PHP_UPLOAD_MAX_FILESIZE: '500M', actual: '${PHP_UPLOAD_MAX_FILESIZE-}'"
  [ "${PHP_POST_MAX_SIZE-}" = "500M" ] || fail_test "expected PHP_POST_MAX_SIZE: '500M', actual: '${PHP_POST_MAX_SIZE-}'"
}

@test "image_env_defaults takes PHP_TIMEZONE from TZ" {
  unset PHP_TIMEZONE CONTAINER_MODE PHP_WORKER_COMMAND
  export TZ="Europe/Berlin"
  image_env_defaults
  [ "${PHP_TIMEZONE-}" = "Europe/Berlin" ] || fail_test "expected PHP_TIMEZONE: 'Europe/Berlin', actual: '${PHP_TIMEZONE-}'"
}

@test "the PHP_PROD_DEBUG defaults follow a value that arrives on a later pass" {
  # PHP_PROD_DEBUG may come from a custom env file: the local production
  # defaults are recomputed on EVERY pass and the tracked defaults follow
  # along (source).
  unset PHP_PROD_DISPLAY_ERRORS PHP_PROD_DISPLAY_STARTUP_ERRORS PHP_PROD_ERROR_REPORTING \
    PHP_PROD_OPCACHE_VALIDATE_TIMESTAMPS PHP_PROD_DEBUG CONTAINER_MODE PHP_WORKER_COMMAND
  image_env_defaults
  [ "${PHP_PROD_DISPLAY_ERRORS-}" = "Off" ] || fail_test "expected the production default 'Off', actual: '${PHP_PROD_DISPLAY_ERRORS-}'"
  [ "${PHP_PROD_ERROR_REPORTING-}" = "E_ALL & ~E_DEPRECATED & ~E_STRICT" ] \
    || fail_test "expected the strict production error reporting, actual: '${PHP_PROD_ERROR_REPORTING-}'"
  [ "${PHP_PROD_OPCACHE_VALIDATE_TIMESTAMPS-}" = "0" ] \
    || fail_test "expected opcache timestamp validation off by default, actual: '${PHP_PROD_OPCACHE_VALIDATE_TIMESTAMPS-}'"
  export PHP_PROD_DEBUG="true"
  image_env_defaults
  [ "${PHP_PROD_DISPLAY_ERRORS-}" = "On" ] || fail_test "expected 'On' with PHP_PROD_DEBUG=true, actual: '${PHP_PROD_DISPLAY_ERRORS-}'"
  [ "${PHP_PROD_DISPLAY_STARTUP_ERRORS-}" = "On" ] || fail_test "expected 'On' with PHP_PROD_DEBUG=true, actual: '${PHP_PROD_DISPLAY_STARTUP_ERRORS-}'"
  [ "${PHP_PROD_ERROR_REPORTING-}" = "E_ALL & ~E_DEPRECATED" ] \
    || fail_test "expected the relaxed error reporting with PHP_PROD_DEBUG=true, actual: '${PHP_PROD_ERROR_REPORTING-}'"
  [ "${PHP_PROD_OPCACHE_VALIDATE_TIMESTAMPS-}" = "1" ] \
    || fail_test "expected opcache timestamp validation on with PHP_PROD_DEBUG=true, actual: '${PHP_PROD_OPCACHE_VALIDATE_TIMESTAMPS-}'"
}

@test "APP_DEBUG follows the PHP_PROD_DEBUG branch in production" {
  # docs/contributing.md › "Image-specific defaults": a production boot with
  # PHP_PROD_DEBUG=true enables app debug.
  unset APP_DEBUG PHP_PROD_DEBUG APP_ENV CONTAINER_MODE PHP_WORKER_COMMAND
  export ENVIRONMENT="production"
  export PHP_PROD_DEBUG="true"
  image_env_defaults
  [ "${APP_DEBUG-}" = "1" ] || fail_test "expected APP_DEBUG: '1' for production with PHP_PROD_DEBUG=true, actual: '${APP_DEBUG-}'"
}

@test "APP_DEBUG follows APP_ENV in production" {
  unset APP_DEBUG APP_ENV PHP_PROD_DEBUG CONTAINER_MODE PHP_WORKER_COMMAND
  export ENVIRONMENT="production"
  export APP_ENV="dev"
  image_env_defaults
  [ "${APP_DEBUG-}" = "1" ] || fail_test "expected APP_DEBUG: '1' for a user-set APP_ENV=dev, actual: '${APP_DEBUG-}'"
}

@test "image_env_defaults mirrors the lifetime knobs on the generic names" {
  unset PHP_WORKER_MAX_LIFETIME PHP_WORKER_MAX_LIFETIME_JITTER PHP_WORKER_STOP_WAIT_SECS \
    WORKER_MAX_LIFETIME WORKER_MAX_LIFETIME_JITTER WORKER_STOP_WAIT_SECS CONTAINER_MODE PHP_WORKER_COMMAND
  export PHP_WORKER_MAX_LIFETIME="45"
  export PHP_WORKER_STOP_WAIT_SECS="20"
  image_env_defaults
  [ "${WORKER_MAX_LIFETIME-}" = "45" ] || fail_test "expected WORKER_MAX_LIFETIME: '45' (mirrored), actual: '${WORKER_MAX_LIFETIME-}'"
  [ "${WORKER_STOP_WAIT_SECS-}" = "20" ] || fail_test "expected WORKER_STOP_WAIT_SECS: '20' (mirrored), actual: '${WORKER_STOP_WAIT_SECS-}'"
}

@test "image_env_defaults is idempotent across passes" {
  unset PHP_MEMORY_LIMIT PHP_FPM_MAX_CHILDREN APP_ENV APP_DEBUG PHP_UPLOAD_MAX_FILESIZE
  export ENVIRONMENT="production"
  image_env_defaults
  first_pass="${PHP_MEMORY_LIMIT-}|${PHP_FPM_MAX_CHILDREN-}|${APP_ENV-}|${APP_DEBUG-}"
  image_env_defaults
  [ "${first_pass}" = "${PHP_MEMORY_LIMIT-}|${PHP_FPM_MAX_CHILDREN-}|${APP_ENV-}|${APP_DEBUG-}" ] \
    || fail_test "expected identical values across passes, actual: '${first_pass}' vs '${PHP_MEMORY_LIMIT-}|${PHP_FPM_MAX_CHILDREN-}|${APP_ENV-}|${APP_DEBUG-}'"
}

@test "image_env_validate rejects a PHP worker lifetime outside the 9-digit shape" {
  unset CONTAINER_MODE PHP_WORKER_COMMAND PHP_WORKER_MAX_LIFETIME PHP_WORKER_MAX_LIFETIME_JITTER
  export PHP_WORKER_MAX_LIFETIME="1234567890"
  export PHP_WORKER_MAX_LIFETIME_JITTER=0
  run image_env_validate
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"PHP_WORKER_MAX_LIFETIME must be a plain integer"*) ;;
    *) fail_test "expected the lifetime error naming PHP_WORKER_MAX_LIFETIME, actual output: '${output}'" ;;
  esac
}

@test "image_env_validate passes valid lifetime knobs" {
  unset CONTAINER_MODE PHP_WORKER_COMMAND PHP_WORKER_MAX_LIFETIME PHP_WORKER_MAX_LIFETIME_JITTER
  export PHP_WORKER_MAX_LIFETIME=0 PHP_WORKER_MAX_LIFETIME_JITTER=999999999
  run image_env_validate
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
}

@test "image_env_validate notes an inert lifetime budget outside worker mode" {
  unset CONTAINER_MODE PHP_WORKER_COMMAND PHP_WORKER_MAX_LIFETIME PHP_WORKER_MAX_LIFETIME_JITTER
  export PHP_WORKER_MAX_LIFETIME=30 PHP_WORKER_MAX_LIFETIME_JITTER=0
  run image_env_validate
  [ "${status}" = "0" ] || fail_test "expected status: 0 (INFO, not an abort), actual: ${status} — output: ${output}"
  case "${output}" in
    *"only applies in worker mode"*) ;;
    *) fail_test "expected the inert-budget INFO, actual output: '${output}'" ;;
  esac
}

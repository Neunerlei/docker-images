# shellcheck shell=bash disable=SC1091,SC2030,SC2031,SC2016
# (why: the subjects are sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031); the try_files default is a single-quoted literal on purpose (SC2016).)
# tests/unit/image-env-python-nginx.bats
# Subject: src/python-nginx/3.13/container/entrypoint/image-env.sh
# Builds: python-nginx
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The image environment of python-nginx (docs/contributing.md › "Image-specific
# defaults"): image_env_features selects CONTAINER_MODE before the custom env
# files load (PYTHON_WORKER_COMMAND switches to worker mode), image_env_defaults
# runs after every derive pass — the gunicorn defaults included
# (docs/python-nginx.md › gunicorn settings) — and image_env_validate checks
# the final values. Every tracked default routes through
# util.d/default-var.sh — the shared helper the entrypoint loads before
# image-env.sh, so setup() sources it alongside the subject.

setup() {
  # The "# Builds:" line selects the file in the runner; this guard repeats
  # the rule for direct bats runs, where NL_TEST_UNIT_BUILD carries the
  # running build (empty outside the runner).
  case "${NL_TEST_UNIT_BUILD:-}" in
    python-nginx) ;;
    *) skip "build not selected for this unit file: ${NL_TEST_UNIT_BUILD:-}" ;;
  esac
  if [ ! -e /container/entrypoint/image-env.sh ]; then
    skip "subject not in image: /container/entrypoint/image-env.sh"
  fi
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-image-env-python-XXXXXX)"
  export NL_TEST_TMP_DIR
  # The shared helper every documented default of the subject routes through.
  source /container/entrypoint/util.d/default-var.sh
  # The shared validator image_env_validate() delegates to (one home for the
  # shape of the PYTHON worker lifetime knobs).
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
  unset CONTAINER_MODE PYTHON_WORKER_COMMAND
  image_env_features
  [ "${CONTAINER_MODE-}" = "web" ] || fail_test "expected CONTAINER_MODE: 'web', actual: '${CONTAINER_MODE-}'"
  in_registry nginx || fail_test "expected the 'nginx' feature in web mode, actual registry: '${feature_registry-}'"
  in_registry supervisor || fail_test "expected the 'supervisor' feature, actual registry: '${feature_registry-}'"
}

@test "image_env_features selects worker mode for PYTHON_WORKER_COMMAND and registers no nginx" {
  unset CONTAINER_MODE
  export PYTHON_WORKER_COMMAND="python worker.py"
  image_env_features
  [ "${CONTAINER_MODE-}" = "worker" ] || fail_test "expected CONTAINER_MODE: 'worker', actual: '${CONTAINER_MODE-}'"
  in_registry supervisor || fail_test "expected the 'supervisor' feature in worker mode, actual registry: '${feature_registry-}'"
  if in_registry nginx; then
    fail_test "expected no 'nginx' feature in worker mode (the web server is disabled), actual registry: '${feature_registry-}'"
  fi
}

@test "image_env_features registers supervisor in worker mode too" {
  unset CONTAINER_MODE
  export PYTHON_WORKER_COMMAND="python worker.py"
  image_env_features
  in_registry supervisor || fail_test "expected 'supervisor' also in worker mode, actual registry: '${feature_registry-}'"
}

@test "image_env_features respects a preset mode" {
  export CONTAINER_MODE="worker"
  unset PYTHON_WORKER_COMMAND
  image_env_features
  [ "${CONTAINER_MODE-}" = "worker" ] || fail_test "expected the preset mode to be respected, actual: '${CONTAINER_MODE-}'"
}

@test "image_env_defaults applies the python and gunicorn defaults on a clean environment" {
  unset PYTHON_APP_MODULE PYTHON_WORKER_PROCESS_COUNT PYTHON_WORKER_STOP_WAIT_SECS \
    GUNICORN_WORKERS GUNICORN_WORKER_CLASS GUNICORN_LOG_LEVEL GUNICORN_TIMEOUT \
    GUNICORN_GRACEFUL_TIMEOUT GUNICORN_MAX_REQUESTS GUNICORN_MAX_REQUESTS_JITTER \
    PYTHON_WORKER_MAX_LIFETIME PYTHON_WORKER_MAX_LIFETIME_JITTER \
    WORKER_MAX_LIFETIME WORKER_MAX_LIFETIME_JITTER WORKER_STOP_WAIT_SECS \
    GUNICORN_SOCKET NGINX_TRY_FILES APP_ENV FLASK_ENV APP_DEBUG
  export ENVIRONMENT="production"
  image_env_defaults
  [ "${PYTHON_APP_MODULE-}" = "server:app" ] || fail_test "expected PYTHON_APP_MODULE: 'server:app', actual: '${PYTHON_APP_MODULE-}'"
  [ "${PYTHON_WORKER_PROCESS_COUNT-}" = "1" ] || fail_test "expected PYTHON_WORKER_PROCESS_COUNT: '1', actual: '${PYTHON_WORKER_PROCESS_COUNT-}'"
  [ "${PYTHON_WORKER_STOP_WAIT_SECS-}" = "10" ] || fail_test "expected PYTHON_WORKER_STOP_WAIT_SECS: '10', actual: '${PYTHON_WORKER_STOP_WAIT_SECS-}'"
  # The gunicorn defaults (docs/python-nginx.md › gunicorn settings).
  [ "${GUNICORN_WORKERS-}" = "4" ] || fail_test "expected GUNICORN_WORKERS: '4', actual: '${GUNICORN_WORKERS-}'"
  [ "${GUNICORN_WORKER_CLASS-}" = "sync" ] || fail_test "expected GUNICORN_WORKER_CLASS: 'sync', actual: '${GUNICORN_WORKER_CLASS-}'"
  [ "${GUNICORN_LOG_LEVEL-}" = "info" ] || fail_test "expected GUNICORN_LOG_LEVEL: 'info', actual: '${GUNICORN_LOG_LEVEL-}'"
  [ "${GUNICORN_TIMEOUT-}" = "30" ] || fail_test "expected GUNICORN_TIMEOUT: '30', actual: '${GUNICORN_TIMEOUT-}'"
  [ "${GUNICORN_GRACEFUL_TIMEOUT-}" = "30" ] || fail_test "expected GUNICORN_GRACEFUL_TIMEOUT: '30', actual: '${GUNICORN_GRACEFUL_TIMEOUT-}'"
  [ "${GUNICORN_MAX_REQUESTS-}" = "0" ] || fail_test "expected GUNICORN_MAX_REQUESTS: '0', actual: '${GUNICORN_MAX_REQUESTS-}'"
  [ "${GUNICORN_MAX_REQUESTS_JITTER-}" = "0" ] || fail_test "expected GUNICORN_MAX_REQUESTS_JITTER: '0', actual: '${GUNICORN_MAX_REQUESTS_JITTER-}'"
  [ "${PYTHON_WORKER_MAX_LIFETIME-}" = "0" ] || fail_test "expected PYTHON_WORKER_MAX_LIFETIME: '0' (opt-in, default off), actual: '${PYTHON_WORKER_MAX_LIFETIME-}'"
  [ "${PYTHON_WORKER_MAX_LIFETIME_JITTER-}" = "0" ] || fail_test "expected PYTHON_WORKER_MAX_LIFETIME_JITTER: '0', actual: '${PYTHON_WORKER_MAX_LIFETIME_JITTER-}'"
  [ "${GUNICORN_SOCKET-}" = "/run/gunicorn.sock" ] || fail_test "expected GUNICORN_SOCKET: '/run/gunicorn.sock', actual: '${GUNICORN_SOCKET-}'"
  [ "${NGINX_TRY_FILES-}" = '/static/$uri @pythonproxy' ] || fail_test "expected NGINX_TRY_FILES: '/static/\$uri @pythonproxy', actual: '${NGINX_TRY_FILES-}'"
  [ "${WORKER_MAX_LIFETIME-}" = "0" ] || fail_test "expected the generic WORKER_MAX_LIFETIME mirror: '0', actual: '${WORKER_MAX_LIFETIME-}'"
  [ "${WORKER_STOP_WAIT_SECS-}" = "10" ] || fail_test "expected the generic WORKER_STOP_WAIT_SECS mirror: '10', actual: '${WORKER_STOP_WAIT_SECS-}'"
}

@test "image_env_defaults derives APP_ENV and FLASK_ENV from ENVIRONMENT" {
  unset APP_ENV FLASK_ENV APP_DEBUG CONTAINER_MODE PYTHON_WORKER_COMMAND
  export ENVIRONMENT="development"
  image_env_defaults
  [ "${APP_ENV-}" = "dev" ] || fail_test "expected APP_ENV: 'dev' in development, actual: '${APP_ENV-}'"
  [ "${FLASK_ENV-}" = "development" ] || fail_test "expected FLASK_ENV: 'development' in development, actual: '${FLASK_ENV-}'"
  export ENVIRONMENT="production"
  image_env_defaults
  [ "${APP_ENV-}" = "prod" ] || fail_test "expected APP_ENV: 'prod' in production, actual: '${APP_ENV-}'"
  [ "${FLASK_ENV-}" = "production" ] || fail_test "expected FLASK_ENV: 'production' in production, actual: '${FLASK_ENV-}'"
}

@test "image_env_defaults derives APP_DEBUG from ENVIRONMENT and APP_ENV" {
  unset APP_ENV FLASK_ENV APP_DEBUG CONTAINER_MODE PYTHON_WORKER_COMMAND
  export ENVIRONMENT="production"
  image_env_defaults
  [ "${APP_DEBUG-}" = "0" ] || fail_test "expected APP_DEBUG: '0' in production, actual: '${APP_DEBUG-}'"
  export ENVIRONMENT="development"
  image_env_defaults
  [ "${APP_DEBUG-}" = "1" ] || fail_test "expected APP_DEBUG: '1' in development, actual: '${APP_DEBUG-}'"
}

@test "image_env_defaults enables APP_DEBUG when APP_ENV says development" {
  # The APP_ENV branch: a user-set APP_ENV=dev enables debug even when
  # ENVIRONMENT is production (source).
  unset APP_ENV APP_DEBUG CONTAINER_MODE PYTHON_WORKER_COMMAND
  export ENVIRONMENT="production"
  export APP_ENV="dev"
  image_env_defaults
  [ "${APP_DEBUG-}" = "1" ] || fail_test "expected APP_DEBUG: '1' for a user-set APP_ENV=dev, actual: '${APP_DEBUG-}'"
}

@test "image_env_defaults never overwrites a user-set gunicorn worker count" {
  unset GUNICORN_WORKERS CONTAINER_MODE PYTHON_WORKER_COMMAND
  export GUNICORN_WORKERS="2"
  image_env_defaults
  [ "${GUNICORN_WORKERS-}" = "2" ] || fail_test "expected the user-set worker count to survive, actual: '${GUNICORN_WORKERS-}'"
}

@test "image_env_defaults mirrors a user-set lifetime on the generic names" {
  unset PYTHON_WORKER_MAX_LIFETIME WORKER_MAX_LIFETIME CONTAINER_MODE PYTHON_WORKER_COMMAND
  export PYTHON_WORKER_MAX_LIFETIME="45"
  image_env_defaults
  [ "${WORKER_MAX_LIFETIME-}" = "45" ] || fail_test "expected the generic WORKER_MAX_LIFETIME mirror: '45', actual: '${WORKER_MAX_LIFETIME-}'"
}

@test "image_env_defaults is idempotent across passes" {
  unset GUNICORN_WORKERS PYTHON_APP_MODULE APP_ENV APP_DEBUG
  export ENVIRONMENT="production"
  image_env_defaults
  first_pass="${GUNICORN_WORKERS-}|${PYTHON_APP_MODULE-}|${APP_ENV-}|${APP_DEBUG-}"
  image_env_defaults
  [ "${first_pass}" = "${GUNICORN_WORKERS-}|${PYTHON_APP_MODULE-}|${APP_ENV-}|${APP_DEBUG-}" ] \
    || fail_test "expected identical values across passes, actual: '${first_pass}' vs '${GUNICORN_WORKERS-}|${PYTHON_APP_MODULE-}|${APP_ENV-}|${APP_DEBUG-}'"
}

@test "image_env_validate rejects a PYTHON worker lifetime outside the 9-digit shape" {
  unset CONTAINER_MODE PYTHON_WORKER_COMMAND PYTHON_WORKER_MAX_LIFETIME PYTHON_WORKER_MAX_LIFETIME_JITTER
  export PYTHON_WORKER_MAX_LIFETIME="007"
  export PYTHON_WORKER_MAX_LIFETIME_JITTER=0
  run image_env_validate
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"PYTHON_WORKER_MAX_LIFETIME must be a plain integer"*) ;;
    *) fail_test "expected the lifetime error naming PYTHON_WORKER_MAX_LIFETIME, actual output: '${output}'" ;;
  esac
}

@test "image_env_validate passes valid lifetime knobs" {
  unset CONTAINER_MODE PYTHON_WORKER_COMMAND PYTHON_WORKER_MAX_LIFETIME PYTHON_WORKER_MAX_LIFETIME_JITTER
  export PYTHON_WORKER_MAX_LIFETIME=0 PYTHON_WORKER_MAX_LIFETIME_JITTER=999999999
  run image_env_validate
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
}

@test "image_env_validate notes an inert lifetime budget outside worker mode" {
  unset CONTAINER_MODE PYTHON_WORKER_COMMAND PYTHON_WORKER_MAX_LIFETIME PYTHON_WORKER_MAX_LIFETIME_JITTER
  export PYTHON_WORKER_MAX_LIFETIME=30 PYTHON_WORKER_MAX_LIFETIME_JITTER=0
  run image_env_validate
  [ "${status}" = "0" ] || fail_test "expected status: 0 (INFO, not an abort), actual: ${status} — output: ${output}"
  case "${output}" in
    *"only applies in worker mode"*) ;;
    *) fail_test "expected the inert-budget INFO, actual output: '${output}'" ;;
  esac
}

# shellcheck shell=bash disable=SC1091,SC2030,SC2031,SC2016
# (why: the subjects are sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031); the try_files default is a single-quoted literal on purpose (SC2016).)
# tests/unit/image-env-node-nginx.bats
# Subject: src/node-nginx/24/container/entrypoint/image-env.sh
# Builds: node-nginx
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The image environment of node-nginx (docs/contributing.md › "Image-specific
# defaults"): image_env_features selects CONTAINER_MODE before the custom env
# files load (NODE_WORKER_COMMAND switches to worker mode), image_env_defaults
# runs after every derive pass (idempotent, every default through
# default_var, including the server.js web-command probe), image_env_validate
# checks the final values. Every tracked default routes through
# util.d/default-var.sh — the shared helper the entrypoint loads before
# image-env.sh, so setup() sources it alongside the subject.

setup() {
  # The "# Builds:" line selects the file in the runner; this guard repeats
  # the rule for direct bats runs, where NL_TEST_UNIT_BUILD carries the
  # running build (empty outside the runner).
  case "${NL_TEST_UNIT_BUILD:-}" in
    node-nginx) ;;
    *) skip "build not selected for this unit file: ${NL_TEST_UNIT_BUILD:-}" ;;
  esac
  if [ ! -e /container/entrypoint/image-env.sh ]; then
    skip "subject not in image: /container/entrypoint/image-env.sh"
  fi
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-image-env-node-XXXXXX)"
  export NL_TEST_TMP_DIR
  # The shared helper every documented default of the subject routes through.
  source /container/entrypoint/util.d/default-var.sh
  # The shared validator image_env_validate() delegates to (one home for the
  # shape of the NODE worker lifetime knobs).
  source /container/entrypoint/util.d/validate-worker-lifetime.sh
  # feature_registry starts empty in the entrypoint (declare -g).
  feature_registry=""
  # Source the subject file. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/image-env.sh
}

teardown() {
  # The web-command probe reads the shipped /var/www/html/server.js; the
  # test that hides it restores it here (see that test).
  if [ -f "${NL_TEST_TMP_DIR:-}/server.js.hidden" ]; then
    mv "${NL_TEST_TMP_DIR}/server.js.hidden" /var/www/html/server.js
  fi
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
  unset CONTAINER_MODE NODE_WORKER_COMMAND
  image_env_features
  [ "${CONTAINER_MODE-}" = "web" ] || fail_test "expected CONTAINER_MODE: 'web', actual: '${CONTAINER_MODE-}'"
  in_registry nginx || fail_test "expected the 'nginx' feature in web mode, actual registry: '${feature_registry-}'"
  in_registry supervisor || fail_test "expected the 'supervisor' feature, actual registry: '${feature_registry-}'"
}

@test "image_env_features selects worker mode for NODE_WORKER_COMMAND and registers no nginx" {
  unset CONTAINER_MODE
  export NODE_WORKER_COMMAND="npm run queue:work"
  image_env_features
  [ "${CONTAINER_MODE-}" = "worker" ] || fail_test "expected CONTAINER_MODE: 'worker', actual: '${CONTAINER_MODE-}'"
  in_registry supervisor || fail_test "expected the 'supervisor' feature in worker mode, actual registry: '${feature_registry-}'"
  if in_registry nginx; then
    fail_test "expected no 'nginx' feature in worker mode (the web server is disabled), actual registry: '${feature_registry-}'"
  fi
}

@test "image_env_features respects a preset mode and changes nothing else" {
  # Mode and features can NOT be changed from custom env files — the env
  # files are marker-filtered with the mode, so it has to be known first
  # (source header).
  export CONTAINER_MODE="worker"
  unset NODE_WORKER_COMMAND
  image_env_features
  [ "${CONTAINER_MODE-}" = "worker" ] || fail_test "expected the preset mode to be respected, actual: '${CONTAINER_MODE-}'"
  [ "${feature_registry-}" = "" ] || fail_test "expected no features appended for a preset mode, actual registry: '${feature_registry-}'"
}

@test "image_env_defaults applies the node-nginx defaults on a clean environment" {
  unset NGINX_TRY_FILES NODE_SERVICE_PORT NODE_WORKER_PROCESS_COUNT NODE_WORKER_STOP_WAIT_SECS \
    NODE_WORKER_MAX_LIFETIME NODE_WORKER_MAX_LIFETIME_JITTER WORKER_MAX_LIFETIME \
    WORKER_MAX_LIFETIME_JITTER WORKER_STOP_WAIT_SECS NODE_ENV NODE_WEB_COMMAND
  export ENVIRONMENT="production"
  image_env_defaults
  [ "${NGINX_TRY_FILES-}" = '$uri @nodeproxy' ] || fail_test "expected NGINX_TRY_FILES: '\$uri @nodeproxy', actual: '${NGINX_TRY_FILES-}'"
  [ "${NODE_SERVICE_PORT-}" = "3000" ] || fail_test "expected NODE_SERVICE_PORT: '3000', actual: '${NODE_SERVICE_PORT-}'"
  [ "${NODE_WORKER_PROCESS_COUNT-}" = "1" ] || fail_test "expected NODE_WORKER_PROCESS_COUNT: '1', actual: '${NODE_WORKER_PROCESS_COUNT-}'"
  [ "${NODE_WORKER_STOP_WAIT_SECS-}" = "10" ] || fail_test "expected NODE_WORKER_STOP_WAIT_SECS: '10', actual: '${NODE_WORKER_STOP_WAIT_SECS-}'"
  [ "${NODE_WORKER_MAX_LIFETIME-}" = "0" ] || fail_test "expected NODE_WORKER_MAX_LIFETIME: '0' (opt-in, default off), actual: '${NODE_WORKER_MAX_LIFETIME-}'"
  [ "${NODE_WORKER_MAX_LIFETIME_JITTER-}" = "0" ] || fail_test "expected NODE_WORKER_MAX_LIFETIME_JITTER: '0', actual: '${NODE_WORKER_MAX_LIFETIME_JITTER-}'"
  [ "${NODE_ENV-}" = "production" ] || fail_test "expected NODE_ENV: 'production' (from ENVIRONMENT), actual: '${NODE_ENV-}'"
}

@test "image_env_defaults mirrors the lifetime knobs on the generic names" {
  # The generic view is read-only: the worker-mode supervisor template and
  # bin/limit-worker-lifetime consume it, so every image renders the same
  # command line (source).
  unset NODE_WORKER_MAX_LIFETIME NODE_WORKER_MAX_LIFETIME_JITTER NODE_WORKER_STOP_WAIT_SECS \
    WORKER_MAX_LIFETIME WORKER_MAX_LIFETIME_JITTER WORKER_STOP_WAIT_SECS CONTAINER_MODE
  export NODE_WORKER_MAX_LIFETIME="45"
  export NODE_WORKER_MAX_LIFETIME_JITTER="7"
  export NODE_WORKER_STOP_WAIT_SECS="20"
  image_env_defaults
  [ "${WORKER_MAX_LIFETIME-}" = "45" ] || fail_test "expected WORKER_MAX_LIFETIME: '45' (mirrored), actual: '${WORKER_MAX_LIFETIME-}'"
  [ "${WORKER_MAX_LIFETIME_JITTER-}" = "7" ] || fail_test "expected WORKER_MAX_LIFETIME_JITTER: '7' (mirrored), actual: '${WORKER_MAX_LIFETIME_JITTER-}'"
  [ "${WORKER_STOP_WAIT_SECS-}" = "20" ] || fail_test "expected WORKER_STOP_WAIT_SECS: '20' (mirrored), actual: '${WORKER_STOP_WAIT_SECS-}'"
}

@test "NODE_ENV follows ENVIRONMENT literally" {
  # NODE_ENV takes ENVIRONMENT as-is (no find_environment normalization).
  unset NODE_ENV NODE_WEB_COMMAND CONTAINER_MODE NODE_WORKER_COMMAND
  export ENVIRONMENT="dev"
  image_env_defaults
  [ "${NODE_ENV-}" = "dev" ] || fail_test "expected NODE_ENV: 'dev' (literal), actual: '${NODE_ENV-}'"
}

@test "the server.js probe defaults NODE_WEB_COMMAND when the default app entrypoint exists" {
  # The shipped /var/www/html/server.js is the default app entrypoint; the
  # probe fires in web mode only, when NODE_WEB_COMMAND is still empty.
  unset CONTAINER_MODE NODE_WORKER_COMMAND NODE_WEB_COMMAND
  [ -e /var/www/html/server.js ] || fail_test "expected the shipped /var/www/html/server.js in this image (fixture precondition)"
  image_env_features
  image_env_defaults
  [ "${NODE_WEB_COMMAND-}" = "node /var/www/html/server.js" ] \
    || fail_test "expected NODE_WEB_COMMAND: 'node /var/www/html/server.js', actual: '${NODE_WEB_COMMAND-}'"
}

@test "the server.js probe does not fire without the default app entrypoint" {
  unset CONTAINER_MODE NODE_WORKER_COMMAND NODE_WEB_COMMAND
  mv /var/www/html/server.js "${NL_TEST_TMP_DIR}/server.js.hidden"
  image_env_features
  image_env_defaults
  [ "${NODE_WEB_COMMAND-}" = "" ] || fail_test "expected no NODE_WEB_COMMAND without server.js, actual: '${NODE_WEB_COMMAND-}'"
}

@test "the server.js probe does not fire in worker mode" {
  unset CONTAINER_MODE NODE_WEB_COMMAND
  export NODE_WORKER_COMMAND="npm run queue:work"
  [ -e /var/www/html/server.js ] || fail_test "expected the shipped /var/www/html/server.js in this image (fixture precondition)"
  image_env_features
  image_env_defaults
  [ "${NODE_WEB_COMMAND-}" = "" ] || fail_test "expected no NODE_WEB_COMMAND in worker mode, actual: '${NODE_WEB_COMMAND-}'"
}

@test "a NODE_WEB_COMMAND from a later pass wins over the probe default" {
  # The probe default is tracked through default_var: the value a custom env
  # file sets wins on the next pass (source header).
  unset CONTAINER_MODE NODE_WORKER_COMMAND NODE_WEB_COMMAND
  image_env_features
  image_env_defaults
  export NODE_WEB_COMMAND="node app.js"
  image_env_defaults
  [ "${NODE_WEB_COMMAND-}" = "node app.js" ] \
    || fail_test "expected the later-pass NODE_WEB_COMMAND to win, actual: '${NODE_WEB_COMMAND-}'"
}

@test "image_env_defaults is idempotent across passes" {
  unset NGINX_TRY_FILES NODE_SERVICE_PORT NODE_WEB_COMMAND
  export ENVIRONMENT="production"
  image_env_features
  image_env_defaults
  first_pass="${NGINX_TRY_FILES-}|${NODE_SERVICE_PORT-}|${NODE_WEB_COMMAND-}"
  image_env_defaults
  [ "${first_pass}" = "${NGINX_TRY_FILES-}|${NODE_SERVICE_PORT-}|${NODE_WEB_COMMAND-}" ] \
    || fail_test "expected identical values across passes, actual: '${first_pass}' vs '${NGINX_TRY_FILES-}|${NODE_SERVICE_PORT-}|${NODE_WEB_COMMAND-}'"
}

@test "image_env_validate passes web mode with a web command and logs it" {
  unset CONTAINER_MODE NODE_WORKER_COMMAND NODE_WORKER_MAX_LIFETIME NODE_WORKER_MAX_LIFETIME_JITTER
  export NODE_WORKER_MAX_LIFETIME=0 NODE_WORKER_MAX_LIFETIME_JITTER=0
  export NODE_WEB_COMMAND="node server.js"
  # The mode branch checks need the mode the pipeline has decided before
  # validation runs (image_env_features precedes image_env_validate).
  image_env_features
  run image_env_validate
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  case "${output}" in
    *"CONTAINER_MODE is 'web' and NODE_WEB_COMMAND is set"*) ;;
    *) fail_test "expected the web-command INFO, actual output: '${output}'" ;;
  esac
}

@test "image_env_validate aborts web mode without a web command" {
  unset CONTAINER_MODE NODE_WORKER_COMMAND NODE_WEB_COMMAND NODE_WORKER_MAX_LIFETIME NODE_WORKER_MAX_LIFETIME_JITTER
  export NODE_WORKER_MAX_LIFETIME=0 NODE_WORKER_MAX_LIFETIME_JITTER=0
  image_env_features
  run image_env_validate
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"NODE_WEB_COMMAND is not set, but CONTAINER_MODE is 'web'"*) ;;
    *) fail_test "expected the missing-web-command error, actual output: '${output}'" ;;
  esac
}

@test "image_env_validate aborts worker mode without a worker command" {
  export CONTAINER_MODE="worker"
  unset NODE_WORKER_COMMAND NODE_WORKER_MAX_LIFETIME NODE_WORKER_MAX_LIFETIME_JITTER
  export NODE_WORKER_MAX_LIFETIME=0 NODE_WORKER_MAX_LIFETIME_JITTER=0
  run image_env_validate
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"NODE_WORKER_COMMAND is not set, but CONTAINER_MODE is 'worker'"*) ;;
    *) fail_test "expected the missing-worker-command error, actual output: '${output}'" ;;
  esac
}

@test "image_env_validate passes worker mode with a worker command" {
  export CONTAINER_MODE="worker"
  export NODE_WORKER_COMMAND="npm run queue:work"
  export NODE_WORKER_MAX_LIFETIME=0 NODE_WORKER_MAX_LIFETIME_JITTER=0
  run image_env_validate
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
}

@test "image_env_validate rejects a worker lifetime outside the 9-digit plain-integer shape" {
  # The shared helper validates the knobs on the final values; the error
  # names this runtime's variable.
  unset CONTAINER_MODE NODE_WORKER_COMMAND NODE_WORKER_MAX_LIFETIME NODE_WORKER_MAX_LIFETIME_JITTER
  export NODE_WORKER_MAX_LIFETIME="1e3"
  export NODE_WORKER_MAX_LIFETIME_JITTER=0
  run image_env_validate
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"NODE_WORKER_MAX_LIFETIME must be a plain integer"*) ;;
    *) fail_test "expected the lifetime error naming NODE_WORKER_MAX_LIFETIME, actual output: '${output}'" ;;
  esac
}

@test "image_env_validate notes an inert lifetime budget outside worker mode" {
  unset CONTAINER_MODE NODE_WORKER_COMMAND NODE_WEB_COMMAND NODE_WORKER_MAX_LIFETIME NODE_WORKER_MAX_LIFETIME_JITTER
  export NODE_WORKER_MAX_LIFETIME="30"
  export NODE_WORKER_MAX_LIFETIME_JITTER=0
  run image_env_validate
  [ "${status}" = "0" ] || fail_test "expected status: 0 (INFO, not an abort), actual: ${status} — output: ${output}"
  case "${output}" in
    *"only applies in worker mode"*) ;;
    *) fail_test "expected the inert-budget INFO, actual output: '${output}'" ;;
  esac
}

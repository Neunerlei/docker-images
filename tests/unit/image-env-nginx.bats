# shellcheck shell=bash disable=SC1091,SC2030,SC2031,SC2016
# (why: the subjects are sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031); the try_files defaults are single-quoted literals on purpose (SC2016).)
# tests/unit/image-env-nginx.bats
# Subject: src/nginx/1.29/container/entrypoint/image-env.sh
# Builds: nginx
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The image environment of nginx (docs/contributing.md › "Image-specific
# defaults"): image_env_features selects CONTAINER_MODE before the custom env
# files load, image_env_defaults runs after every derive pass (idempotent,
# every default through default_var), image_env_validate checks the final
# values. The subject routes its defaults and validations through the image's
# util.d/proxy-command.sh, and every tracked default routes through
# util.d/default-var.sh — the shared helpers the entrypoint loads before
# image-env.sh, so setup() sources them alongside the subject. (A local
# backend PROXY_<KEY>_COMMAND switches nginx into proxy mode exactly like a
# PROXY_<KEY>_CONTAINER does — no worker mode here.)

setup() {
  # The "# Builds:" line selects the file in the runner; this guard repeats
  # the rule for direct bats runs, where NL_TEST_UNIT_BUILD carries the
  # running build (empty outside the runner).
  case "${NL_TEST_UNIT_BUILD:-}" in
    nginx) ;;
    *) skip "build not selected for this unit file: ${NL_TEST_UNIT_BUILD:-}" ;;
  esac
  if [ ! -e /container/entrypoint/image-env.sh ]; then
    skip "subject not in image: /container/entrypoint/image-env.sh"
  fi
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-image-env-nginx-XXXXXX)"
  export NL_TEST_TMP_DIR
  # The shared helper every documented default of the subject routes through.
  source /container/entrypoint/util.d/default-var.sh
  # The image helper the subject's defaults and validations delegate to.
  source /container/entrypoint/util.d/proxy-command.sh
  # The constant the subject composes its proxy snippets path from
  # (common-env.sh exports it at source time in the real pipeline).
  export NGINX_SNIPPETS_DIR="/etc/nginx/snippets"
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

@test "image_env_features selects static mode and registers the features without proxy variables" {
  unset CONTAINER_MODE
  image_env_features
  [ "${CONTAINER_MODE-}" = "static" ] || fail_test "expected CONTAINER_MODE: 'static', actual: '${CONTAINER_MODE-}'"
  in_registry supervisor || fail_test "expected the 'supervisor' feature, actual registry: '${feature_registry-}'"
  in_registry nginx || fail_test "expected the 'nginx' feature, actual registry: '${feature_registry-}'"
}

@test "image_env_features selects proxy mode for a PROXY_*_CONTAINER variable" {
  unset CONTAINER_MODE
  export PROXY_API_CONTAINER="backend-container"
  image_env_features
  [ "${CONTAINER_MODE-}" = "proxy" ] || fail_test "expected CONTAINER_MODE: 'proxy', actual: '${CONTAINER_MODE-}'"
}

@test "image_env_features selects proxy mode for a local PROXY_*_COMMAND backend" {
  unset CONTAINER_MODE
  export PROXY_API_COMMAND="python -m http.server"
  image_env_features
  [ "${CONTAINER_MODE-}" = "proxy" ] || fail_test "expected CONTAINER_MODE: 'proxy' (a command behaves like a CONTAINER), actual: '${CONTAINER_MODE-}'"
}

@test "image_env_features selects proxy mode even for an empty command" {
  unset CONTAINER_MODE
  export PROXY_API_COMMAND=""
  image_env_features
  [ "${CONTAINER_MODE-}" = "proxy" ] || fail_test "expected CONTAINER_MODE: 'proxy' (an empty command selects proxy mode like an empty CONTAINER always did), actual: '${CONTAINER_MODE-}'"
}

@test "image_env_features replaces the build mode and respects every other mode" {
  # The "BUILD" container mode is ignored on purpose (nginx has no build-time
  # configuration); a mode set by a legacy override is respected.
  export CONTAINER_MODE="build"
  image_env_features
  [ "${CONTAINER_MODE-}" = "static" ] || fail_test "expected the build mode to be replaced by 'static', actual: '${CONTAINER_MODE-}'"
  export CONTAINER_MODE="web"
  unset PROXY_API_CONTAINER PROXY_API_COMMAND
  image_env_features
  [ "${CONTAINER_MODE-}" = "web" ] || fail_test "expected the preset mode 'web' to be respected, actual: '${CONTAINER_MODE-}'"
}

@test "image_env_features still registers the features when a mode was preset" {
  export CONTAINER_MODE="web"
  image_env_features
  in_registry supervisor || fail_test "expected the 'supervisor' feature, actual registry: '${feature_registry-}'"
  in_registry nginx || fail_test "expected the 'nginx' feature, actual registry: '${feature_registry-}'"
}

@test "image_env_defaults applies the nginx defaults on a clean environment" {
  unset NGINX_TRY_FILES NGINX_CUSTOM_SNIPPETS_PROXY_DIR
  image_env_defaults
  [ "${NGINX_TRY_FILES-}" = '$uri $uri/ /index.html /index.htm =404' ] \
    || fail_test "expected NGINX_TRY_FILES: '\$uri \$uri/ /index.html /index.htm =404', actual: '${NGINX_TRY_FILES-}'"
  [ "${NGINX_CUSTOM_SNIPPETS_PROXY_DIR-}" = "/etc/nginx/snippets/proxy.d" ] \
    || fail_test "expected NGINX_CUSTOM_SNIPPETS_PROXY_DIR: '/etc/nginx/snippets/proxy.d', actual: '${NGINX_CUSTOM_SNIPPETS_PROXY_DIR-}'"
}

@test "image_env_defaults never overwrites a user-set value" {
  export NGINX_TRY_FILES='$uri /fallback.html'
  image_env_defaults
  [ "${NGINX_TRY_FILES-}" = '$uri /fallback.html' ] \
    || fail_test "expected the user-set try_files to survive, actual: '${NGINX_TRY_FILES-}'"
}

@test "image_env_defaults is idempotent across passes" {
  unset NGINX_TRY_FILES NGINX_CUSTOM_SNIPPETS_PROXY_DIR
  image_env_defaults
  first_pass="${NGINX_TRY_FILES-}|${NGINX_CUSTOM_SNIPPETS_PROXY_DIR-}"
  image_env_defaults
  [ "${first_pass}" = "${NGINX_TRY_FILES-}|${NGINX_CUSTOM_SNIPPETS_PROXY_DIR-}" ] \
    || fail_test "expected identical values across passes, actual: '${first_pass}' vs '${NGINX_TRY_FILES-}|${NGINX_CUSTOM_SNIPPETS_PROXY_DIR-}'"
}

@test "a local command backend gains the loopback and stop-wait defaults in proxy mode" {
  unset CONTAINER_MODE PROXY_API_COMMAND PROXY_API_CONTAINER PROXY_API_STOP_WAIT_SECS
  export PROXY_API_COMMAND="python -m http.server"
  image_env_features
  image_env_defaults
  [ "${PROXY_API_CONTAINER-}" = "127.0.0.1" ] \
    || fail_test "expected PROXY_API_CONTAINER: '127.0.0.1' (the backend runs inside this container), actual: '${PROXY_API_CONTAINER-}'"
  [ "${PROXY_API_STOP_WAIT_SECS-}" = "10" ] \
    || fail_test "expected PROXY_API_STOP_WAIT_SECS: '10' (supervisor's own default), actual: '${PROXY_API_STOP_WAIT_SECS-}'"
}

@test "a user-set backend container survives every pass" {
  unset CONTAINER_MODE PROXY_API_COMMAND PROXY_API_CONTAINER PROXY_API_STOP_WAIT_SECS
  export PROXY_API_COMMAND="python -m http.server"
  export PROXY_API_CONTAINER="10.0.0.5"
  image_env_features
  image_env_defaults
  image_env_defaults
  [ "${PROXY_API_CONTAINER-}" = "10.0.0.5" ] \
    || fail_test "expected the user-set backend container to survive two passes, actual: '${PROXY_API_CONTAINER-}'"
}

@test "a command in static mode gains no backend defaults" {
  # The mode is decided from the container environment before the custom env
  # files load — a ghost command that only an env file provided must not gain
  # defaults in static mode (proxy-command.sh header). The scenario is the
  # decided mode plus the late command: the mode is exported directly, not
  # selected by image_env_features (a command would select proxy mode there).
  unset PROXY_API_COMMAND PROXY_API_CONTAINER PROXY_API_STOP_WAIT_SECS
  export CONTAINER_MODE="static"
  export PROXY_API_COMMAND="python -m http.server"
  image_env_defaults
  [ "${PROXY_API_CONTAINER-}" = "" ] \
    || fail_test "expected no PROXY_API_CONTAINER default in static mode, actual: '${PROXY_API_CONTAINER-}'"
  [ "${PROXY_API_STOP_WAIT_SECS-}" = "" ] \
    || fail_test "expected no PROXY_API_STOP_WAIT_SECS default in static mode, actual: '${PROXY_API_STOP_WAIT_SECS-}'"
}

@test "proxy_command_keys enumerates command keys uppercase, sorted and unique" {
  unset CONTAINER_MODE
  export PROXY_API_COMMAND="a" PROXY_B2_COMMAND="b" PROXY_B10_COMMAND="c"
  keys="$(proxy_command_keys | tr '\n' ' ')"
  [ "${keys}" = "API B10 B2 " ] || fail_test "expected 'API B10 B2 ' (version-sorted, keys preserved), actual: '${keys}'"
}

@test "proxy_command_keys skips an empty command and an empty key" {
  unset CONTAINER_MODE
  export PROXY_API_COMMAND="" PROXY__COMMAND="x" PROXY_LIVE_COMMAND="y"
  keys="$(proxy_command_keys | tr '\n' ' ')"
  [ "${keys}" = "LIVE " ] || fail_test "expected only 'LIVE' (empty command and empty key contribute nothing), actual: '${keys}'"
}

@test "image_env_validate requires PROXY_<KEY>_PORT for a command backend" {
  unset CONTAINER_MODE PROXY_API_COMMAND PROXY_API_PORT PROXY_API_STOP_WAIT_SECS
  export PROXY_API_COMMAND="python -m http.server"
  image_env_features
  run image_env_validate
  [ "${status}" = "1" ] || fail_test "expected status: 1 (boot aborted), actual: ${status}"
  case "${output}" in
    *"PROXY_API_PORT is not set"*) ;;
    *) fail_test "expected the missing-port error, actual output: '${output}'" ;;
  esac
}

@test "image_env_validate rejects a stop-wait value outside the plain-integer shape" {
  unset CONTAINER_MODE PROXY_API_COMMAND PROXY_API_PORT PROXY_API_STOP_WAIT_SECS
  export PROXY_API_COMMAND="python -m http.server"
  export PROXY_API_PORT="9000"
  export PROXY_API_STOP_WAIT_SECS="1e3"
  image_env_features
  run image_env_validate
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"must be a plain integer without leading zeros"*) ;;
    *) fail_test "expected the integer-shape error, actual output: '${output}'" ;;
  esac
}

@test "image_env_validate rejects a command with a line break" {
  # A line feed would inject additional lines into the supervisor program
  # file (proxy-command.sh).
  unset CONTAINER_MODE PROXY_API_COMMAND PROXY_API_PORT PROXY_API_STOP_WAIT_SECS
  injected_command="$(printf 'ok\ncommand=/bin/evil')"
  export PROXY_API_COMMAND="${injected_command}"
  export PROXY_API_PORT="9000"
  export PROXY_API_STOP_WAIT_SECS="10"
  image_env_features
  run image_env_validate
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"must not contain line breaks"*) ;;
    *) fail_test "expected the line-break error, actual output: '${output}'" ;;
  esac
}

@test "image_env_validate rejects keys that differ only in case" {
  # Both keys would render to the same supervisor program file and overwrite
  # each other (proxy-command.sh).
  unset CONTAINER_MODE PROXY_APP_COMMAND PROXY_App_COMMAND PROXY_APP_PORT PROXY_App_PORT PROXY_APP_STOP_WAIT_SECS PROXY_App_STOP_WAIT_SECS
  export PROXY_APP_COMMAND="a" PROXY_App_COMMAND="b"
  export PROXY_APP_PORT="1" PROXY_App_PORT="2"
  image_env_features
  run image_env_validate
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"differ only in case"*) ;;
    *) fail_test "expected the case-collision error, actual output: '${output}'" ;;
  esac
}

@test "image_env_validate passes a valid proxy configuration" {
  unset CONTAINER_MODE PROXY_API_COMMAND PROXY_API_PORT PROXY_API_STOP_WAIT_SECS
  export PROXY_API_COMMAND="python -m http.server"
  export PROXY_API_PORT="9000"
  export PROXY_API_STOP_WAIT_SECS="10"
  image_env_features
  run image_env_validate
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
}

@test "image_env_validate is a no-op for a ghost command in static mode" {
  # Same scenario as the defaults test above: the mode was decided before the
  # env file loaded the command, and static mode ignores it entirely.
  unset PROXY_API_COMMAND PROXY_API_PORT
  export CONTAINER_MODE="static"
  export PROXY_API_COMMAND="python -m http.server"
  run image_env_validate
  [ "${status}" = "0" ] || fail_test "expected status: 0 (static mode ignores the ghost command), actual: ${status} — output: ${output}"
}

# shellcheck shell=bash disable=SC1091,SC2030,SC2031
# (why: the subject is sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031).)
# tests/unit/common-env.bats
# Subject: src/_common/v1/container/entrypoint/common-env.sh — derive_common_env()
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# derive_common_env is the framework layer of the environment pipeline
# (docs/contributing.md › "The environment pipeline (step.d/015-environment.sh)").
# The orchestrator calls it once per pass — before the custom env files load,
# after the static *.env pass and after the dynamic *.env.sh pass — so a
# value provided in /container/custom/env/ reaches the derivations instead
# of being computed from the defaults forever, while ${VAR} references inside
# the env files still see the pass-1 values (docs/common.md › "Environment
# Files"). Inputs are defaulted before anything derived from them.

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/common-env.sh ]; then
    skip "subject not in image: /container/entrypoint/common-env.sh"
  fi
  # common-env.sh refuses to load without the entrypoint location (its own
  # guard, line 1); the orchestrator sets it before sourcing — the test
  # provides the path the entrypoint itself uses in the image.
  entrypoint_dir="/container/entrypoint"
  export entrypoint_dir
  # State that a function writes goes into a temporary directory that
  # setup() creates and teardown() removes. derive_common_env writes no
  # files; the directory only backs tests that need scratch space.
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-common-env-XXXXXX)"
  export NL_TEST_TMP_DIR
  # Sourcing the subject loads its own dependency closure (find-environment,
  # join-paths, default-var) — that is the pipeline's own order, not a
  # second sourced subject.
  source /container/entrypoint/common-env.sh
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

# Unsets every variable derive_common_env reads, so a test starts from the
# clean container environment the runner gives a boot without consumer input.
clean_derive_inputs() {
  unset ENVIRONMENT DOCKER_PROJECT_HOST DOCKER_PROJECT_PROTOCOL DOCKER_PROJECT_PATH \
    DOCKER_SERVICE_PROTOCOL DOCKER_SERVICE_PATH NGINX_SERVE_ROOT NGINX_DOC_ROOT \
    MAX_UPLOAD_SIZE MAX_UPLOAD_SIZE_BYTES NGINX_CLIENT_MAX_BODY_SIZE NGINX_CERT_PATH \
    NGINX_KEY_PATH NGINX_PROXY_CONNECT_TIMEOUT NGINX_PROXY_READ_TIMEOUT \
    NGINX_PROXY_SEND_TIMEOUT NGINX_KEEPALIVE_TIMEOUT NGINX_RESOLVER \
    NGINX_RESOLVER_VALID_TIMEOUT NGINX_RESOLVER_TIMEOUT DOCKER_SERVICE_ABS_PATH
}

@test "derive_common_env applies the documented defaults on a clean environment" {
  clean_derive_inputs
  derive_common_env
  [ "${DOCKER_PROJECT_HOST-}" = "localhost" ] || fail_test "expected DOCKER_PROJECT_HOST: 'localhost', actual: '${DOCKER_PROJECT_HOST-}'"
  [ "${DOCKER_PROJECT_PROTOCOL-}" = "http" ] || fail_test "expected DOCKER_PROJECT_PROTOCOL: 'http', actual: '${DOCKER_PROJECT_PROTOCOL-}'"
  [ "${DOCKER_PROJECT_PATH-}" = "/" ] || fail_test "expected DOCKER_PROJECT_PATH: '/', actual: '${DOCKER_PROJECT_PATH-}'"
  [ "${DOCKER_SERVICE_PROTOCOL-}" = "http" ] || fail_test "expected DOCKER_SERVICE_PROTOCOL: 'http', actual: '${DOCKER_SERVICE_PROTOCOL-}'"
  [ "${DOCKER_SERVICE_PATH-}" = "/" ] || fail_test "expected DOCKER_SERVICE_PATH: '/', actual: '${DOCKER_SERVICE_PATH-}'"
  [ "${DOCKER_SERVICE_ABS_PATH-}" = "/" ] || fail_test "expected DOCKER_SERVICE_ABS_PATH: '/', actual: '${DOCKER_SERVICE_ABS_PATH-}'"
  [ "${NGINX_SERVE_ROOT-}" = "/var/www/html" ] || fail_test "expected NGINX_SERVE_ROOT: '/var/www/html', actual: '${NGINX_SERVE_ROOT-}'"
  [ "${NGINX_DOC_ROOT-}" = "/var/www/html/public" ] || fail_test "expected NGINX_DOC_ROOT: '/var/www/html/public', actual: '${NGINX_DOC_ROOT-}'"
  [ "${MAX_UPLOAD_SIZE-}" = "100M" ] || fail_test "expected MAX_UPLOAD_SIZE: '100M', actual: '${MAX_UPLOAD_SIZE-}'"
  [ "${MAX_UPLOAD_SIZE_BYTES-}" = "104857600" ] || fail_test "expected MAX_UPLOAD_SIZE_BYTES: '104857600', actual: '${MAX_UPLOAD_SIZE_BYTES-}'"
  [ "${NGINX_CLIENT_MAX_BODY_SIZE-}" = "100M" ] || fail_test "expected NGINX_CLIENT_MAX_BODY_SIZE: '100M', actual: '${NGINX_CLIENT_MAX_BODY_SIZE-}'"
  [ "${NGINX_CERT_PATH-}" = "/etc/ssl/certs/custom/cert.pem" ] || fail_test "expected NGINX_CERT_PATH: '/etc/ssl/certs/custom/cert.pem', actual: '${NGINX_CERT_PATH-}'"
  [ "${NGINX_KEY_PATH-}" = "/etc/ssl/certs/custom/key.pem" ] || fail_test "expected NGINX_KEY_PATH: '/etc/ssl/certs/custom/key.pem', actual: '${NGINX_KEY_PATH-}'"
  [ "${NGINX_PROXY_CONNECT_TIMEOUT-}" = "5s" ] || fail_test "expected NGINX_PROXY_CONNECT_TIMEOUT: '5s', actual: '${NGINX_PROXY_CONNECT_TIMEOUT-}'"
  [ "${NGINX_PROXY_READ_TIMEOUT-}" = "60s" ] || fail_test "expected NGINX_PROXY_READ_TIMEOUT: '60s', actual: '${NGINX_PROXY_READ_TIMEOUT-}'"
  [ "${NGINX_PROXY_SEND_TIMEOUT-}" = "60s" ] || fail_test "expected NGINX_PROXY_SEND_TIMEOUT: '60s', actual: '${NGINX_PROXY_SEND_TIMEOUT-}'"
  [ "${NGINX_KEEPALIVE_TIMEOUT-}" = "125s" ] || fail_test "expected NGINX_KEEPALIVE_TIMEOUT: '125s' (5+60+60), actual: '${NGINX_KEEPALIVE_TIMEOUT-}'"
  [ "${NGINX_RESOLVER_VALID_TIMEOUT-}" = "30s" ] || fail_test "expected NGINX_RESOLVER_VALID_TIMEOUT: '30s', actual: '${NGINX_RESOLVER_VALID_TIMEOUT-}'"
  [ "${NGINX_RESOLVER_TIMEOUT-}" = "5s" ] || fail_test "expected NGINX_RESOLVER_TIMEOUT: '5s', actual: '${NGINX_RESOLVER_TIMEOUT-}'"
  [ -n "${NGINX_RESOLVER-}" ] || fail_test "expected a non-empty NGINX_RESOLVER (detected or the 127.0.0.11 fallback), actual: ''"
  [ "${ENVIRONMENT-}" = "production" ] || fail_test "expected ENVIRONMENT: 'production' (find_environment default), actual: '${ENVIRONMENT-}'"
}

@test "derive_common_env never touches a user-set value" {
  # The user-value promise of the pipeline: a value you set is never touched
  # (docs/common.md › "Environment Files").
  clean_derive_inputs
  export DOCKER_PROJECT_PROTOCOL="https"
  export MAX_UPLOAD_SIZE="500M"
  export NGINX_CLIENT_MAX_BODY_SIZE="77M"
  derive_common_env
  [ "${DOCKER_PROJECT_PROTOCOL-}" = "https" ] || fail_test "expected the user protocol 'https' to survive, actual: '${DOCKER_PROJECT_PROTOCOL-}'"
  [ "${MAX_UPLOAD_SIZE-}" = "500M" ] || fail_test "expected the user upload size '500M' to survive, actual: '${MAX_UPLOAD_SIZE-}'"
  [ "${NGINX_CLIENT_MAX_BODY_SIZE-}" = "77M" ] || fail_test "expected the user body size '77M' to survive, actual: '${NGINX_CLIENT_MAX_BODY_SIZE-}'"
}

@test "derive_common_env recomputes derived values from env-file inputs on the next pass" {
  # docs/common.md › "Environment Files": "MAX_UPLOAD_SIZE=500M in a .env
  # now really sets MAX_UPLOAD_SIZE_BYTES, NGINX_CLIENT_MAX_BODY_SIZE".
  # Pass 1 computes the defaults; the simulated env file sets the input;
  # pass 2 must follow.
  clean_derive_inputs
  derive_common_env
  export MAX_UPLOAD_SIZE="500M"
  derive_common_env
  [ "${MAX_UPLOAD_SIZE_BYTES-}" = "524288000" ] || fail_test "expected MAX_UPLOAD_SIZE_BYTES: '524288000' after the env-file pass, actual: '${MAX_UPLOAD_SIZE_BYTES-}'"
  [ "${NGINX_CLIENT_MAX_BODY_SIZE-}" = "500M" ] || fail_test "expected NGINX_CLIENT_MAX_BODY_SIZE: '500M' after the env-file pass, actual: '${NGINX_CLIENT_MAX_BODY_SIZE-}'"
}

@test "derive_common_env recomputes the unconditional derived values on every pass" {
  # DOCKER_SERVICE_ABS_PATH has no default in any layer (docs/contributing.md
  # › 4: it is documented read-only) — it follows its inputs every time.
  clean_derive_inputs
  export DOCKER_PROJECT_PATH="/app"
  export DOCKER_SERVICE_PATH="/api"
  derive_common_env
  [ "${DOCKER_SERVICE_ABS_PATH-}" = "/app/api" ] || fail_test "expected DOCKER_SERVICE_ABS_PATH: '/app/api', actual: '${DOCKER_SERVICE_ABS_PATH-}'"
  export DOCKER_PROJECT_PATH="/other"
  derive_common_env
  [ "${DOCKER_SERVICE_ABS_PATH-}" = "/other/api" ] || fail_test "expected DOCKER_SERVICE_ABS_PATH: '/other/api' after the input changed, actual: '${DOCKER_SERVICE_ABS_PATH-}'"
}

@test "derive_common_env recomputes the keepalive budget from changed proxy timeouts" {
  clean_derive_inputs
  derive_common_env
  export NGINX_PROXY_READ_TIMEOUT="120s"
  derive_common_env
  [ "${NGINX_KEEPALIVE_TIMEOUT-}" = "185s" ] || fail_test "expected NGINX_KEEPALIVE_TIMEOUT: '185s' (5+120+60), actual: '${NGINX_KEEPALIVE_TIMEOUT-}'"
}

@test "derive_common_env falls back to the documented bytes on an unparsable upload size" {
  clean_derive_inputs
  export MAX_UPLOAD_SIZE="12x"
  # Direct call, stderr captured into the temporary directory: the exported
  # BYTES value must be asserted in the test shell, which run's subshell
  # would not hand back.
  derive_common_env 2>"${NL_TEST_TMP_DIR}/warn.log"
  [ "${MAX_UPLOAD_SIZE_BYTES-}" = "104857600" ] || fail_test "expected the 100M fallback bytes, actual: '${MAX_UPLOAD_SIZE_BYTES-}'"
  case "$(cat "${NL_TEST_TMP_DIR}/warn.log")" in
    *"Failed to parse MAX_UPLOAD_SIZE"*) ;;
    *) fail_test "expected the parse warning, actual log: '$(cat "${NL_TEST_TMP_DIR}/warn.log")'" ;;
  esac
}

@test "derive_common_env normalizes ENVIRONMENT on every pass" {
  # The normalization repeats as derive_common_env's first line, so a value
  # from a custom env file is normalized too (source header).
  clean_derive_inputs
  export ENVIRONMENT="Dev"
  derive_common_env
  [ "${ENVIRONMENT-}" = "development" ] || fail_test "expected ENVIRONMENT: 'development' after normalization, actual: '${ENVIRONMENT-}'"
}

@test "derive_common_env is idempotent" {
  # The orchestrator runs three passes; the second must not change anything.
  clean_derive_inputs
  derive_common_env
  first_pass="${MAX_UPLOAD_SIZE_BYTES-}|${NGINX_KEEPALIVE_TIMEOUT-}|${DOCKER_SERVICE_ABS_PATH-}|${NGINX_RESOLVER-}"
  derive_common_env
  second_pass="${MAX_UPLOAD_SIZE_BYTES-}|${NGINX_KEEPALIVE_TIMEOUT-}|${DOCKER_SERVICE_ABS_PATH-}|${NGINX_RESOLVER-}"
  [ "${first_pass}" = "${second_pass}" ] || fail_test "expected identical values across passes, actual: '${first_pass}' vs '${second_pass}'"
}

@test "sourcing common-env.sh exports the documented container constants" {
  # docs/common.md and docs/contributing.md name these paths; they are
  # constants with no user input, exported at source time.
  [ "${CONTAINER_DIR-}" = "/container" ] || fail_test "expected CONTAINER_DIR: '/container', actual: '${CONTAINER_DIR-}'"
  [ "${CONTAINER_WORK_DIR-}" = "/container/work" ] || fail_test "expected CONTAINER_WORK_DIR: '/container/work', actual: '${CONTAINER_WORK_DIR-}'"
  [ "${CONTAINER_WORK_DATA_DIR-}" = "/container/work/data" ] || fail_test "expected CONTAINER_WORK_DATA_DIR: '/container/work/data', actual: '${CONTAINER_WORK_DATA_DIR-}'"
  [ "${CONTAINER_WWW_DATA_HOME_DIR-}" = "/container/work/www-data-home" ] || fail_test "expected CONTAINER_WWW_DATA_HOME_DIR: '/container/work/www-data-home', actual: '${CONTAINER_WWW_DATA_HOME_DIR-}'"
  [ "${CONTAINER_CUSTOM_DIR-}" = "/container/custom" ] || fail_test "expected CONTAINER_CUSTOM_DIR: '/container/custom', actual: '${CONTAINER_CUSTOM_DIR-}'"
  [ "${NGINX_SNIPPETS_DIR-}" = "/etc/nginx/snippets" ] || fail_test "expected NGINX_SNIPPETS_DIR: '/etc/nginx/snippets', actual: '${NGINX_SNIPPETS_DIR-}'"
  [ "${NGINX_BASIC_AUTH_DIR-}" = "/container/work/nginx-basic-auth" ] || fail_test "expected NGINX_BASIC_AUTH_DIR: '/container/work/nginx-basic-auth' (generated at runtime, writable on read-only filesystems), actual: '${NGINX_BASIC_AUTH_DIR-}'"
}

@test "parse_filesize_string_to_bytes converts the documented units" {
  [ "$(parse_filesize_string_to_bytes "100M")" = "104857600" ] || fail_test "expected 104857600 for 100M, actual: '$(parse_filesize_string_to_bytes "100M")'"
  [ "$(parse_filesize_string_to_bytes "5G")" = "5368709120" ] || fail_test "expected 5368709120 for 5G, actual: '$(parse_filesize_string_to_bytes "5G")'"
  [ "$(parse_filesize_string_to_bytes "1k")" = "1024" ] || fail_test "expected 1024 for 1k (lowercase uppercased), actual: '$(parse_filesize_string_to_bytes "1k")'"
  [ "$(parse_filesize_string_to_bytes "42")" = "42" ] || fail_test "expected 42 for a plain byte count, actual: '$(parse_filesize_string_to_bytes "42")'"
}

@test "parse_filesize_string_to_bytes rejects an unknown unit" {
  run parse_filesize_string_to_bytes "12x"
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"Unsupported unit"*) ;;
    *) fail_test "expected the unsupported-unit error, actual output: '${output}'" ;;
  esac
}

@test "find_environment defaults to production and normalizes the documented aliases" {
  # find_environment comes with the subject's own dependency closure; its
  # result is what the ENVIRONMENT switch consumes (docs/common.md ›
  # "The ENVIRONMENT Switch").
  ( unset ENVIRONMENT
    [ "$(find_environment)" = "production" ] || fail_test "expected 'production' without ENVIRONMENT, actual: '$(find_environment)'" )
  ( export ENVIRONMENT="prod"
    [ "$(find_environment)" = "production" ] || fail_test "expected 'production' for prod, actual: '$(find_environment)'" )
  ( export ENVIRONMENT="PROD"
    [ "$(find_environment)" = "production" ] || fail_test "expected 'production' for PROD (case-insensitive), actual: '$(find_environment)'" )
  ( export ENVIRONMENT="dev"
    [ "$(find_environment)" = "development" ] || fail_test "expected 'development' for dev, actual: '$(find_environment)'" )
  ( export ENVIRONMENT="staging"
    [ "$(find_environment)" = "staging" ] || fail_test "expected custom values to pass through, actual: '$(find_environment)'" )
}

@test "join_paths normalizes duplicate slashes and strips trailing slashes" {
  # join_paths comes with the subject's own dependency closure; it builds
  # DOCKER_SERVICE_ABS_PATH (docs/common.md › "Path Composition").
  [ "$(join_paths "app" "api")" = "/app/api" ] || fail_test "expected '/app/api', actual: '$(join_paths "app" "api")'"
  [ "$(join_paths "/x//y/" "z")" = "/x/y/z" ] || fail_test "expected '/x/y/z', actual: '$(join_paths "/x//y/" "z")'"
  [ "$(join_paths "/")" = "/" ] || fail_test "expected '/' for the root, actual: '$(join_paths "/")'"
  [ "$(join_paths "" "")" = "/" ] || fail_test "expected '/' for empty segments, actual: '$(join_paths "" "")'"
}

@test "calculate_keepalive_timeout sums the proxy timeouts" {
  [ "$(calculate_keepalive_timeout)" = "125s" ] || fail_test "expected the 5+60+60 default '125s', actual: '$(calculate_keepalive_timeout)'"
  ( export NGINX_PROXY_CONNECT_TIMEOUT="10s" NGINX_PROXY_READ_TIMEOUT="100s" NGINX_PROXY_SEND_TIMEOUT="90s"
    [ "$(calculate_keepalive_timeout)" = "200s" ] || fail_test "expected '200s' (10+100+90), actual: '$(calculate_keepalive_timeout)'" )
}

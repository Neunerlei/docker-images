# shellcheck shell=bash disable=SC1091,SC2030,SC2031
# (why: the subject is sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031).)
# tests/unit/file-marker-conditions.bats
# Subject: src/_common/v1/container/entrypoint/util.d/file-marker-conditions.sh
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The condition registry maps every documented filename marker
# (docs/common.md › "Filename Markers") to its condition: prod / dev on
# ENVIRONMENT, https on DOCKER_SERVICE_PROTOCOL, mode-* on CONTAINER_MODE,
# env-* on ENVIRONMENT with the documented prod/dev aliases and support for
# custom values, and feat-* on the feature registry.

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/util.d/file-marker-conditions.sh ]; then
    skip "subject not in image: /container/entrypoint/util.d/file-marker-conditions.sh"
  fi
  # The subject assigns into the registry by key, so the associative array
  # must exist before sourcing — exactly what entrypoint.sh declares.
  declare -gA file_marker_condition_registry=()
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/util.d/file-marker-conditions.sh
}

# This bats-core build ships no assertion library: a failing assertion is a
# command that returns non-zero, and bats renders its TAP failure block from
# whatever that command printed to stderr. The helpers below print
# "expected / actual" first, so every failure message names both values.
fail_test() {
  printf '%s\n' "${1:-assertion failed}" >&2
  return 1
}

# Runs one condition in a subshell with its inputs set, so every assertion
# starts from the inputs it names: $1 expected (0 = satisfied), $2 the
# condition function, $3 its argument.
assert_condition() {
  (
    if [ "$1" = "0" ]; then
      "$2" "${3-}" || fail_test "expected: condition '$2 ${3-}' satisfied, actual: not satisfied (ENVIRONMENT='${ENVIRONMENT-}', CONTAINER_MODE='${CONTAINER_MODE-}', DOCKER_SERVICE_PROTOCOL='${DOCKER_SERVICE_PROTOCOL-}', feature_registry='${feature_registry-}')"
    else
      if "$2" "${3-}"; then
        fail_test "expected: condition '$2 ${3-}' not satisfied, actual: satisfied (ENVIRONMENT='${ENVIRONMENT-}', CONTAINER_MODE='${CONTAINER_MODE-}', DOCKER_SERVICE_PROTOCOL='${DOCKER_SERVICE_PROTOCOL-}', feature_registry='${feature_registry-}')"
      fi
    fi
  )
}

@test "the file registers the six documented markers" {
  # docs/common.md › "Filename Markers": prod/dev, env-*, mode-*, https —
  # plus feat-* for the feature toggle system (docs/contributing.md › 6).
  for marker in prod dev https 'feat-*' 'env-*' 'mode-*'; do
    [ -n "${file_marker_condition_registry["${marker}"]:-}" ] \
      || fail_test "expected: marker '${marker}' registered, actual: not registered (${!file_marker_condition_registry[*]})"
  done
}

@test "the prod marker follows ENVIRONMENT" {
  ( ENVIRONMENT="production" assert_condition 0 _file_marker_is_prod )
  ( ENVIRONMENT="development" assert_condition 1 _file_marker_is_prod )
}

@test "the dev marker follows ENVIRONMENT" {
  ( ENVIRONMENT="development" assert_condition 0 _file_marker_is_dev )
  ( ENVIRONMENT="production" assert_condition 1 _file_marker_is_dev )
}

@test "the https marker follows DOCKER_SERVICE_PROTOCOL" {
  ( DOCKER_SERVICE_PROTOCOL="https" assert_condition 0 _file_marker_is_https )
  ( DOCKER_SERVICE_PROTOCOL="http" assert_condition 1 _file_marker_is_https )
}

@test "the feat-* marker matches whole feature tokens only" {
  # The spaces pad BOTH sides so a feature is never satisfied by a longer
  # name that merely contains it (nginx vs nginx-proxy).
  ( feature_registry=" supervisor nginx " assert_condition 0 _file_marker_has_feature nginx )
  ( feature_registry=" supervisor nginx " assert_condition 1 _file_marker_has_feature nginx-proxy )
  ( feature_registry=" supervisor nginx " assert_condition 1 _file_marker_has_feature supervisor-nginx )
  ( feature_registry="nginx" assert_condition 0 _file_marker_has_feature nginx )
}

@test "the env-* marker accepts the documented aliases and custom values" {
  ( ENVIRONMENT="production" assert_condition 0 _file_marker_is_env prod )
  ( ENVIRONMENT="production" assert_condition 0 _file_marker_is_env production )
  ( ENVIRONMENT="development" assert_condition 0 _file_marker_is_env dev )
  ( ENVIRONMENT="development" assert_condition 0 _file_marker_is_env development )
  ( ENVIRONMENT="staging" assert_condition 0 _file_marker_is_env staging )
  ( ENVIRONMENT="production" assert_condition 1 _file_marker_is_env dev )
  ( ENVIRONMENT="development" assert_condition 1 _file_marker_is_env prod )
  ( ENVIRONMENT="production" assert_condition 1 _file_marker_is_env staging )
}

@test "the mode-* marker follows CONTAINER_MODE" {
  ( CONTAINER_MODE="web" assert_condition 0 _file_marker_is_mode web )
  ( CONTAINER_MODE="worker" assert_condition 1 _file_marker_is_mode web )
  ( CONTAINER_MODE="worker" assert_condition 0 _file_marker_is_mode worker )
}

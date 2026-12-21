# shellcheck shell=bash disable=SC1091,SC2030,SC2031
# (why: the subjects are sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031).)
# tests/unit/2026-11-16-proxy-snippet-include-pattern.bats
# Subject: src/_common/v1/container/entrypoint/legacy.d/2026-11-16-proxy-snippet-include-pattern.sh
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The legacy include pattern matcher: per-proxy custom snippets were included
# with "<key>*.conf" and are included with "<key>.<name>.conf" now — the dot
# after the key is the key boundary. The layer RESTORES the old behaviour
# during the transition: every file the OLD pattern matches that the current
# pattern does not already include is rendered under the bridge name
# "<key>.legacy.<name>.conf", deliberately including the old pattern's flaws
# (keys sharing a prefix include each other's snippets again). In strict mode
# (LEGACY_20261116_FORCE_EXPLICIT_SNIPPET_NAME=true) the bridge is disabled
# and any legacy-named file aborts the boot.
#
# The bridge render goes through render_template (util.d/render-template.sh),
# a sibling library with its own unit subject. setup() provides a test double
# that records what WOULD be rendered where — no second shipped file is
# sourced, and the render itself is the engine subject's behaviour. The
# marker registry is provided the same way (test-local conditions; which
# marker means what is file-marker-conditions.bats's subject).

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/legacy.d/2026-11-16-proxy-snippet-include-pattern.sh ]; then
    skip "subject not in image: /container/entrypoint/legacy.d/2026-11-16-proxy-snippet-include-pattern.sh"
  fi
  # The source and output directories of one service key's snippets.
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-proxy-include-XXXXXX)"
  export NL_TEST_TMP_DIR
  mkdir -p "${NL_TEST_TMP_DIR}/src" "${NL_TEST_TMP_DIR}/out"
  # The registry for_each_filtered_file_in_dir reads: "prod" passes, "never"
  # does not.
  # shellcheck disable=SC2034  # read by the sourced subject, not by this file
  declare -gA file_marker_condition_registry=()
  file_marker_condition_registry["prod"]=_cond_marker_true
  # shellcheck disable=SC2034  # read by the sourced subject, not by this file
  file_marker_condition_registry["never"]=_cond_marker_false
  # The default mode runs the finder through for_each_filtered_file_in_dir —
  # the shipped helper the entrypoint loads before the legacy layers (its own
  # marker-DSL behaviour is the subject of for-each-filtered-file-in-dir.bats
  # and file-marker-conditions.bats). It is part of this subject's dependency
  # closure, like util.d/default-var.sh is for the image-env subjects.
  source /container/entrypoint/util.d/for-each-filtered-file-in-dir.sh
  # The render double records the OUTPUT path of every render call in a file
  # (run executes the subject in a subshell, so no array can hand back).
  : > "${NL_TEST_TMP_DIR}/rendered.log"
  # shellcheck disable=SC2329  # invoked by the sourced subject as a callback
  render_template() { printf '%s\n' "$2" >> "${NL_TEST_TMP_DIR}/rendered.log"; }
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/legacy.d/2026-11-16-proxy-snippet-include-pattern.sh
}

teardown() {
  if [ -n "${NL_TEST_TMP_DIR:-}" ]; then
    rm -rf "${NL_TEST_TMP_DIR}"
  fi
}

# Test-local marker conditions (see setup()).
_cond_marker_true() { return 0; }
_cond_marker_false() { return 1; }

# This bats-core build ships no assertion library: a failing assertion is a
# command that returns non-zero, and bats renders its TAP failure block from
# whatever that command printed to stderr. The helpers below print
# "expected / actual" first, so every failure message names both values.
fail_test() {
  printf '%s\n' "${1:-assertion failed}" >&2
  return 1
}

restore_includes() {
  # The call site's shape: key "api", snippets in src, includes in out.
  legacy_restore_legacy_proxy_snippet_includes "api" "${NL_TEST_TMP_DIR}/src" "${NL_TEST_TMP_DIR}/out"
}

@test "a current-pattern snippet is not rendered again" {
  # "<key>.<name>.conf" and the exact "<key>.conf" both match the current
  # "<key>.*conf" include glob — nothing legacy about them (source).
  printf 'rewrite\n' > "${NL_TEST_TMP_DIR}/src/api.rewrite.conf"
  printf 'exact\n' > "${NL_TEST_TMP_DIR}/src/api.conf"
  run restore_includes
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  [ ! -s "${NL_TEST_TMP_DIR}/rendered.log" ] \
    || fail_test "expected no bridge render, actual: '$(cat "${NL_TEST_TMP_DIR}/rendered.log")'"
}

@test "a legacy-named snippet is rendered under its bridge name with a warning" {
  printf 'cors\n' > "${NL_TEST_TMP_DIR}/src/api-cors.conf"
  run restore_includes
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  expected="${NL_TEST_TMP_DIR}/out/api.legacy.api-cors.conf"
  rendered="$(cat "${NL_TEST_TMP_DIR}/rendered.log")"
  [ "${rendered}" = "${expected}" ] || fail_test "expected the bridge render '${expected}', actual: '${rendered}'"
  case "${output}" in
    *"api-cors.conf"*) ;;
    *) fail_test "expected the snippet name in the warning, actual output: '${output}'" ;;
  esac
  case "${output}" in
    *"api.legacy.api-cors.conf"*) ;;
    *) fail_test "expected the bridge name in the warning, actual output: '${output}'" ;;
  esac
}

@test "the old pattern's prefix overlap is reproduced on purpose" {
  # "api_v2.rewrite.conf" matches the OLD "api*.conf" glob — while both keys
  # are configured it is included in BOTH locations again (source header).
  printf 'rewrite-v2\n' > "${NL_TEST_TMP_DIR}/src/api_v2.rewrite.conf"
  run restore_includes
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  rendered="$(cat "${NL_TEST_TMP_DIR}/rendered.log")"
  [ "${rendered}" = "${NL_TEST_TMP_DIR}/out/api.legacy.api_v2.rewrite.conf" ] \
    || fail_test "expected the prefix-overlap file bridged, actual: '${rendered}'"
}

@test "a marker-excluded snippet is neither rendered nor warned about" {
  # The marker DSL applies to the ORIGINAL filename, and a marker-excluded
  # file warns not (source header). The filter's routine "Skipping" notice
  # for the unsatisfied group is not the legacy warning — the legacy phrase
  # must not appear.
  printf 'prod-only\n' > "${NL_TEST_TMP_DIR}/src/api-cors.prod.conf"
  printf 'off\n' > "${NL_TEST_TMP_DIR}/src/api-off.never.conf"
  run restore_includes
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  rendered="$(cat "${NL_TEST_TMP_DIR}/rendered.log")"
  [ "${rendered}" = "${NL_TEST_TMP_DIR}/out/api.legacy.api-cors.prod.conf" ] \
    || fail_test "expected the marker-passing legacy snippet bridged, actual: '${rendered}'"
  warning_count="$(grep -c "matches only the LEGACY include pattern" <<<"${output}" || true)"
  [ "${warning_count}" = "1" ] \
    || fail_test "expected exactly one legacy warning (for the prod snippet), actual: ${warning_count} — output: '${output}'"
}

@test "files of other keys are untouched" {
  printf 'other\n' > "${NL_TEST_TMP_DIR}/src/other.conf"
  run restore_includes
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  [ ! -s "${NL_TEST_TMP_DIR}/rendered.log" ] \
    || fail_test "expected no render for another key's file, actual: '$(cat "${NL_TEST_TMP_DIR}/rendered.log")'"
}

@test "strict mode aborts on a legacy-named snippet" {
  export LEGACY_20261116_FORCE_EXPLICIT_SNIPPET_NAME="true"
  printf 'cors\n' > "${NL_TEST_TMP_DIR}/src/api-cors.conf"
  run restore_includes
  [ "${status}" = "1" ] || fail_test "expected status: 1 (boot aborted), actual: ${status}"
  case "${output}" in
    *"LEGACY_20261116_FORCE_EXPLICIT_SNIPPET_NAME=true is set"*) ;;
    *) fail_test "expected the strict-mode error, actual output: '${output}'" ;;
  esac
  [ ! -s "${NL_TEST_TMP_DIR}/rendered.log" ] \
    || fail_test "expected no bridge render in strict mode, actual: '$(cat "${NL_TEST_TMP_DIR}/rendered.log")'"
}

@test "strict mode scans raw file names, marker-agnostic on purpose" {
  # Strict mode asserts the directory is free of legacy names for this key
  # (CI), not that the files happen to be active in the current environment
  # (source header) — a marker-excluded file aborts too.
  export LEGACY_20261116_FORCE_EXPLICIT_SNIPPET_NAME="true"
  printf 'off\n' > "${NL_TEST_TMP_DIR}/src/api-off.never.conf"
  run restore_includes
  [ "${status}" = "1" ] || fail_test "expected status: 1 (marker-agnostic abort), actual: ${status}"
}

@test "strict mode passes a directory with only current-pattern names" {
  export LEGACY_20261116_FORCE_EXPLICIT_SNIPPET_NAME="true"
  printf 'rewrite\n' > "${NL_TEST_TMP_DIR}/src/api.rewrite.conf"
  printf 'other\n' > "${NL_TEST_TMP_DIR}/src/other.conf"
  run restore_includes
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
}

@test "strict mode is opt-in: without it the bridge renders again" {
  unset LEGACY_20261116_FORCE_EXPLICIT_SNIPPET_NAME
  printf 'cors\n' > "${NL_TEST_TMP_DIR}/src/api-cors.conf"
  run restore_includes
  [ "${status}" = "0" ] || fail_test "expected status: 0 without the strict flag, actual: ${status}"
  [ -s "${NL_TEST_TMP_DIR}/rendered.log" ] \
    || fail_test "expected the bridge render without the strict flag"
}

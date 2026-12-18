# shellcheck shell=bash disable=SC1091,SC2030,SC2031
# (why: the subject is sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031).)
# tests/unit/for-each-filtered-file-in-dir.bats
# Subject: src/_common/v1/container/entrypoint/util.d/for-each-filtered-file-in-dir.sh
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The file name marker DSL (docs/common.md › "Filename Markers"): "." splits
# the filename into AND-groups, every group containing a known marker must be
# satisfied, "-or-" builds OR clauses inside one group, and non-marker groups
# (conf, ini, sh) are ignored. Which marker means what is the subject of
# file-marker-conditions.bats — this file needs conditions only to make the
# DSL mechanics observable, so setup() registers test-local ones.

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/util.d/for-each-filtered-file-in-dir.sh ]; then
    skip "subject not in image: /container/entrypoint/util.d/for-each-filtered-file-in-dir.sh"
  fi
  # State that a function writes goes into a temporary directory that
  # setup() creates and teardown() removes: the filtered files live here.
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-file-filters-XXXXXX)"
  export NL_TEST_TMP_DIR
  # The registry the entrypoint would have populated (declare -gA in
  # entrypoint.sh); the conditions are test-local, the DSL under test is the
  # filter's.
  declare -gA file_marker_condition_registry=()
  file_marker_condition_registry["prod"]=_cond_marker_true
  file_marker_condition_registry["never"]=_cond_marker_false
  file_marker_condition_registry["feat-*"]=_cond_marker_feature_alpha
  file_marker_condition_registry["mode-*"]=_cond_marker_mode_web
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/util.d/for-each-filtered-file-in-dir.sh
  declare -ga _seen_files=()
  # shellcheck disable=SC2329  # invoked indirectly, as the callback name
  _collect_file() { _seen_files+=("$1"); }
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

# Test-local marker conditions (see setup()): one always true, one always
# false, and two wildcard conditions that only accept one argument each —
# so a test can observe the argument the DSL extracted from the filename.
_cond_marker_true() { return 0; }
_cond_marker_false() { return 1; }
_cond_marker_feature_alpha() { [ "${1-}" = "alpha" ]; }
_cond_marker_mode_web() { [ "${1-}" = "web" ]; }

@test "a file without markers is passed to the callback" {
  printf 'plain\n' > "${NL_TEST_TMP_DIR}/plain.conf"
  # The pattern argument is how every production call site traverses (*.conf,
  # *.env, *.sh), so the tests use it too.
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}" _collect_file "*.conf"
  [ "${#_seen_files[@]}" = "1" ] || fail_test "expected: 1 file, actual: ${#_seen_files[@]} (${_seen_files[*]})"
  [ "${_seen_files[0]}" = "${NL_TEST_TMP_DIR}/plain.conf" ] \
    || fail_test "expected: the full path '${NL_TEST_TMP_DIR}/plain.conf', actual: '${_seen_files[0]}'"
}

@test "every AND group containing a marker must be satisfied" {
  # docs/common.md: 20-hsts.prod.https.conf = production AND https. Here the
  # second group fails, so the file must not load despite the first.
  printf 'x\n' > "${NL_TEST_TMP_DIR}/10-security.prod.never.conf"
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}" _collect_file "*.conf"
  [ "${#_seen_files[@]}" = "0" ] || fail_test "expected: 0 files, actual: ${#_seen_files[@]} (${_seen_files[*]})"
}

@test "a satisfied AND group passes the file even when another group has markers" {
  printf 'x\n' > "${NL_TEST_TMP_DIR}/10-security.prod.conf"
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}" _collect_file "*.conf"
  [ "${#_seen_files[@]}" = "1" ] || fail_test "expected: 1 file, actual: ${#_seen_files[@]} (${_seen_files[*]})"
}

@test "-or- builds OR clauses inside one group" {
  # Two separate directories: the second call must not re-visit the first
  # call's file.
  mkdir -p "${NL_TEST_TMP_DIR}/first" "${NL_TEST_TMP_DIR}/second"
  printf 'x\n' > "${NL_TEST_TMP_DIR}/first/10-security.prod-or-never.conf"
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}/first" _collect_file "*.conf"
  [ "${#_seen_files[@]}" = "1" ] || fail_test "expected: 1 file (first clause satisfied), actual: ${#_seen_files[@]}"
  _seen_files=()
  printf 'x\n' > "${NL_TEST_TMP_DIR}/second/20-x.never-or-never.conf"
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}/second" _collect_file "*.conf"
  [ "${#_seen_files[@]}" = "0" ] || fail_test "expected: 0 files (every clause of the group fails), actual: ${#_seen_files[@]}"
}

@test "a wildcard marker hands the suffix to its condition" {
  mkdir -p "${NL_TEST_TMP_DIR}/first" "${NL_TEST_TMP_DIR}/second"
  printf 'x\n' > "${NL_TEST_TMP_DIR}/first/x.feat-alpha.conf"
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}/first" _collect_file "*.conf"
  [ "${#_seen_files[@]}" = "1" ] || fail_test "expected: 1 file (feat-alpha accepted), actual: ${#_seen_files[@]}"
  _seen_files=()
  printf 'x\n' > "${NL_TEST_TMP_DIR}/second/x.feat-beta.conf"
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}/second" _collect_file "*.conf"
  [ "${#_seen_files[@]}" = "0" ] || fail_test "expected: 0 files (feat-beta rejected), actual: ${#_seen_files[@]}"
}

@test "files in subdirectories are not visited" {
  printf 'x\n' > "${NL_TEST_TMP_DIR}/top.conf"
  mkdir -p "${NL_TEST_TMP_DIR}/sub"
  printf 'x\n' > "${NL_TEST_TMP_DIR}/sub/nested.conf"
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}" _collect_file "*.conf"
  [ "${#_seen_files[@]}" = "1" ] || fail_test "expected: 1 file (top level only), actual: ${#_seen_files[@]} (${_seen_files[*]})"
}

@test "files are visited in sorted order" {
  printf 'x\n' > "${NL_TEST_TMP_DIR}/b.conf"
  printf 'x\n' > "${NL_TEST_TMP_DIR}/a.conf"
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}" _collect_file "*.conf"
  [ "${#_seen_files[@]}" = "2" ] || fail_test "expected: 2 files, actual: ${#_seen_files[@]}"
  [ "${_seen_files[0]}" = "${NL_TEST_TMP_DIR}/a.conf" ] || fail_test "expected: a.conf first, actual: '${_seen_files[0]}'"
  [ "${_seen_files[1]}" = "${NL_TEST_TMP_DIR}/b.conf" ] || fail_test "expected: b.conf second, actual: '${_seen_files[1]}'"
}

@test "the pattern argument restricts the visited files" {
  printf 'x\n' > "${NL_TEST_TMP_DIR}/a.conf"
  printf 'x\n' > "${NL_TEST_TMP_DIR}/a.sh"
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}" _collect_file "*.sh"
  [ "${#_seen_files[@]}" = "1" ] || fail_test "expected: 1 file (*.sh), actual: ${#_seen_files[@]} (${_seen_files[*]})"
  [ "${_seen_files[0]}" = "${NL_TEST_TMP_DIR}/a.sh" ] || fail_test "expected: a.sh, actual: '${_seen_files[0]}'"
}

@test "the additional arguments reach the callback" {
  printf 'x\n' > "${NL_TEST_TMP_DIR}/a.conf"
  declare -ga _seen_args=()
  _collect_file_and_arg() { _seen_args+=("$2"); }
  for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}" _collect_file_and_arg "*.conf" "the-output-dir"
  [ "${#_seen_args[@]}" = "1" ] || fail_test "expected: 1 callback call, actual: ${#_seen_args[@]}"
  [ "${_seen_args[0]}" = "the-output-dir" ] || fail_test "expected: 'the-output-dir', actual: '${_seen_args[0]}'"
}

@test "a missing callback is an error" {
  run for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}" ""
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"No callback function provided"*) ;;
    *) fail_test "expected the missing-callback error, actual output: '${output}'" ;;
  esac
}

@test "a missing directory is skipped successfully" {
  run for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}/does-not-exist" _collect_file
  [ "${status}" = "0" ] || fail_test "expected status: 0 (skip), actual: ${status}"
  case "${output}" in
    *"does not exist"*) ;;
    *) fail_test "expected the missing-directory notice, actual output: '${output}'" ;;
  esac
}

@test "an empty registry applies no filtering callback" {
  # The setup-provided registry exists, but a caller without one must not
  # run callbacks on unknown markers — the helper warns instead.
  # shellcheck disable=SC2034  # read by the sourced subject, not by this file
  file_marker_condition_registry=()
  printf 'x\n' > "${NL_TEST_TMP_DIR}/a.conf"
  run for_each_filtered_file_in_dir "${NL_TEST_TMP_DIR}" _collect_file "*.conf"
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status}"
  case "${output}" in
    *"file_marker_condition_registry map is empty"*) ;;
    *) fail_test "expected the empty-registry warning, actual output: '${output}'" ;;
  esac
  [ "${#_seen_files[@]}" = "0" ] || fail_test "expected: 0 files without a registry, actual: ${#_seen_files[@]}"
}

# shellcheck shell=bash disable=SC1091,SC2030,SC2031
# (why: the subject is sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031).)
# tests/unit/2026-11-12-exact-command-arguments.bats
# Subject: src/_common/v1/container/entrypoint/legacy.d/2026-11-12-exact-command-arguments.sh
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The single-string command fallback: some consumers pass the whole command
# line as one argument (compose `command: ["npm run dev"]`). That only ever
# worked because the old implementation word-split the joined string, so the
# layer reproduces the old word splitting — NOT the old quote handling
# (embedded quotes stay literal). A properly passed multi-argument command is
# a no-op, and so is a single argument that names an executable.

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/legacy.d/2026-11-12-exact-command-arguments.sh ]; then
    skip "subject not in image: /container/entrypoint/legacy.d/2026-11-12-exact-command-arguments.sh"
  fi
  # The fallback operates on the global "entrypoint_command" array the
  # entrypoint builds — declare it exactly like the entrypoint does.
  declare -ga entrypoint_command=()
  # Scratch space for the warning capture and the executable fixture below.
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-exact-command-XXXXXX)"
  export NL_TEST_TMP_DIR
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/legacy.d/2026-11-12-exact-command-arguments.sh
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

@test "the fallback splits a single-string command like the shell would" {
  entrypoint_command=("npm run dev")
  # Direct call: the function mutates the global array, and run's subshell
  # would hand nothing back.
  legacy_apply_single_string_command_fallback
  [ "${#entrypoint_command[@]}" = "3" ] || fail_test "expected: 3 arguments after the split, actual: ${#entrypoint_command[@]} (${entrypoint_command[*]})"
  [ "${entrypoint_command[0]}" = "npm" ] || fail_test "expected: 'npm', actual: '${entrypoint_command[0]}'"
  [ "${entrypoint_command[1]}" = "run" ] || fail_test "expected: 'run', actual: '${entrypoint_command[1]}'"
  [ "${entrypoint_command[2]}" = "dev" ] || fail_test "expected: 'dev', actual: '${entrypoint_command[2]}'"
}

@test "the fallback warns that the single-string form is deprecated" {
  entrypoint_command=("npm run dev")
  legacy_apply_single_string_command_fallback 2>"${NL_TEST_TMP_DIR}/fallback.log"
  log="$(cat "${NL_TEST_TMP_DIR}/fallback.log")"
  case "${log}" in
    *"the command was passed as a single string"*) ;;
    *) fail_test "expected the single-string warning, actual log: '${log}'" ;;
  esac
  case "${log}" in
    *"Pass the command as separate arguments"*) ;;
    *) fail_test "expected the deprecation advice, actual log: '${log}'" ;;
  esac
}

@test "the fallback leaves a multi-argument command untouched" {
  entrypoint_command=("npm" "run" "dev")
  legacy_apply_single_string_command_fallback
  [ "${#entrypoint_command[@]}" = "3" ] || fail_test "expected: 3 arguments, actual: ${#entrypoint_command[@]} (${entrypoint_command[*]})"
  [ "${entrypoint_command[0]}" = "npm" ] || fail_test "expected: 'npm' (unsplit), actual: '${entrypoint_command[0]}'"
}

@test "the fallback leaves a single argument without whitespace untouched" {
  entrypoint_command=("nonexistent-binary")
  legacy_apply_single_string_command_fallback
  [ "${#entrypoint_command[@]}" = "1" ] || fail_test "expected: 1 argument, actual: ${#entrypoint_command[@]}"
  [ "${entrypoint_command[0]}" = "nonexistent-binary" ] || fail_test "expected: 'nonexistent-binary', actual: '${entrypoint_command[0]}'"
}

@test "the fallback leaves a single whitespace argument that names an executable untouched" {
  # The guard is `! command -v ...`: a single argument that IS an executable
  # is a legitimate command and must not be split.
  mkdir -p "${NL_TEST_TMP_DIR}/bin"
  printf '#!/bin/_bash\necho ok\n' > "${NL_TEST_TMP_DIR}/bin/my cmd"
  chmod +x "${NL_TEST_TMP_DIR}/bin/my cmd"
  PATH="${NL_TEST_TMP_DIR}/bin:${PATH}"
  export PATH
  entrypoint_command=("my cmd")
  legacy_apply_single_string_command_fallback
  [ "${#entrypoint_command[@]}" = "1" ] || fail_test "expected: 1 argument (executable, unsplit), actual: ${#entrypoint_command[@]}"
  [ "${entrypoint_command[0]}" = "my cmd" ] || fail_test "expected: 'my cmd', actual: '${entrypoint_command[0]}'"
}

@test "embedded quotes stay literal — the old quote handling is NOT reproduced" {
  entrypoint_command=('npm run "dev"')
  legacy_apply_single_string_command_fallback
  [ "${#entrypoint_command[@]}" = "3" ] || fail_test "expected: 3 arguments, actual: ${#entrypoint_command[@]} (${entrypoint_command[*]})"
  [ "${entrypoint_command[2]}" = '"dev"' ] || fail_test "expected the embedded quotes to stay literal, actual: '${entrypoint_command[2]}'"
}

@test "the whole string splits, including a second line" {
  # read -d '' consumes the WHOLE string; a plain read would stop at the
  # first line and silently drop the rest (source).
  entrypoint_command[0]=$'echo one\ntwo'
  legacy_apply_single_string_command_fallback
  [ "${#entrypoint_command[@]}" = "3" ] || fail_test "expected: 3 arguments (echo, one, two), actual: ${#entrypoint_command[@]} (${entrypoint_command[*]})"
  [ "${entrypoint_command[2]}" = "two" ] || fail_test "expected: 'two' from the second line, actual: '${entrypoint_command[2]}'"
}

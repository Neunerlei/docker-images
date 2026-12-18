# shellcheck shell=bash disable=SC1091,SC2030,SC2031
# (why: the subject is sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031).)
# tests/unit/2026-11-12-www-data-home-directory.bats
# Subject: src/_common/v1/container/entrypoint/legacy.d/2026-11-12-www-data-home-directory.sh
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The dotfile bridge: historically the www-data home was /var/www, so
# consumers may have baked dotfiles there (.npmrc, .ssh, ...). After the home
# moved to /container/work/www-data-home, those files would silently stop
# being read, so the layer bridges every dot-entry of /var/www that does not
# exist in the new home yet, and removes stale bridge links whose source has
# disappeared (docs/migration/2026-11-12-www-data-home-directory.md).
#
# setup() points CONTAINER_WWW_DATA_HOME_DIR at a temporary directory, so
# everything the function WRITES lands there. The function's input side
# reads the baked-in /var/www path, so the test inputs under /var/www are
# created inside this disposable container and removed again in teardown —
# the legacy path cannot be pointed elsewhere.

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/legacy.d/2026-11-12-www-data-home-directory.sh ]; then
    skip "subject not in image: /container/entrypoint/legacy.d/2026-11-12-www-data-home-directory.sh"
  fi
  # The home the bridge writes into lives in the temporary directory.
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-www-data-home-XXXXXX)"
  export NL_TEST_TMP_DIR
  export CONTAINER_WWW_DATA_HOME_DIR="${NL_TEST_TMP_DIR}/home"
  mkdir -p "${CONTAINER_WWW_DATA_HOME_DIR}"
  declare -ga _nl_var_www_inputs=()
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/legacy.d/2026-11-12-www-data-home-directory.sh
}

# Registers a /var/www test input for teardown (see the header comment).
create_var_www_input() {
  _nl_var_www_inputs+=("$1")
}

teardown() {
  local path
  for path in ${_nl_var_www_inputs+"${_nl_var_www_inputs[@]}"}; do
    rm -rf "${path}"
  done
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

# A marker name that no real dotfile in /var/www shares.
TEST_DOTFILE=".nl-test-dotfile"
TEST_DOTFILE_SRC="/var/www/${TEST_DOTFILE}"

@test "the bridge links a legacy /var/www dotfile into the www-data home" {
  printf 'registry=example\n' > "${TEST_DOTFILE_SRC}"
  create_var_www_input "${TEST_DOTFILE_SRC}"
  legacy_bridge_var_www_dotfiles
  link_target="$(readlink "${CONTAINER_WWW_DATA_HOME_DIR}/${TEST_DOTFILE}")"
  [ "${link_target}" = "${TEST_DOTFILE_SRC}" ] \
    || fail_test "expected the bridge link to point at '${TEST_DOTFILE_SRC}', actual: '${link_target}'"
}

@test "bridging prints the deprecation warning with the migration guide" {
  printf 'x\n' > "${TEST_DOTFILE_SRC}"
  create_var_www_input "${TEST_DOTFILE_SRC}"
  legacy_bridge_var_www_dotfiles 2>"${NL_TEST_TMP_DIR}/bridge.log"
  log="$(cat "${NL_TEST_TMP_DIR}/bridge.log")"
  case "${log}" in
    *"bridging legacy '${TEST_DOTFILE_SRC}'"*) ;;
    *) fail_test "expected the bridging warning for '${TEST_DOTFILE_SRC}', actual log: '${log}'" ;;
  esac
  case "${log}" in
    *"migration/2026-11-12-www-data-home-directory"*) ;;
    *) fail_test "expected the migration guide link, actual log: '${log}'" ;;
  esac
}

@test "the bridge never overwrites an existing entry in the home" {
  printf 'new-home-content\n' > "${CONTAINER_WWW_DATA_HOME_DIR}/${TEST_DOTFILE}"
  printf 'legacy-content\n' > "${TEST_DOTFILE_SRC}"
  create_var_www_input "${TEST_DOTFILE_SRC}"
  legacy_bridge_var_www_dotfiles
  [ ! -L "${CONTAINER_WWW_DATA_HOME_DIR}/${TEST_DOTFILE}" ] \
    || fail_test "expected the existing home entry to stay a regular file, actual: a symlink"
  content="$(cat "${CONTAINER_WWW_DATA_HOME_DIR}/${TEST_DOTFILE}")"
  [ "${content}" = "new-home-content" ] || fail_test "expected the home content untouched, actual: '${content}'"
}

@test "the bridge does not re-bridge an entry that already has a link" {
  printf 'x\n' > "${TEST_DOTFILE_SRC}"
  create_var_www_input "${TEST_DOTFILE_SRC}"
  ln -s "${TEST_DOTFILE_SRC}" "${CONTAINER_WWW_DATA_HOME_DIR}/${TEST_DOTFILE}"
  legacy_bridge_var_www_dotfiles 2>"${NL_TEST_TMP_DIR}/bridge.log"
  [ ! -s "${NL_TEST_TMP_DIR}/bridge.log" ] \
    || fail_test "expected no second bridging warning, actual log: '$(cat "${NL_TEST_TMP_DIR}/bridge.log")'"
}

@test "a stale bridge link whose source has disappeared is removed" {
  # A mount removed while the home lives on a named volume leaves dangling
  # links behind; they must not accumulate (source). The stale notice goes
  # to stdout, the bridging warning to stderr — both are captured.
  ln -s "/var/www/${TEST_DOTFILE}.vanished" "${CONTAINER_WWW_DATA_HOME_DIR}/${TEST_DOTFILE}"
  legacy_bridge_var_www_dotfiles >"${NL_TEST_TMP_DIR}/stale.log" 2>&1
  [ ! -L "${CONTAINER_WWW_DATA_HOME_DIR}/${TEST_DOTFILE}" ] \
    || fail_test "expected the stale bridge link to be removed, actual: still present"
  case "$(cat "${NL_TEST_TMP_DIR}/stale.log")" in
    *"Removing stale bridge link"*) ;;
    *) fail_test "expected the stale-link notice, actual log: '$(cat "${NL_TEST_TMP_DIR}/stale.log")'" ;;
  esac
}

@test "a valid bridge link survives the sweep" {
  printf 'x\n' > "${TEST_DOTFILE_SRC}"
  create_var_www_input "${TEST_DOTFILE_SRC}"
  ln -s "${TEST_DOTFILE_SRC}" "${CONTAINER_WWW_DATA_HOME_DIR}/${TEST_DOTFILE}"
  legacy_bridge_var_www_dotfiles >"${NL_TEST_TMP_DIR}/keep.log" 2>&1
  [ -L "${CONTAINER_WWW_DATA_HOME_DIR}/${TEST_DOTFILE}" ] \
    || fail_test "expected the valid bridge link to survive, actual: removed"
  case "$(cat "${NL_TEST_TMP_DIR}/keep.log")" in
    *"Removing stale bridge link"*) fail_test "expected no stale-link notice for a valid link, actual log: '$(cat "${NL_TEST_TMP_DIR}/keep.log")'" ;;
  esac
}

@test "non-dot entries of /var/www are not bridged" {
  # The globs only match dotfiles (.[!.]* and ..?*) — the web root itself
  # must never be linked into the home.
  legacy_bridge_var_www_dotfiles
  [ ! -e "${CONTAINER_WWW_DATA_HOME_DIR}/html" ] \
    || fail_test "expected /var/www/html not to be bridged, actual: present in the home"
}

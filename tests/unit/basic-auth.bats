# shellcheck shell=bash disable=SC1091,SC2030,SC2031,SC2016
# (why: the subject is sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031); the apr1 pattern and the realm fixtures are literals on purpose (SC2016).)
# tests/unit/basic-auth.bats
# Subject: src/_common/v1/container/entrypoint/util.d/basic-auth.sh
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The value validation of the basic auth helpers (docs/common.md › "Basic
# Authentication"): the value format is "username clear-password" — the first
# space separates the two, so passwords may contain spaces — and a malformed
# value must abort loudly, so a typo can never silently disable the
# protection. The collection order is deterministic so callers can consume it
# with mapfile, the realm validation guards the generated NGINX directive,
# and the ownership scan mirrors how NGINX itself finds duplicate
# auth_basic directives (docs/common.md › "Custom snippets and ownership").

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/util.d/basic-auth.sh ]; then
    skip "subject not in image: /container/entrypoint/util.d/basic-auth.sh"
  fi
  # State that a function writes goes into a temporary directory that
  # setup() creates and teardown() removes: the htpasswd file and the
  # snippet files live here.
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-basic-auth-XXXXXX)"
  export NL_TEST_TMP_DIR
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/util.d/basic-auth.sh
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

@test "collect_basic_auth_credentials prints the unprefixed variable first, then the numbered ones" {
  export NGINX_BASIC_AUTH="user1 pass1"
  export NGINX_BASIC_AUTH_1="user2 pass2"
  export NGINX_BASIC_AUTH_2="user3 pass3"
  mapfile -t credentials < <(collect_basic_auth_credentials "NGINX_BASIC_AUTH")
  [ "${#credentials[@]}" = "3" ] || fail_test "expected: 3 credentials, actual: ${#credentials[@]} (${credentials[*]})"
  [ "${credentials[0]}" = "user1 pass1" ] || fail_test "expected: 'user1 pass1' first, actual: '${credentials[0]}'"
  [ "${credentials[1]}" = "user2 pass2" ] || fail_test "expected: 'user2 pass2' second, actual: '${credentials[1]}'"
  [ "${credentials[2]}" = "user3 pass3" ] || fail_test "expected: 'user3 pass3' third, actual: '${credentials[2]}'"
}

@test "collect_basic_auth_credentials ignores realm and file companions and unrelated suffixes" {
  # <PREFIX>_REALM / _FILE / _DIR are not credentials and stay exported on
  # purpose (docs/common.md › "The credentials never leave the entrypoint").
  export NGINX_BASIC_AUTH="user1 pass1"
  export NGINX_BASIC_AUTH_REALM="Restricted"
  export NGINX_BASIC_AUTH_FILE="/tmp/external.htpasswd"
  export NGINX_BASIC_AUTH_USERS="user9 pass9"
  mapfile -t credentials < <(collect_basic_auth_credentials "NGINX_BASIC_AUTH")
  [ "${#credentials[@]}" = "1" ] || fail_test "expected: 1 credential, actual: ${#credentials[@]} (${credentials[*]})"
  [ "${credentials[0]}" = "user1 pass1" ] || fail_test "expected: 'user1 pass1', actual: '${credentials[0]}'"
}

@test "collect_basic_auth_credentials skips empty values" {
  # An accidentally empty variable must not abort the container (source).
  export NGINX_BASIC_AUTH=""
  export NGINX_BASIC_AUTH_1="user2 pass2"
  mapfile -t credentials < <(collect_basic_auth_credentials "NGINX_BASIC_AUTH")
  [ "${#credentials[@]}" = "1" ] || fail_test "expected: 1 credential, actual: ${#credentials[@]} (${credentials[*]})"
  [ "${credentials[0]}" = "user2 pass2" ] || fail_test "expected: 'user2 pass2', actual: '${credentials[0]}'"
}

@test "collect_basic_auth_credentials works for the PROXY_<KEY> scheme" {
  export PROXY_API_BASIC_AUTH="puser ppass"
  export PROXY_API_BASIC_AUTH_2="puser2 ppass2"
  export PROXY_API_BASIC_AUTH_REALM="API"
  mapfile -t credentials < <(collect_basic_auth_credentials "PROXY_API_BASIC_AUTH")
  [ "${#credentials[@]}" = "2" ] || fail_test "expected: 2 credentials, actual: ${#credentials[@]} (${credentials[*]})"
  [ "${credentials[0]}" = "puser ppass" ] || fail_test "expected: 'puser ppass', actual: '${credentials[0]}'"
  [ "${credentials[1]}" = "puser2 ppass2" ] || fail_test "expected: 'puser2 ppass2', actual: '${credentials[1]}'"
}

@test "register_basic_auth_credential_vars registers exactly the credential variable names" {
  # The registry keeps the credentials out of the container-vars.sh snapshot
  # and the exec'd process tree (docs/common.md › "The credentials never
  # leave the entrypoint"); the _REALM/_FILE companions are not credentials.
  entrypoint_only_vars_registry=()
  export NGINX_BASIC_AUTH="user1 pass1"
  export NGINX_BASIC_AUTH_1="user2 pass2"
  export NGINX_BASIC_AUTH_REALM="Restricted"
  export PROXY_API_BASIC_AUTH="puser ppass"
  register_basic_auth_credential_vars
  [ "${#entrypoint_only_vars_registry[@]}" = "3" ] || fail_test "expected: 3 registered names, actual: ${#entrypoint_only_vars_registry[@]} (${entrypoint_only_vars_registry[*]})"
  case " ${entrypoint_only_vars_registry[*]} " in
    *" NGINX_BASIC_AUTH "*) ;;
    *) fail_test "expected NGINX_BASIC_AUTH in the registry, actual: '${entrypoint_only_vars_registry[*]}'" ;;
  esac
  case " ${entrypoint_only_vars_registry[*]} " in
    *" PROXY_API_BASIC_AUTH "*) ;;
    *) fail_test "expected PROXY_API_BASIC_AUTH in the registry, actual: '${entrypoint_only_vars_registry[*]}'" ;;
  esac
  case " ${entrypoint_only_vars_registry[*]} " in
    *" NGINX_BASIC_AUTH_REALM"*) fail_test "expected no realm companion in the registry, actual: '${entrypoint_only_vars_registry[*]}'" ;;
  esac
}

@test "register_basic_auth_credential_vars is idempotent" {
  # All consumers compare the registry by exact name, so a duplicate entry
  # would only make the steps repeat their work (source).
  entrypoint_only_vars_registry=()
  export NGINX_BASIC_AUTH="user1 pass1"
  register_basic_auth_credential_vars
  register_basic_auth_credential_vars
  [ "${#entrypoint_only_vars_registry[@]}" = "1" ] || fail_test "expected: 1 registered name after two passes, actual: ${#entrypoint_only_vars_registry[@]} (${entrypoint_only_vars_registry[*]})"
}

@test "snippet_manages_basic_auth takes ownership for a top-level auth_basic directive" {
  # docs/common.md › "Custom snippets and ownership", row 2/3: a snippet
  # declares auth when it carries an auth_basic directive — enabled or
  # "off" — at brace depth 0.
  printf 'server {\n    listen 80;\n}\nauth_basic "Restricted";\n' > "${NL_TEST_TMP_DIR}/owning.conf"
  printf 'server {\n    listen 80;\n}\nauth_basic off;\n' > "${NL_TEST_TMP_DIR}/off.conf"
  run snippet_manages_basic_auth "${NL_TEST_TMP_DIR}/owning.conf"
  [ "${status}" = "0" ] || fail_test "expected status: 0 (owns), actual: ${status} (enabled directive)"
  run snippet_manages_basic_auth "${NL_TEST_TMP_DIR}/off.conf"
  [ "${status}" = "0" ] || fail_test "expected status: 0 (owns), actual: ${status} (auth_basic off)"
}

@test "snippet_manages_basic_auth does not take ownership for a nested directive" {
  # docs/common.md › "Custom snippets and ownership", row 4: auth_basic
  # nested inside a location block only changes that location.
  printf 'server {\n    location /admin {\n        auth_basic "Restricted";\n    }\n}\n' > "${NL_TEST_TMP_DIR}/nested.conf"
  run snippet_manages_basic_auth "${NL_TEST_TMP_DIR}/nested.conf"
  [ "${status}" = "1" ] || fail_test "expected status: 1 (does not own), actual: ${status}"
}

@test "snippet_manages_basic_auth does not take ownership for names that only contain the directive" {
  # auth_basic_user_file must not match (the directive name must be followed
  # by whitespace), a comment is stripped, and my_auth_basic is not the
  # directive (left boundary).
  printf 'auth_basic_user_file /etc/nginx/htpasswd;\n' > "${NL_TEST_TMP_DIR}/userfile.conf"
  printf '# auth_basic "Restricted";\n' > "${NL_TEST_TMP_DIR}/comment.conf"
  printf 'my_auth_basic off;\n' > "${NL_TEST_TMP_DIR}/prefix.conf"
  run snippet_manages_basic_auth "${NL_TEST_TMP_DIR}/userfile.conf"
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status} (auth_basic_user_file)"
  run snippet_manages_basic_auth "${NL_TEST_TMP_DIR}/comment.conf"
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status} (commented directive)"
  run snippet_manages_basic_auth "${NL_TEST_TMP_DIR}/prefix.conf"
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status} (my_auth_basic)"
}

@test "snippet_manages_basic_auth scans every given file" {
  # The generated directives are suppressed when ANY of the snippets of the
  # include context manages auth.
  printf 'server {\n    listen 80;\n}\n' > "${NL_TEST_TMP_DIR}/plain.conf"
  printf 'auth_basic "Restricted";\n' > "${NL_TEST_TMP_DIR}/owner.conf"
  run snippet_manages_basic_auth "${NL_TEST_TMP_DIR}/plain.conf" "${NL_TEST_TMP_DIR}/owner.conf"
  [ "${status}" = "0" ] || fail_test "expected status: 0 (second file owns), actual: ${status}"
}

@test "snippet_manages_basic_auth treats a missing file as not owning" {
  # An unmatched glob stays a literal path and counts as no snippet managing
  # auth (source).
  run snippet_manages_basic_auth "${NL_TEST_TMP_DIR}/does-not-exist.conf"
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
}

@test "write_basic_auth_file writes an apr1 password file with the documented mode" {
  # docs/common.md › "Basic Authentication": the passwords are hashed with
  # openssl passwd -apr1; the file is world-readable so NGINX workers can
  # read it at request time even after a PUID/PGID rewrite of their group.
  out_file="${NL_TEST_TMP_DIR}/default.htpasswd"
  run write_basic_auth_file "${out_file}" "user1 pass1"
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  grep -qE '^user1:\$apr1\$[./A-Za-z0-9]{8}\$[./A-Za-z0-9]{22}$' "${out_file}" \
    || fail_test "expected an apr1 hash line for user1, actual file content: '$(cat "${out_file}")'"
  mode="$(stat -c '%a' "${out_file}")"
  [ "${mode}" = "644" ] || fail_test "expected file mode: 644, actual: ${mode}"
}

@test "write_basic_auth_file keeps everything after the first space in the password" {
  # The FIRST space separates username and password, so passwords may
  # contain spaces (docs/common.md › "Basic Authentication").
  out_file="${NL_TEST_TMP_DIR}/spaces.htpasswd"
  run write_basic_auth_file "${out_file}" "user1 two word password"
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  line="$(cut -d':' -f1 "${out_file}")"
  [ "${line}" = "user1" ] || fail_test "expected the username 'user1', actual: '${line}'"
  [ "$(grep -c ':' "${out_file}")" = "1" ] || fail_test "expected exactly one credential line, actual: '$(cat "${out_file}")'"
}

@test "write_basic_auth_file writes one line per credential" {
  out_file="${NL_TEST_TMP_DIR}/multi.htpasswd"
  run write_basic_auth_file "${out_file}" "user1 pass1" "user2 pass2"
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  [ "$(grep -c ':' "${out_file}")" = "2" ] || fail_test "expected: 2 credential lines, actual: '$(cat "${out_file}")'"
}

@test "write_basic_auth_file rejects a credential without a separating space" {
  run write_basic_auth_file "${NL_TEST_TMP_DIR}/bad.htpasswd" "usernopassword"
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"Malformed basic auth credential"*) ;;
    *) fail_test "expected the malformed-credential error, actual output: '${output}'" ;;
  esac
}

@test "write_basic_auth_file rejects an empty username and a colon in the username" {
  # ':' is the htpasswd field separator; an empty username matches nothing.
  run write_basic_auth_file "${NL_TEST_TMP_DIR}/bad1.htpasswd" " pass1"
  [ "${status}" = "1" ] || fail_test "expected status: 1 for an empty username, actual: ${status}"
  run write_basic_auth_file "${NL_TEST_TMP_DIR}/bad2.htpasswd" "user:name pass1"
  [ "${status}" = "1" ] || fail_test "expected status: 1 for a colon in the username, actual: ${status}"
  case "${output}" in
    *"Malformed basic auth credential"*) ;;
    *) fail_test "expected the malformed-credential error, actual output: '${output}'" ;;
  esac
}

@test "write_basic_auth_file rejects an empty password and passwords with tabs or line breaks" {
  # Tabs or line breaks would corrupt the one-credential-per-line format
  # (source).
  run write_basic_auth_file "${NL_TEST_TMP_DIR}/bad3.htpasswd" "user1 "
  [ "${status}" = "1" ] || fail_test "expected status: 1 for an empty password, actual: ${status}"
  run write_basic_auth_file "${NL_TEST_TMP_DIR}/bad4.htpasswd" "user1 pass$(printf '\t')word"
  [ "${status}" = "1" ] || fail_test "expected status: 1 for a tab in the password, actual: ${status}"
  case "${output}" in
    *"must not contain tabs or line breaks"*) ;;
    *) fail_test "expected the tab/line-break error, actual output: '${output}'" ;;
  esac
}

@test "write_basic_auth_file rejects a password longer than 256 characters" {
  # openssl passwd -apr1 silently truncates after 256 characters — the
  # stored hash would not match the intended password
  # (docs/common.md › "Basic Authentication" hard limits).
  long_password="$(printf 'a%.0s' $(seq 1 257))"
  run write_basic_auth_file "${NL_TEST_TMP_DIR}/long.htpasswd" "user1 ${long_password}"
  [ "${status}" = "1" ] || fail_test "expected status: 1 for a 257-character password, actual: ${status}"
  case "${output}" in
    *"256 characters"*) ;;
    *) fail_test "expected the truncation error, actual output: '${output}'" ;;
  esac
}

@test "write_basic_auth_file logs the password length, never the password" {
  out_file="${NL_TEST_TMP_DIR}/log.htpasswd"
  run write_basic_auth_file "${out_file}" "user1 clear-secret-pass"
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  case "${output}" in
    *"password: 17 characters"*) ;;
    *) fail_test "expected the password length in the log, actual output: '${output}'" ;;
  esac
  case "${output}" in
    *"clear-secret-pass"*) fail_test "expected no clear password in the log, actual output: '${output}'" ;;
  esac
}

@test "build_basic_auth_directives renders the directive pair" {
  out="$(build_basic_auth_directives "Restricted" "${NL_TEST_TMP_DIR}/default.htpasswd")"
  [ "${out}" = "auth_basic \"Restricted\"; auth_basic_user_file ${NL_TEST_TMP_DIR}/default.htpasswd;" ] \
    || fail_test "expected: 'auth_basic \"Restricted\"; auth_basic_user_file ...;', actual: '${out}'"
}

@test "build_basic_auth_directives rejects realms that would corrupt the NGINX configuration" {
  # docs/common.md › "Basic Authentication" hard limits: a trailing
  # backslash escapes the closing quote; double quotes, dollar signs, tabs
  # and line breaks are rejected as well.
  run build_basic_auth_directives "Trailing\\" "${NL_TEST_TMP_DIR}/f"
  [ "${status}" = "1" ] || fail_test "expected status: 1 for a trailing backslash, actual: ${status}"
  run build_basic_auth_directives 'Quo"te' "${NL_TEST_TMP_DIR}/f"
  [ "${status}" = "1" ] || fail_test "expected status: 1 for a double quote, actual: ${status}"
  run build_basic_auth_directives 'Dollar$sign' "${NL_TEST_TMP_DIR}/f"
  [ "${status}" = "1" ] || fail_test "expected status: 1 for a dollar sign, actual: ${status}"
  run build_basic_auth_directives "$(printf 'Tab\tRealm')" "${NL_TEST_TMP_DIR}/f"
  [ "${status}" = "1" ] || fail_test "expected status: 1 for a tab, actual: ${status}"
  run build_basic_auth_directives "$(printf 'Line\nBreak')" "${NL_TEST_TMP_DIR}/f"
  [ "${status}" = "1" ] || fail_test "expected status: 1 for a line break, actual: ${status}"
  case "${output}" in
    *"Invalid basic auth realm"*) ;;
    *) fail_test "expected the invalid-realm error, actual output: '${output}'" ;;
  esac
}

@test "build_basic_auth_directives accepts a backslash inside the realm" {
  # Only a TRAILING backslash escapes the closing quote (source).
  run build_basic_auth_directives 'Re\alm' "${NL_TEST_TMP_DIR}/f"
  [ "${status}" = "0" ] || fail_test "expected status: 0 for a backslash inside the realm, actual: ${status} — output: ${output}"
}

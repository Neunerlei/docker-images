# shellcheck shell=bash disable=SC1091,SC2030,SC2031
# (why: the subject is sourced from inside the image, not the checkout (SC1091); every @test is an isolated shell by design (SC2030/SC2031).)
# tests/unit/mask-var.bats
# Subject: src/_common/v1/container/entrypoint/util.d/mask-var.sh
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# mask_var backs the boot log's variable dump (docs/contributing.md ›
# "Environment Variable Management System"): a value whose NAME contains a
# secret marker must never reach the log — not even as a first/last
# two-character preview, because a short value leaves few candidates and a
# preview confirms the exact length of long secrets. The markers are matched
# as substrings of the name, so composite names (NGINX_KEY_PATH, APP_SALT)
# are masked too.

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/util.d/mask-var.sh ]; then
    skip "subject not in image: /container/entrypoint/util.d/mask-var.sh"
  fi
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/util.d/mask-var.sh
}

# This bats-core build ships no assertion library: a failing assertion is a
# command that returns non-zero, and bats renders its TAP failure block from
# whatever that command printed to stderr. The helpers below print
# "expected / actual" first, so every failure message names both values.
fail_test() {
  printf '%s\n' "${1:-assertion failed}" >&2
  return 1
}

@test "mask_var masks every documented secret marker in the name" {
  # One example per marker of the regex in mask-var.sh: TOKEN, KEY, PRIVATE,
  # SECRET, PASS, AUTH, CREDENTIAL, SALT.
  while IFS= read -r name; do
    out="$(mask_var "${name}" "s3cret-value")"
    [ "${out}" = "**** [masked]" ] || fail_test "expected: '**** [masked]', actual: '${out}' (${name})"
  done <<'LIST'
MY_TOKEN
NGINX_KEY_PATH
SSL_PRIVATE_KEY
APP_SECRET
DATABASE_PASS
PROXY_API_BASIC_AUTH
VAULT_CREDENTIAL
APP_SALT
LIST
}

@test "mask_var passes a value with a non-secret name through unchanged" {
  while IFS= read -r name; do
    out="$(mask_var "${name}" "plain-value")"
    [ "${out}" = "plain-value" ] || fail_test "expected: 'plain-value', actual: '${out}' (${name})"
  done <<'LIST'
MAX_UPLOAD_SIZE
NGINX_RESOLVER
DOCKER_PROJECT_HOST
LIST
}

@test "mask_var masks the whole value, not a preview of it" {
  out="$(mask_var "NGINX_KEY_PATH" "/etc/ssl/certs/custom/key.pem")"
  [ "${out}" = "**** [masked]" ] || fail_test "expected: '**** [masked]', actual: '${out}' (no path preview may leak)"
}

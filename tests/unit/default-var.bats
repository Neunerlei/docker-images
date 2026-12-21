# shellcheck shell=bash disable=SC1091,SC2030,SC2031
# (why: the subject is sourced from inside the image, not the checkout (SC1091); every @test is an isolated shell by design (SC2030/SC2031).)
# tests/unit/default-var.bats
# Subject: src/_common/v1/container/entrypoint/util.d/default-var.sh
# Runs inside the throwaway image; the entrypoint is bypassed.

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/util.d/default-var.sh ]; then
    skip "subject not in image: /container/entrypoint/util.d/default-var.sh"
  fi
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/util.d/default-var.sh
}

@test "default_var sets and exports a missing variable" {
  unset MAX_UPLOAD_SIZE
  default_var MAX_UPLOAD_SIZE "100M"
  [ "${MAX_UPLOAD_SIZE}" = "100M" ]
}

@test "default_var records what it set and recomputes it" {
  unset MAX_UPLOAD_SIZE
  default_var MAX_UPLOAD_SIZE "100M"
  default_var MAX_UPLOAD_SIZE "200M"
  [ "${MAX_UPLOAD_SIZE}" = "200M" ]
}

@test "default_var never overwrites a user-set value" {
  export MAX_UPLOAD_SIZE=500M
  default_var MAX_UPLOAD_SIZE "100M"
  [ "${MAX_UPLOAD_SIZE}" = "500M" ]
}

@test "default_var treats a value equal to its default as not set" {
  unset NGINX_CLIENT_MAX_BODY_SIZE
  default_var NGINX_CLIENT_MAX_BODY_SIZE "100M"
  default_var NGINX_CLIENT_MAX_BODY_SIZE "500M"
  [ "${NGINX_CLIENT_MAX_BODY_SIZE}" = "500M" ]
}

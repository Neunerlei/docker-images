# shellcheck shell=bash disable=SC1091,SC2030,SC2031
# (why: the subject is sourced from inside the image, not the checkout (SC1091); every @test is an isolated shell by design (SC2030/SC2031).)
# tests/unit/validate-worker-lifetime.bats
# Subject: src/_common/v1/container/entrypoint/util.d/validate-worker-lifetime.sh
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# validate_worker_lifetime_vars is the one shared shape check for the worker
# lifetime recycling knobs (<RUNTIME>_WORKER_MAX_LIFETIME / _JITTER) of every
# runtime with a worker mode (docs/common.md › "Worker lifetime recycling").
# The 9-digit cap is a contract, not style: bin/limit-worker-lifetime
# computes (lifetime + draw) * 60 in bash arithmetic, which silently
# overflows beyond 9 digits. A budget without worker mode does nothing and
# must say so instead of failing, so one shared env file can carry the
# setting to the worker container of a stack.

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/util.d/validate-worker-lifetime.sh ]; then
    skip "subject not in image: /container/entrypoint/util.d/validate-worker-lifetime.sh"
  fi
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/util.d/validate-worker-lifetime.sh
}

# This bats-core build ships no assertion library: a failing assertion is a
# command that returns non-zero, and bats renders its TAP failure block from
# whatever that command printed to stderr. The helpers below print
# "expected / actual" first, so every failure message names both values.
fail_test() {
  printf '%s\n' "${1:-assertion failed}" >&2
  return 1
}

@test "validate_worker_lifetime_vars accepts 0 and the 9-digit maximum" {
  # 0 is the documented off-switch ("0 keeps the wrapper in its exec
  # pass-through"); 999999999 is the largest value bash arithmetic can carry.
  export NODE_WORKER_MAX_LIFETIME=0 NODE_WORKER_MAX_LIFETIME_JITTER=999999999
  run validate_worker_lifetime_vars NODE
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  [ "${output}" = "" ] || fail_test "expected no output, actual: '${output}' (no INFO without a nonzero budget outside worker mode)"
}

@test "validate_worker_lifetime_vars rejects values outside the plain-integer shape" {
  # Leading zeros, more than 9 digits, exponent notation, signs and words
  # all break the bash arithmetic the wrapper does later.
  while IFS= read -r value; do
    export NODE_WORKER_MAX_LIFETIME="${value}"
    run validate_worker_lifetime_vars NODE
    [ "${status}" = "1" ] || fail_test "expected status: 1 for lifetime '${value}', actual: ${status}"
    case "${output}" in
      *"must be a plain integer without leading zeros"*) ;;
      *) fail_test "expected the shape message for lifetime '${value}', actual output: '${output}'" ;;
    esac
    case "${output}" in
      *"NODE_WORKER_MAX_LIFETIME"*) ;;
      *) fail_test "expected the variable name in the error for lifetime '${value}', actual output: '${output}'" ;;
    esac
  done <<'LIST'
007
1234567890
1e3
-1
abc
LIST
}

@test "validate_worker_lifetime_vars rejects an unset variable" {
  # image_env_validate runs on the final values, where the pipeline has
  # already defaulted the knobs; an unset knob reaches validation only when
  # the pipeline was bypassed — rejecting it loudly is the safe answer.
  unset NODE_WORKER_MAX_LIFETIME NODE_WORKER_MAX_LIFETIME_JITTER
  run validate_worker_lifetime_vars NODE
  [ "${status}" = "1" ] || fail_test "expected status: 1 for an unset lifetime, actual: ${status}"
  case "${output}" in
    *"NODE_WORKER_MAX_LIFETIME"*) ;;
    *) fail_test "expected the variable name in the error, actual output: '${output}'" ;;
  esac
}

@test "validate_worker_lifetime_vars rejects a bad jitter value and names the jitter variable" {
  # The lifetime must be valid first, or the error would name the wrong
  # variable (the loop validates both in order).
  export NODE_WORKER_MAX_LIFETIME=0 NODE_WORKER_MAX_LIFETIME_JITTER=007
  run validate_worker_lifetime_vars NODE
  [ "${status}" = "1" ] || fail_test "expected status: 1 for jitter '007', actual: ${status}"
  case "${output}" in
    *"NODE_WORKER_MAX_LIFETIME_JITTER"*) ;;
    *) fail_test "expected the jitter variable name in the error, actual output: '${output}'" ;;
  esac
}

@test "validate_worker_lifetime_vars names the runtime's own variables" {
  # The message must name the variable the user actually set — the helper is
  # shared, the prefix is per runtime.
  export PYTHON_WORKER_MAX_LIFETIME=abc
  run validate_worker_lifetime_vars PYTHON
  [ "${status}" = "1" ] || fail_test "expected status: 1 for PYTHON lifetime 'abc', actual: ${status}"
  case "${output}" in
    *"PYTHON_WORKER_MAX_LIFETIME"*) ;;
    *) fail_test "expected the PYTHON variable name in the error, actual output: '${output}'" ;;
  esac
}

@test "a budget outside worker mode prints an INFO and exits successfully" {
  # One shared env file may carry the setting to the worker container of a
  # stack while the web container reads it as inert (source header).
  export NODE_WORKER_MAX_LIFETIME=30 NODE_WORKER_MAX_LIFETIME_JITTER=5
  export CONTAINER_MODE="web"
  run validate_worker_lifetime_vars NODE
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  case "${output}" in
    *"only applies in worker mode"*) ;;
    *) fail_test "expected the inert-budget INFO, actual output: '${output}'" ;;
  esac
}

@test "worker mode with a budget prints no INFO" {
  export NODE_WORKER_MAX_LIFETIME=30 NODE_WORKER_MAX_LIFETIME_JITTER=0
  export CONTAINER_MODE="worker"
  run validate_worker_lifetime_vars NODE
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  case "${output}" in
    *"only applies in worker mode"*) fail_test "expected no INFO in worker mode, actual output: '${output}'" ;;
  esac
}

@test "a zero budget outside worker mode prints no INFO" {
  # 0 is the documented off-switch, not an accidentally set budget.
  export NODE_WORKER_MAX_LIFETIME=0 NODE_WORKER_MAX_LIFETIME_JITTER=0
  export CONTAINER_MODE="web"
  run validate_worker_lifetime_vars NODE
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status} — output: ${output}"
  [ "${output}" = "" ] || fail_test "expected no output for the 0 budget, actual: '${output}'"
}

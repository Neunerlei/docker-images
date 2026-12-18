#!/usr/bin/env bats
# Tier 3 — worker-lifetime-invalid: PYTHON_WORKER_MAX_LIFETIME=eleven aborts
# the boot with the named error. The golden (Tier 2) pins the exact log bytes;
# this tier pins the CONTRACT (exit 1 + the named variable in the message) so
# a regression stays loud even if the log formatting drifts.
#
# STATIC scenario: the abort happens in step 015, before any command runs —
# the observable is the exit code plus the abort message in the boot log.

load '../../lib/integration-helpers'

setup() {
    # bats runs each test in its own process — reload the static-boot state
    # written by setup_file (exit code, stream dir)
    nl_int_load_state
}

setup_file() {
    # Attached run; the container removes itself (--rm). The command under it
    # is irrelevant — the abort happens before any command could run.
    nl_int_run_static true
}

teardown_file() {
    nl_int_static_teardown
}

@test "the boot exits 1 on the invalid WORKER_MAX_LIFETIME value" {
    [ "${NL_INT_STATIC_EXIT}" -eq 1 ]
}

@test "the abort names the runtime's variable and the expected shape" {
    # Each image aborts on ITS OWN namespaced variable — resolve the prefix
    # from the image under test.
    local prefix
    case "${NL_TEST_IMAGE}" in
        python-nginx) prefix="PYTHON" ;;
        php-nginx)    prefix="PHP" ;;
        node-nginx)   prefix="NODE" ;;
        *)            prefix="PYTHON" ;;
    esac
    grep -q "${prefix}_WORKER_MAX_LIFETIME must be a plain integer" "${NL_INT_STATIC_DIR}/stderr"
    grep -q "got: 'eleven'" "${NL_INT_STATIC_DIR}/stderr"
}

@test "the wrapper never ran: no armed line, no worker process" {
    # The validation fires in the environment pipeline, before any supervisor
    # program exists — a wrapper that armed anyway would mean the validation
    # sits too late in the boot.
    ! grep -q "limit-worker-lifetime" "${NL_INT_STATIC_DIR}/stdout"
}

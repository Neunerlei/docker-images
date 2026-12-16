#!/usr/bin/env bats
# Tier 3 — worker-lifetime-crash: the wrapper in managed mode must NOT
# swallow a child's exit code. The worker exits 7 on every start; supervisor
# retries (3 by default), reaches FATAL, and the crash-on-fatal eventlistener
# shuts the whole container down — a dead worker never hides inside a
# healthy-looking container. The run is ATTACHED (abort-scenario shape):
# everything is observable from the recorded streams.

load '../../lib/integration-helpers'

setup() {
    nl_int_load_state
}

setup_file() {
    # Default CMD: supervisord boots, the worker crashes repeatedly, the
    # eventlistener takes the container down, the attached run returns.
    nl_int_run_static
}

teardown_file() {
    nl_int_static_teardown
}

@test "the wrapper propagated the child's exit code 7 on every retry" {
    # Three rapid failures are supervisor's default before FATAL — each one
    # must be logged with the CHILD's code, never the wrapper's own.
    # supervisord's process-state log lines ("exited: ...") go to STDOUT
    # (nodaemon); only the eventlistener's stderr lands on stderr.
    [ "$(grep -c "exited: app-worker_00 (exit status 7" "${NL_INT_STATIC_DIR}/stdout" 2>/dev/null || true)" -ge 3 ]
}

@test "the child's own marker printed through the wrapper" {
    grep -q "WORKER-CRASH-7" "${NL_INT_STATIC_DIR}/stdout"
}

@test "the crash reached FATAL and took the container down" {
    grep -q "FATAL" "${NL_INT_STATIC_DIR}/stderr"
    grep -q "supervisor-crash-on-fatal" "${NL_INT_STATIC_DIR}/stderr"
}

@test "the container exited before the harness timeout (no zombie container)" {
    # The attached run returned — supervisord was shut down by the
    # eventlistener's `supervisorctl shutdown`. Exit code 124 would mean the
    # 300s harness timeout had to kill the run: a container that survives a
    # FATAL worker. The code itself is supervisord's, not part of the
    # contract under test.
    [ "${NL_INT_STATIC_EXIT}" -ne 124 ]
}

#!/usr/bin/env bats
# Tier 3 — worker-lifetime-sigkill: the recycle hits a child that ignores
# SIGTERM → the wrapper waits the grace period (5s, from
# PYTHON_WORKER_STOP_WAIT_SECS), then SIGKILLs it and exits 0 so supervisor
# restarts a fresh worker anyway.

load '../../lib/integration-helpers'

setup() {
    nl_int_load_state
}

setup_file() {
    nl_int_boot
}

teardown_file() {
    nl_int_teardown
}

@test "the recycling line and the grace-expiry SIGKILL line both fired" {
    # Sequence: armed at t=0, recycle TERM at t≈60 (ignored by the child),
    # SIGKILL at t≈65, fresh armed line right after. The grace-expiry line is
    # itself the proof the child was still alive 5s after the TERM — the
    # wrapper only prints it after `kill -0` still found the child.
    # Bounded deadline: the last observable lands ~65s into the run.
    local deadline=$((SECONDS + 110))
    local logs
    while [ "${SECONDS}" -lt "${deadline}" ]; do
        logs="$(docker logs "${NL_INT_CONTAINER}" 2>&1 || true)"
        if printf '%s\n' "${logs}" | grep -q "limit-worker-lifetime] recycling: lifetime budget reached" \
            && printf '%s\n' "${logs}" | grep -q "limit-worker-lifetime] grace period (5s) expired, sending SIGKILL"; then
            return 0
        fi
        sleep 2
    done
    printf '%s\n' "${logs}" >&2
    return 1
}

@test "the SIGKILL'd worker was replaced by a fresh one (second armed line)" {
    local deadline=$((SECONDS + 110))
    while [ "${SECONDS}" -lt "${deadline}" ]; do
        if [ "$(docker logs "${NL_INT_CONTAINER}" 2>&1 \
            | grep -c 'limit-worker-lifetime] armed:')" -ge 2 ]; then
            return 0
        fi
        sleep 2
    done
    return 1
}

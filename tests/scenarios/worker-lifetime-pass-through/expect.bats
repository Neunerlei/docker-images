#!/usr/bin/env bats
# Tier 3 — worker-lifetime-pass-through: an unset budget with an odd
# PYTHON_WORKER_STOP_WAIT_SECS (leading zero). The wrapper must exec past its
# grace validation entirely: the worker boots, runs, and no wrapper process
# exists in the tree.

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

@test "the worker boots and runs despite the leading-zero STOP_WAIT_SECS" {
    # The boot gate already waited for RUNNING — this pins it explicitly: a
    # wrapper that rejected the value would crash-loop the program instead.
    run docker exec "${NL_INT_CONTAINER}" supervisorctl status
    printf '%s\n' "${output}" | grep -q "app-worker:app-worker_00.*RUNNING"
    docker logs "${NL_INT_CONTAINER}" 2>&1 | grep -q "WORKER-PASSTHROUGH-OK"
}

@test "no wrapper process exists — the unset budget is a pure exec pass-through" {
    run --separate-stderr docker exec -i "${NL_INT_CONTAINER}" bash -s <<'SCAN'
for p in /proc/[0-9]*/cmdline; do
    tr '\0' ' ' < "${p}" 2>/dev/null | grep -q 'limit-worker-lifetime' && exit 1
done
exit 0
SCAN
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
}

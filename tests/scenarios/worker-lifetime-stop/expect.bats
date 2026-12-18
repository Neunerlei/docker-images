#!/usr/bin/env bats
# Tier 3 — worker-lifetime-stop: `supervisorctl stop` of a TERM-IGNORING
# managed worker. Supervisor TERMs the wrapper, the wrapper relays, the child
# ignores it, both five-second budgets expire, supervisor SIGKILLs the
# WRAPPER — and the kernel parent-death signal must take child and timer down
# with it. A surviving child here is the memory leak the feature exists to
# prevent, running beside the fresh replacement worker.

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

# True when not a single process of the managed worker tree remains: no
# wrapper, no setpriv, no worker (all three runtimes' stubborn commands share
# the WORKER-STUBBORN marker).
no_survivors() {
    ! docker exec -i "${NL_INT_CONTAINER}" bash -s <<'SCAN'
status=1
for p in /proc/[0-9]*/cmdline; do
    cmd="$(tr '\0' ' ' < "${p}" 2>/dev/null)"
    case "${cmd}" in
        *limit-worker-lifetime*|*WORKER-STUBBORN*|*setpriv*)
            echo "survivor: ${cmd}"
            status=0
            ;;
    esac
done
exit "${status}"
SCAN
}

@test "the managed worker runs before the stop" {
    run docker exec "${NL_INT_CONTAINER}" supervisorctl status
    printf '%s\n' "${output}" | grep -q "app-worker:app-worker_00.*RUNNING"
}

@test "supervisorctl stop takes the stubborn worker down — no orphan, no leftover timer" {
    docker exec "${NL_INT_CONTAINER}" supervisorctl stop 'app-worker:*' >/dev/null

    # stopwaitsecs=5: TERM at t=0, the child ignores it, supervisor SIGKILLs
    # the wrapper at ~t=5. Bounded poll for the fully-clean tree.
    local deadline=$((SECONDS + 30))
    while [ "${SECONDS}" -lt "${deadline}" ]; do
        if no_survivors; then
            # The program must be STOPPED (not FATAL — a TERM-defying child
            # is not a crash): supervisor recorded the expected stop.
            run docker exec "${NL_INT_CONTAINER}" supervisorctl status
            printf '%s\n' "${output}" | grep -q "app-worker:app-worker_00.*STOPPED"
            return 0
        fi
        sleep 1
    done
    return 1
}

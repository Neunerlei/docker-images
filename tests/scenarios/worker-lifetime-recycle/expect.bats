#!/usr/bin/env bats
# Tier 3 — worker-lifetime-recycle: PYTHON_WORKER_MAX_LIFETIME=1 → the
# wrapper recycles the worker after ~60s: recycling log line, TERM to the
# child, exit status 0 (supervisor's autorestart restarts it), NO SIGKILL for
# a TERM-honoring child, and a visible restart gap in the heartbeat file.
#
# Everything is polled with bounded deadlines (repo rule: never fixed sleeps)
# — the budget is 60s, so ~100s covers the recycle on any realistic machine.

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

# All assertions share one deadline clock: the recycle must have happened
# before the tests start asserting, and the helper below polls for it.
wait_for_recycle() {
    local deadline=$((SECONDS + 100))
    while [ "${SECONDS}" -lt "${deadline}" ]; do
        if docker logs "${NL_INT_CONTAINER}" 2>&1 \
            | grep -q "limit-worker-lifetime] recycling: lifetime budget reached"; then
            return 0
        fi
        sleep 2
    done
    return 1
}

@test "the wrapper armed exactly the configured 1-minute budget" {
    # Jitter is 0, so the draw is deterministic — this also pins the draw
    # math (lifetime + 0, never lifetime-1 or lifetime+1).
    docker logs "${NL_INT_CONTAINER}" 2>&1 \
        | grep -q "limit-worker-lifetime] armed: recycling in 1 minutes (lifetime 1, jitter draw 0)"
}

@test "the lifetime budget fired and recycled the worker (supervisor restarted it)" {
    wait_for_recycle
    # The restart: a SECOND armed line means a fresh wrapper booted.
    local deadline=$((SECONDS + 30))
    until [ "$(docker logs "${NL_INT_CONTAINER}" 2>&1 \
        | grep -c 'limit-worker-lifetime] armed:')" -ge 2 ] \
        || [ "${SECONDS}" -ge "${deadline}" ]; do
        sleep 1
    done
    [ "$(docker logs "${NL_INT_CONTAINER}" 2>&1 \
        | grep -c 'limit-worker-lifetime] armed:')" -ge 2 ]
}

@test "the recycling exit was clean: exit status 0, supervisor log records it" {
    wait_for_recycle
    # Exit 0 is the contract: it separates a designed recycle from a crash
    # restart in the supervisor log (a crash keeps its own code — pinned in
    # the worker-lifetime-crash scenario).
    docker logs "${NL_INT_CONTAINER}" 2>&1 \
        | grep -q "exited: app-worker_00 (exit status 0"
}

@test "the recycle TERM reached the child, which exited without a SIGKILL" {
    wait_for_recycle
    docker logs "${NL_INT_CONTAINER}" 2>&1 | grep -q "WORKER-TERM-RECEIVED"
    # A TERM-honoring child must never see the SIGKILL fallback — that path
    # has its own scenario (worker-lifetime-sigkill).
    ! docker logs "${NL_INT_CONTAINER}" 2>&1 | grep -q "sending SIGKILL"
}

@test "the heartbeat file shows the restart: a new process took over" {
    wait_for_recycle
    # Lines are "<pid> <timestamp>" written every second. The PID column is
    # the discriminator: a change means the old worker died and a NEW
    # process resumed appending — the restart the recycling exists for.
    # Timing-based gap thresholds are deliberately avoided: the restart gap
    # (~2s) sits too close to the 1s heartbeat cadence to survive a loaded
    # runner.
    local deadline=$((SECONDS + 30))
    while [ "${SECONDS}" -lt "${deadline}" ]; do
        if docker exec -i "${NL_INT_CONTAINER}" bash -s <<'SCAN'
awk 'NR > 1 && $1 != prev { restarts++ } { prev = $1 } END { exit (restarts >= 1) ? 0 : 1 }' \
    /tmp/nl-worker-heartbeat.log
SCAN
        then
            return 0
        fi
        sleep 2
    done
    return 1
}

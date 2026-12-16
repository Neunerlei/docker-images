#!/usr/bin/env bats
# Tier 3 — worker-lifetime: PYTHON_WORKER_MAX_LIFETIME set → the worker runs
# under bin/limit-worker-lifetime in managed mode, and PROCESS_COUNT=2 with
# jitter arms two DIFFERENT budgets (the de-sync the jitter exists for).
#
# The golden (Tier 2) pins the rendered command line and the armed-line SHAPE
# (totals/draws normalized — they are random per boot by design); this tier
# pins the live mechanism: two wrapper processes, two budgets inside
# lifetime..lifetime+jitter, differing draws.
#
# The final test stops the container: it must run LAST (bats executes tests in
# file order) — everything after it would find a dead container.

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

# Parse the armed-budget totals from the wrapper's log lines. Returns one
# number per "armed: recycling in N minutes" line, in log order.
armed_budgets() {
    docker logs "${NL_INT_CONTAINER}" 2>&1 \
        | sed -n 's/.*limit-worker-lifetime\] armed: recycling in \([0-9][0-9]*\) minutes.*/\1/p'
}

@test "the worker command runs under the wrapper (managed mode)" {
    # Pass-through would exec the command IN PLACE of the wrapper (that is the
    # unset-budget behavior, asserted in the worker-mode scenario). With a
    # budget set, /proc must show two wrapper processes — one per worker proc.
    run --separate-stderr docker exec -i "${NL_INT_CONTAINER}" bash -s <<'SCAN'
count=0
for p in /proc/[0-9]*/cmdline; do
    tr '\0' ' ' < "${p}" 2>/dev/null | grep -q 'limit-worker-lifetime' && count=$((count + 1))
done
echo "${count}"
exit 0
SCAN
    [ "${status}" -eq 0 ]
    [ "${output}" -ge 2 ]
}

@test "the managed worker keeps default SIGINT/SIGQUIT dispositions" {
    # A non-interactive bash starts background jobs with SIGINT and SIGQUIT
    # ignored — and an inherited ignore cannot be reset. Without the wrapper's
    # `set -m` + trap-reset exec chain, a managed worker would silently lose
    # its SIGINT (Python: KeyboardInterrupt; Node keeps its own SIGINT
    # handling only when the disposition is default) and SIGQUIT. Read the
    # worker processes' kernel SigIgn mask: neither bit 2 (SIGINT) nor bit 3
    # (SIGQUIT) may be set.
    # The process match: the comm filter SKIPS SHELLS, positively rather than
    # by runtime name — the WRAPPER processes carry the worker command in
    # their own cmdline (and supervisor's spawn leaves SIGQUIT ignored on
    # them — pre-existing, irrelevant), while the runtime comms are not
    # stable names to enumerate (node ≥ 20 renames its main thread's comm to
    # "MainThread", python's env-wrapped CLI is "_python", php's is "php").
    run --separate-stderr docker exec -i "${NL_INT_CONTAINER}" bash -s <<'SCAN'
seen=0
for p in /proc/[0-9]*/cmdline; do
    pid="${p#/proc/}"; pid="${pid%/cmdline}"
    comm="$(cat "/proc/${pid}/comm" 2>/dev/null)" || continue
    case "${comm}" in *bash*|*sh*) continue ;; esac
    tr '\0' ' ' < "${p}" 2>/dev/null | grep -q 'WORKER-TERM-RECEIVED' || continue
    sigign="$(awk '/^SigIgn/{print $2}' "/proc/${pid}/status" 2>/dev/null)"
    [ -n "${sigign}" ] || continue
    mask=$(( 16#${sigign} ))
    if [ $(( mask & 6 )) -ne 0 ]; then
        echo "worker pid ${pid} has SIGINT/SIGQUIT ignored (SigIgn=${sigign})"
        exit 1
    fi
    seen=$(( seen + 1 ))
done
[ "${seen}" -ge 1 ]
exit $?
SCAN
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
}

@test "both worker processes armed a budget within lifetime..lifetime+jitter" {
    local -a budgets
    mapfile -t budgets <<< "$(armed_budgets)"
    [ "${#budgets[@]}" -eq 2 ]
    for budget in "${budgets[@]}"; do
        [ "${budget}" -ge 1440 ]
        [ "${budget}" -le 2040 ]
    done
}

@test "the jitter de-syncs the two processes: their budgets differ" {
    # Two independent uniform draws in 0..600 CAN collide (1 in 601) — the
    # assert would flake. Instead of tolerating it, re-draw: a supervisorctl
    # restart boots fresh wrappers with fresh draws. After three rounds the
    # collision odds are (1/601)^3 — deterministic for every practical purpose.
    local -a budgets
    local last second_last
    local attempt
    for attempt in 1 2 3; do
        mapfile -t budgets <<< "$(armed_budgets)"
        last="${budgets[$(( ${#budgets[@]} - 1 ))]}"
        second_last="${budgets[$(( ${#budgets[@]} - 2 ))]}"
        # The restart appended new armed lines — the two most recent are the
        # live pair.
        if [ -n "${last}" ] && [ "${last}" != "${second_last}" ]; then
            return 0
        fi
        # Re-draw by restarting the whole worker group (the supervisorctl
        # name is group-qualified: "app-worker:*", not the bare program name).
        docker exec "${NL_INT_CONTAINER}" \
            supervisorctl restart 'app-worker:*' >/dev/null
        # Give the wrappers a moment to arm and log before re-parsing.
        local deadline=$((SECONDS + 15))
        until [ "$(armed_budgets | wc -l)" -ge $((2 + attempt * 2)) ] \
            || [ "${SECONDS}" -ge "${deadline}" ]; do
            sleep 0.3
        done
    done
    mapfile -t budgets <<< "$(armed_budgets)"
    last="${budgets[$(( ${#budgets[@]} - 1 ))]}"
    second_last="${budgets[$(( ${#budgets[@]} - 2 ))]}"
    [ -n "${last}" ]
    [ "${last}" != "${second_last}" ]
}

@test "docker stop is relayed to the children and completes quickly (run LAST)" {
    # The stop path: Docker TERM's PID 1 (supervisord) → supervisor TERM's
    # the wrappers → the wrappers relay to the children → the children print
    # the marker and exit → supervisor shuts down. If the relay broke, the
    # child would never see the TERM (no marker), and the stop would drag on
    # until Docker's SIGKILL. -t 12 puts a hard bound on the worst case; a
    # working relay finishes far below it.
    local start elapsed
    start=$(date +%s)
    docker stop -t 12 "${NL_INT_CONTAINER}" >/dev/null
    elapsed=$(( $(date +%s) - start ))
    [ "${elapsed}" -lt 10 ]
    docker logs "${NL_INT_CONTAINER}" 2>&1 | grep -q "WORKER-TERM-RECEIVED"
}

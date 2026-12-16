#!/usr/bin/env bats
# Tier 3 — worker-mode: the credential variables of a shared .env never reach
# the exec'd process tree (docs/common.md, "The credentials never leave the
# entrypoint").
#
# Worker mode is the leak case that motivated the name-pattern credential
# registry: a shared env file between the web and the worker container of one
# stack delivers NGINX_BASIC_AUTH / PROXY_<KEY>_BASIC_AUTH to a container
# whose mode NEVER reads them (no nginx feature runs here, and PROXY_GHOST_*
# has no matching PROXY_GHOST_CONTAINER service). Usage-based registration
# would see nothing to register; the pattern-based registration (steps 050 +
# 090) must keep the credentials out of the snapshot AND the environment.
#
# The golden (Tier 2) pins the snapshot's visible side (credentials absent
# from vars.sh, _REALM present, the "Not exporting variable" boot-log lines);
# THIS tier pins the live absence in PID 1's kernel environment.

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

# The leak contract is image-independent (the registry lives in the shared
# entrypoint), so one image pins it and the others skip — the same convention
# as basic-auth-global's php-only health-location tests.
image_is_php() { [ "${NL_TEST_IMAGE}" == "php-nginx" ]; }

@test "PID 1 (supervisord) boots without the shared-.env credentials (php-nginx)" {
    # PID 1 IS the entrypoint's final exec: step 100 unsets every registered
    # credential name right before it. Read from /proc/1/environ — the
    # kernel's view of what PID 1 actually received. This is the regression
    # pin for the worker-mode leak: without the pattern registration nothing
    # in worker mode ever READS these variables, the registry would stay
    # empty, and the credentials would flow straight into this environment.
    image_is_php || skip "asserted on one image; the registry is shared entrypoint code"
    run --separate-stderr docker exec -i "${NL_INT_CONTAINER}" bash -s <<'SCAN'
tr '\0' '\n' < /proc/1/environ | grep -E '^(NGINX_BASIC_AUTH(_[0-9]+)?|PROXY_[A-Za-z0-9_]+_BASIC_AUTH(_[0-9]+)?)=' && exit 1
exit 0
SCAN
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
}

@test "the env file actually reached the container: _REALM is in PID 1's environment (php-nginx)" {
    # Positive control for the absence test above: the same env file delivers
    # NGINX_BASIC_AUTH_REALM, which is no credential and stays in the
    # environment on purpose. Without this control a broken env delivery
    # would make the absence tests pass vacuously.
    image_is_php || skip "asserted on one image"
    run docker exec "${NL_INT_CONTAINER}" bash -c \
        "tr '\0' '\n' < /proc/1/environ | grep -c '^NGINX_BASIC_AUTH_REALM='"
    [ "${output}" -ge 1 ]
}

@test "no process in the container carries a credential — the worker included (php-nginx)" {
    # The worker command (`gosu www-data php …`) inherits supervisord's
    # environment; scanning every /proc/<pid>/environ keeps the assertion
    # independent of the process tree shape.
    # The scan SKIPS ITSELF ($$): docker exec injects the container's
    # CONFIGURED environment into exec sessions by design (the documented
    # `docker exec … printenv NGINX_BASIC_AUTH` probe) — the scanning shell's
    # own environ always carries the credentials, and without the self-skip
    # this test would fail on its own scanner.
    # And it must NOT pipe the loop into grep: `for …; done | grep` forks the
    # pipeline members BEFORE the /proc glob expands — those children inherit
    # the docker-exec environment too and would land INSIDE the scanned set
    # (and $$ in a pipeline subshell stays the parent's pid, so the self-skip
    # cannot catch them). Collect first, grep after the loop — the per-
    # iteration forks happen after the glob was fixed and are never scanned.
    image_is_php || skip "asserted on one image; the registry is shared entrypoint code"
    run --separate-stderr docker exec -i "${NL_INT_CONTAINER}" bash -s <<'SCAN'
self="$$"
envs=""
for p in /proc/[0-9]*/environ; do
    pid="${p#/proc/}"
    pid="${pid%/environ}"
    [ "${pid}" = "${self}" ] && continue
    envs="${envs}$(tr '\0' '\n' < "${p}" 2>/dev/null)"$'\n'
done
printf '%s' "${envs}" | grep -E '^(NGINX_BASIC_AUTH(_[0-9]+)?|PROXY_[A-Za-z0-9_]+_BASIC_AUTH(_[0-9]+)?)=' && exit 1
exit 0
SCAN
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
}

# ---------------------------------------------------------------------------
# The unset-budget pass-through contract of bin/limit-worker-lifetime
# (docs/common.md, "Worker lifetime recycling"). The rendered conf gained the
# wrapper arguments (golden-pinned per image), but with the budget unset the
# wrapper EXEC-PASSES THROUGH: the command itself must be supervisor's direct
# child — no wrapper process anywhere in the tree. Asserted on EVERY image:
# the pass-through wiring is per-image (each template renders the wrapper
# line), so each one gets its own pin.
@test "unset budget: no limit-worker-lifetime process exists (exec pass-through)" {
    run --separate-stderr docker exec -i "${NL_INT_CONTAINER}" bash -s <<'SCAN'
for p in /proc/[0-9]*/cmdline; do
    tr '\0' ' ' < "${p}" 2>/dev/null | grep -q 'limit-worker-lifetime' && exit 1
done
exit 0
SCAN
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
}

@test "unset budget: the worker itself runs as the direct child of supervisor" {
    # Positive control: the worker tree must still show the runtime's worker
    # command (the golden logs pin its output; here the process must exist).
    # All three runtimes' commands in the shared env print WORKER-ARGV-OK.
    run --separate-stderr docker exec -i "${NL_INT_CONTAINER}" bash -s <<'SCAN'
count=0
for p in /proc/[0-9]*/cmdline; do
    tr '\0' ' ' < "${p}" 2>/dev/null | grep -q 'WORKER-ARGV-OK' && count=$((count + 1))
done
echo "${count}"
exit 0
SCAN
    [ "${status}" -eq 0 ]
    [ "${output}" -ge 1 ]
}

@test "unset budget: docker stop completes quickly with the same signal path as before (run LAST)" {
    # The pass-through must not change shutdown semantics: supervisor TERM's
    # the command directly (the wrapper exec'd away), the command dies on
    # TERM, supervisord exits. -t 12 bounds the worst case; the clean path
    # finishes far below it. Runs LAST — it stops the container for every
    # test after it.
    local start elapsed
    start=$(date +%s)
    docker stop -t 12 "${NL_INT_CONTAINER}" >/dev/null
    elapsed=$(( $(date +%s) - start ))
    [ "${elapsed}" -lt 10 ]
}

#!/usr/bin/env bats
# Tier 3 — compiler-deprecation: the image's build compiled something with the
# deprecated compiler the image ships, so every container start warns — once,
# naming the compiler, the compiled package and the end of the grace period —
# while the compiler itself keeps working until then.

load '../../lib/integration-helpers'

setup()         { nl_int_load_state; }
setup_file()    { nl_int_boot; }
teardown_file() { nl_int_teardown; }

@test "the boot log carries the compiler deprecation notice exactly once" {
    # docker logs interleaves stdout and stderr; the notice goes to stdout.
    run docker logs "${NL_INT_CONTAINER}"
    [ "${status}" -eq 0 ]
    local log="${output}"
    [[ "${log}" == *"compiled 'nl-compiled-package' from source"* ]]
    [[ "${log}" == *"compiler used: gcc"* ]]
    [[ "${log}" == *"2027-12-17"* ]]
    [[ "${log}" == *"migration/2026-12-17-python-nginx-without-compiler.md"* ]]
    [ "$(printf '%s\n' "${log}" | grep -c "compiled 'nl-compiled-package' from source")" == "1" ]
}

@test "the record of the compile is part of the image" {
    # Plain "key: value" lines, as the compiler wrapper wrote them during the
    # build of the scenario image.
    run docker exec "${NL_INT_CONTAINER}" cat /container/compile-deprecation.record
    [ "${status}" -eq 0 ]
    printf '%s\n' "${output}" | grep -qx 'compiler: gcc'
    printf '%s\n' "${output}" | grep -qx 'package: nl-compiled-package'
}

@test "the compiler still works — keeping such builds running is what the grace period is for" {
    run docker exec "${NL_INT_CONTAINER}" /bin/_bash -c 'cd /tmp/nl-compiled-package && gcc probe.c -o probe-again && ./probe-again; echo "rc=$?"'
    [ "${status}" -eq 0 ]
    [[ "${output}" == *"rc=0"* ]]
}

@test "compiling again at runtime changes nothing: the notice is printed by the boot, not by the compiler" {
    # The wrapper only records/prints on the FIRST compile of a build (the
    # record exists), so a later compile neither rewrites the record nor adds
    # output of its own.
    run docker exec "${NL_INT_CONTAINER}" /bin/_bash -c 'cd /tmp/nl-compiled-package && gcc probe.c -o probe-third 2>&1 | grep -c DEPRECATION; true'
    [ "${status}" -eq 0 ]
    [ "${output}" == "0" ]
}

#!/usr/bin/env bats
# Tier 1 — legacy.d/2026-12-17-python-nginx-without-compiler.sh
#
# Target: legacy_warn_about_compiled_sources — the boot notice for an image
# whose build compiled something with the compiler the image ships
# (python-nginx, deprecated until 2027-12-17).
#
# The record path arrives through the installer registry as a lowercase
# internal variable (container_compile_deprecation_record), so every test
# points it at a file inside its own sandbox; the image's real /container is
# never touched.

load helpers

setup() {
    nl_unit_sandbox
    nl_unit_source "legacy.d/2026-12-17-python-nginx-without-compiler.sh"
    NL_RECORD="${NL_UNIT_SANDBOX}/compile-deprecation.record"
    container_compile_deprecation_record="${NL_RECORD}"
}

teardown() {
    nl_unit_teardown
}

@test "inert: no record path (image did not opt in) and no record (nothing was compiled)" {
    # Every image without --deprecate-compilers: the variable is unset there.
    unset container_compile_deprecation_record
    run legacy_warn_about_compiled_sources
    [ "${status}" -eq 0 ]
    [ "${output}" == "" ]

    # An opted-in image whose build never compiled anything.
    container_compile_deprecation_record="${NL_RECORD}"
    run legacy_warn_about_compiled_sources
    [ "${status}" -eq 0 ]
    [ "${output}" == "" ]
}

@test "warns exactly once, naming package, compiler, caller and the end of the grace period" {
    printf 'compiler: x86_64-linux-gnu-gcc-14\npackage: regex\ncaller: python3 setup.py bdist_wheel\n' > "${NL_RECORD}"
    run legacy_warn_about_compiled_sources
    [ "${status}" -eq 0 ]
    local warnings="${output}"
    [[ "${warnings}" == *"[ENTRYPOINT] Warning:"* ]]
    [[ "${warnings}" == *"compiled 'regex' from source"* ]]
    [[ "${warnings}" == *"x86_64-linux-gnu-gcc-14"* ]]
    [[ "${warnings}" == *"python3 setup.py bdist_wheel"* ]]
    [[ "${warnings}" == *"2027-12-17"* ]]
    [[ "${warnings}" == *"build-essential"* ]]
    [[ "${warnings}" == *"migration/2026-12-17-python-nginx-without-compiler.md"* ]]
    [ "$(printf '%s\n' "${warnings}" | grep -c "compiled 'regex' from source")" == "1" ]
}

@test "the notice never aborts the boot, whatever the record contains" {
    # Empty record
    : > "${NL_RECORD}"
    run legacy_warn_about_compiled_sources
    [ "${status}" -eq 0 ]
    [[ "${output}" == *"compiled 'unknown' from source"* ]]

    # Keys missing, unknown keys, blank lines
    printf 'something else\n\ncompiler: cc\nnot a key\n' > "${NL_RECORD}"
    run legacy_warn_about_compiled_sources
    [ "${status}" -eq 0 ]
    [[ "${output}" == *"compiler used: cc"* ]]
    [[ "${output}" == *"compiled 'unknown' from source"* ]]
}

@test "record values are read as plain text, never executed" {
    # A value that would do damage if the record were sourced: it must end up
    # verbatim in the notice and nothing else must happen.
    local payload='x$(touch '"${NL_UNIT_SANDBOX}"'/pwned)'
    printf 'package: %s\n' "${payload}" > "${NL_RECORD}"
    run legacy_warn_about_compiled_sources
    [ "${status}" -eq 0 ]
    [[ "${output}" == *"compiled '${payload}' from source"* ]]
    [ ! -e "${NL_UNIT_SANDBOX}/pwned" ]
}

#!/usr/bin/env bats
# Tier 3 — proxy-command-validation: a PROXY_APP_COMMAND without the required
# PROXY_APP_PORT aborts the boot.
#
# STATIC scenario: the boot exits 1 in step 015 (image_env_validate ->
# validate_proxy_command_vars) before any command or service could run — the
# observable is the exit code plus the abort message in the boot log. The
# golden (Tier 2) pins the exact log bytes; this tier pins the CONTRACT
# (exit 1 + the two named variables) so a regression stays loud even if the
# log formatting drifts. Modeled on basic-auth-malformed's expect.bats.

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

@test "the boot exits 1 on a PROXY_APP_COMMAND without PROXY_APP_PORT" {
    [ "${NL_INT_STATIC_EXIT}" -eq 1 ]
}

@test "the boot log names both variables: the missing port and the command that required it" {
    # The exact util-level message ("... is not set, but ... is set") — both
    # variables must be named so the fix is obvious from the log alone.
    grep -q "PROXY_APP_PORT is not set" "${NL_INT_STATIC_DIR}/stderr"
    grep -q "PROXY_APP_COMMAND is set" "${NL_INT_STATIC_DIR}/stderr"
}

@test "the abort comes from the proxy-command validator (entrypoint error + exit)" {
    # The message prefix and the "Exiting..." of the entrypoint's abort
    # convention — positive control that the validation RAN (a boot that
    # never reached the validator would fail these greps too).
    grep -q "\[ENTRYPOINT\] Error: PROXY_APP_PORT" "${NL_INT_STATIC_DIR}/stderr"
    grep -q "Exiting\.\.\." "${NL_INT_STATIC_DIR}/stderr"
}

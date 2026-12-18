#!/usr/bin/env bats
# Tier 1 — util.d/proxy-command.sh
#
# The subject ships in the nginx image only, so on every other image this
# file skips itself (the guard at the top of setup()).
#
# Targets (real functions, sourced from /container/entrypoint/util.d):
#   proxy_command_keys            — the PROXY_<KEY>_COMMAND key collector
#                                   (sorted, unique, empty keys/values skipped)
#   apply_proxy_command_defaults  — the two tracked defaults per command key
#                                   (CONTAINER -> loopback, STOP_WAIT_SECS -> 10)
#   validate_proxy_command_vars   — the two boot validations (PORT required,
#                                   STOP_WAIT_SECS a plain integer) plus the
#                                   case-collision and line-break aborts
#   write_proxy_command_programs  — the program rendering rule (see below)
#
# write_proxy_command_programs is asserted against the REAL shipped template:
# the command is used EXACTLY as written — the only change the image makes is
# "%" -> "%%" for supervisor. No ${VAR} inside the command is replaced at
# render time: the function renders the template with a RESTRICTED, ordered
# variable list (render_template_string_with, the command variable LAST), so
# a ${VAR} in the command survives into the program file literally. (The
# former every-exported-variable rendering was a verified failure: a "%"
# arriving through such a replacement was not escaped and supervisord refused
# its whole configuration, and which ${VAR} got replaced depended on the
# alphabetical variable order.) The rendered bytes are ALSO pinned by the
# Tier 2 golden (supervisor.conf section) and Tier 3 integration
# (/etc/supervisor/conf.d/proxy-app.conf); the unit tier pins the rule
# directly, including cases no scenario data covers (an exported variable the
# command mentions, ${NGINX_DOC_ROOT}/${SUPERVISOR_DIR} in the command).
#
# The naming is load-bearing (see the header of util.d/proxy-command.sh): this
# feature deliberately lives ENTIRELY in the PROXY_<KEY>_ namespace — nginx
# must KEEP RUNNING in front of the supervised backend. Every variable used
# here carries that prefix on purpose; the "variable that only ends in
# _COMMAND" test below uses a non-PROXY name that selects nothing (it proves
# the anchored pattern, nothing more).
#
# CONTAINER_MODE=proxy is set for every test that calls the defaults or the
# validation: both functions carry a proxy-mode gate in the shipped image
# (a PROXY_<KEY>_COMMAND has no effect at all in static mode), and the
# explicit mode is what keeps these tests valid — they exercise the functions
# in the mode they are gated to run in, no matter which mode a future image
# default would pick.

load helpers

setup() {
    # The unit tier runs every tests/unit/*.bats file inside EVERY image, and
    # this subject ships in the nginx image only: skip there, never fail.
    [ -f "${UNIT_ENTRYPOINT_DIR}/util.d/proxy-command.sh" ] \
        || skip "nginx image only: util.d/proxy-command.sh is not shipped in this image"
    nl_unit_sandbox
    nl_unit_source "util.d/default-var.sh"
    nl_unit_source "util.d/render-template-string-with.sh"
    nl_unit_source "util.d/proxy-command.sh"
    # Both functions read CONTAINER_MODE (their proxy-mode gate — see the
    # file header). The boot's mode selection itself is wired in
    # image-env.sh, not here.
    export CONTAINER_MODE="proxy"
}

teardown() {
    nl_unit_teardown
}

# ---------------------------------------------------------------------------
# proxy_command_keys
# ---------------------------------------------------------------------------

@test "proxy_command_keys prints the one key that has a command" {
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    run proxy_command_keys
    [ "${status}" -eq 0 ]
    [ "${output}" == "APP" ]
}

@test "proxy_command_keys prints several keys sorted" {
    # All names share the PROXY_ prefix and the _COMMAND suffix, so sorting
    # the variable names IS sorting the keys. The callers (defaults, program
    # rendering) walk this list — a stable order keeps their output stable.
    export PROXY_ZETA_COMMAND="cmd-zeta"
    export PROXY_ALPHA_COMMAND="cmd-alpha"
    export PROXY_MIDDLE_COMMAND="cmd-middle"
    run proxy_command_keys
    [ "${status}" -eq 0 ]
    [ "${lines[0]}" == "ALPHA" ]
    [ "${lines[1]}" == "MIDDLE" ]
    [ "${lines[2]}" == "ZETA" ]
    [ "${#lines[@]}" -eq 3 ]
}

@test "proxy_command_keys keeps underscores inside the key (PROXY_API_V2_COMMAND -> API_V2)" {
    # The greedy middle of the anchored pattern is the WHOLE key — the strip
    # operations must reconstruct it exactly (a key split at the first
    # underscore would produce PROXY_API_V2_CONTAINER/PORT lookups from a
    # wrong name everywhere downstream).
    export PROXY_API_V2_COMMAND="python3 /srv/api.py 9090"
    run proxy_command_keys
    [ "${status}" -eq 0 ]
    [ "${output}" == "API_V2" ]
}

@test "proxy_command_keys skips an empty command value" {
    # An empty COMMAND still selects proxy mode (image-env.sh greps the
    # NAMES) but contributes nothing else: no defaults, no program, no
    # validation — there is nothing to supervise.
    export PROXY_API_V2_COMMAND="python3 /srv/api.py 9090"
    export PROXY_APP_COMMAND=""
    run proxy_command_keys
    [ "${status}" -eq 0 ]
    [ "${output}" == "API_V2" ]
}

@test "proxy_command_keys ignores variables that only END in _COMMAND" {
    # The pattern anchors at BOTH ends: a non-PROXY name is not a key (and
    # never switches the mode either — that grep is anchored the same way).
    export BACKEND_COMMAND="python3 /srv/backend.py 8081"
    run proxy_command_keys
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
}

@test "proxy_command_keys skips an empty key (PROXY__COMMAND)" {
    # The part between PROXY_ and _COMMAND must be non-empty: PROXY__COMMAND
    # names no service and would render a nonsensical "proxy-.conf".
    export PROXY__COMMAND="cmd-with-no-key"
    export PROXY_APP_COMMAND="cmd-with-a-key"
    run proxy_command_keys
    [ "${status}" -eq 0 ]
    [ "${output}" == "APP" ]
}

@test "proxy_command_keys prints nothing when no command variable exists" {
    # The silent contract: boots without PROXY_*_COMMAND must stay
    # byte-identical to before — the collectors feed every consumer below
    # them (defaults, validation, rendering) and must stay empty, not error.
    run proxy_command_keys
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
    # And PROXY_*_CONTAINER variables are NOT commands (the collector reads
    # only the _COMMAND names — CONTAINER keys select the mode elsewhere):
    export PROXY_APP_CONTAINER="backend-svc.invalid"
    run proxy_command_keys
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
}

# ---------------------------------------------------------------------------
# apply_proxy_command_defaults
# ---------------------------------------------------------------------------

@test "apply_proxy_command_defaults applies the loopback container and the 10s stop wait" {
    # The backend runs INSIDE this container, so nginx proxies to loopback
    # unless the user pointed the key at a real container; supervisor's own
    # stopwaitsecs default is 10.
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    apply_proxy_command_defaults
    [ "${PROXY_APP_CONTAINER}" == "127.0.0.1" ]
    [ "${PROXY_APP_STOP_WAIT_SECS}" == "10" ]
}

@test "apply_proxy_command_defaults leaves explicit PROXY_<KEY>_CONTAINER and _STOP_WAIT_SECS values untouched" {
    # The user pointed the key at a real (external) container / chose their
    # own stop wait: both are user decisions and must win every pass.
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    export PROXY_APP_CONTAINER="backend-svc.invalid"
    export PROXY_APP_STOP_WAIT_SECS="75"
    apply_proxy_command_defaults
    [ "${PROXY_APP_CONTAINER}" == "backend-svc.invalid" ]
    [ "${PROXY_APP_STOP_WAIT_SECS}" == "75" ]
}

@test "apply_proxy_command_defaults is idempotent (it runs after every derive pass)" {
    # image_env_defaults runs THREE times per boot; a default must never
    # compound. Run twice and compare both values verbatim.
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    apply_proxy_command_defaults
    local container_first="${PROXY_APP_CONTAINER}" stop_first="${PROXY_APP_STOP_WAIT_SECS}"
    apply_proxy_command_defaults
    [ "${PROXY_APP_CONTAINER}" == "${container_first}" ]
    [ "${PROXY_APP_STOP_WAIT_SECS}" == "${stop_first}" ]
    # And the values are still exactly the defaults — not derived variants:
    [ "${PROXY_APP_CONTAINER}" == "127.0.0.1" ]
    [ "${PROXY_APP_STOP_WAIT_SECS}" == "10" ]
}

@test "apply_proxy_command_defaults tracks its own defaults through default_var, never a user value" {
    # The default_var contract this function leans on (util.d/default-var.sh):
    # a value the HELPER set is recorded and may be recomputed later; a value
    # the USER set is never recorded, so every later pass still treats it as
    # user-owned and leaves it alone. Asserted on the registry itself.
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    export PROXY_APP_CONTAINER="backend-svc.invalid"   # user-set on purpose
    export PROXY_APP_STOP_WAIT_SECS="75"               # user-set on purpose
    apply_proxy_command_defaults
    # Neither user value is recorded as a default:
    [ -z "${_default_var_registry[PROXY_APP_CONTAINER]:-}" ]
    [ -z "${_default_var_registry[PROXY_APP_STOP_WAIT_SECS]:-}" ]
    # A key the user did not pre-set gets the helper's own values, recorded:
    export PROXY_API_COMMAND="python3 /srv/api.py 9090"
    apply_proxy_command_defaults
    [ "${_default_var_registry[PROXY_API_CONTAINER]}" == "127.0.0.1" ]
    [ "${_default_var_registry[PROXY_API_STOP_WAIT_SECS]}" == "10" ]
    # The user value survived the second pass next to it:
    [ "${PROXY_APP_CONTAINER}" == "backend-svc.invalid" ]
    [ "${PROXY_APP_STOP_WAIT_SECS}" == "75" ]
}

# ---------------------------------------------------------------------------
# validate_proxy_command_vars
# ---------------------------------------------------------------------------

@test "validate_proxy_command_vars aborts with exit 1 when a command key has no PROXY_<KEY>_PORT" {
    # Without a port the location would proxy to port 80 — which is nginx
    # itself. The message must NAME both variables so the fix is obvious.
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    export PROXY_APP_STOP_WAIT_SECS="10"
    run --separate-stderr validate_proxy_command_vars
    [ "${status}" -eq 1 ]
    [[ "${stderr}" == *"PROXY_APP_PORT is not set"* ]]
    [[ "${stderr}" == *"PROXY_APP_COMMAND is set"* ]]
}

@test "validate_proxy_command_vars aborts on a leading-zero PROXY_<KEY>_STOP_WAIT_SECS (08)" {
    # "08" is the documented failure shape: the value is only rendered into
    # the supervisor program file (no shell arithmetic touches it), so the
    # pattern enforces the ONE canonical integer form for every
    # *_STOP_WAIT_SECS value — a typo is caught at boot instead of silently
    # ending up in the supervisor configuration.
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    export PROXY_APP_PORT="8081"
    export PROXY_APP_STOP_WAIT_SECS="08"
    run --separate-stderr validate_proxy_command_vars
    [ "${status}" -eq 1 ]
    [[ "${stderr}" == *"PROXY_APP_STOP_WAIT_SECS must be a plain integer"* ]]
    [[ "${stderr}" == *"'08'"* ]]
}

@test "validate_proxy_command_vars aborts on non-integer PROXY_<KEY>_STOP_WAIT_SECS values" {
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    export PROXY_APP_PORT="8081"
    for value in abc -1 1.5 ""; do
        export PROXY_APP_STOP_WAIT_SECS="${value}"
        run --separate-stderr validate_proxy_command_vars
        [ "${status}" -eq 1 ]
        [[ "${stderr}" == *"PROXY_APP_STOP_WAIT_SECS must be a plain integer"* ]]
    done
}

@test "validate_proxy_command_vars accepts plain integers (0, 10, 75) silently" {
    # 0 is legal (immediate kill on stop), 75 a realistic long-drain value.
    # The validation writes NOTHING on success — the boot log must stay clean.
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    export PROXY_APP_PORT="8081"
    for value in 0 10 75; do
        export PROXY_APP_STOP_WAIT_SECS="${value}"
        run --separate-stderr validate_proxy_command_vars
        [ "${status}" -eq 0 ]
        [ -z "${output}" ]
        [ -z "${stderr}" ]
    done
}

@test "validate_proxy_command_vars validates nothing for keys without a command" {
    # Validation keys off proxy_command_keys: a PROXY_<KEY> without a COMMAND
    # (pure proxy mode) is not a local backend — even a leftover invalid
    # _STOP_WAIT_SECS or a missing _PORT is none of this validator's business.
    export PROXY_APP_PORT="8081"
    export PROXY_APP_STOP_WAIT_SECS="not-an-integer"
    export PROXY_GHOST_COMMAND=""   # empty command: skipped by the collector too
    run --separate-stderr validate_proxy_command_vars
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
    [ -z "${stderr}" ]
}

# ---------------------------------------------------------------------------
# The proxy-mode gate (both functions return early unless CONTAINER_MODE=proxy)
# ---------------------------------------------------------------------------
# In static mode a PROXY_<KEY>_COMMAND has no effect at all: no defaults, no
# validation, no program (the program step was already mode-guarded). The
# gate is what keeps a command that only a custom env file provided from
# touching a static boot.

@test "the proxy-mode gate: apply_proxy_command_defaults applies nothing in static mode" {
    export CONTAINER_MODE="static"
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    apply_proxy_command_defaults
    # Neither default exists afterwards — not even as an empty string:
    [ -z "${PROXY_APP_CONTAINER:-}" ]
    [ -z "${PROXY_APP_STOP_WAIT_SECS:-}" ]
    # Positive control: the SAME input in proxy mode applies both defaults —
    # the nothing-happened above is the gate's work, not a vacuous pass.
    export CONTAINER_MODE="proxy"
    apply_proxy_command_defaults
    [ "${PROXY_APP_CONTAINER}" == "127.0.0.1" ]
    [ "${PROXY_APP_STOP_WAIT_SECS}" == "10" ]
}

@test "the proxy-mode gate: validate_proxy_command_vars ignores a command without its port in static mode, aborts in proxy mode" {
    export CONTAINER_MODE="static"
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    # No PROXY_APP_PORT — a boot-fatal combination in proxy mode:
    run --separate-stderr validate_proxy_command_vars
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
    [ -z "${stderr}" ]
    # Positive control: the SAME input in proxy mode aborts with the named
    # port error — the pass above cannot be a vacuous one.
    export CONTAINER_MODE="proxy"
    run --separate-stderr validate_proxy_command_vars
    [ "${status}" -eq 1 ]
    [[ "${stderr}" == *"PROXY_APP_PORT is not set"* ]]
    [[ "${stderr}" == *"PROXY_APP_COMMAND is set"* ]]
}

# ---------------------------------------------------------------------------
# Case-collision validation
# ---------------------------------------------------------------------------

@test "validate_proxy_command_vars aborts when two command keys differ only in case" {
    # Both keys lower to the same supervisor program (proxy-app): the second
    # render would silently overwrite the first one's program file. The error
    # names BOTH command variables AND the shared program name.
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    export PROXY_APP_PORT="8081"
    export PROXY_App_COMMAND="python3 /srv/backend.py 8082"
    export PROXY_App_PORT="8082"
    run --separate-stderr validate_proxy_command_vars
    [ "${status}" -eq 1 ]
    [[ "${stderr}" == *"PROXY_APP_COMMAND"* ]]
    [[ "${stderr}" == *"PROXY_App_COMMAND"* ]]
    [[ "${stderr}" == *"differ only in case"* ]]
    [[ "${stderr}" == *"'proxy-app'"* ]]
}

@test "validate_proxy_command_vars names every colliding key (three-key variant)" {
    # The collision check is generic over the colliding set, not a two-name
    # special case: all three names appear in the one abort message.
    export PROXY_APP_COMMAND="python3 /srv/backend.py 8081"
    export PROXY_APP_PORT="8081"
    export PROXY_App_COMMAND="python3 /srv/backend.py 8082"
    export PROXY_App_PORT="8082"
    export PROXY_aPp_COMMAND="python3 /srv/backend.py 8083"
    export PROXY_aPp_PORT="8083"
    run --separate-stderr validate_proxy_command_vars
    [ "${status}" -eq 1 ]
    [[ "${stderr}" == *"PROXY_APP_COMMAND"* ]]
    [[ "${stderr}" == *"PROXY_App_COMMAND"* ]]
    [[ "${stderr}" == *"PROXY_aPp_COMMAND"* ]]
    [[ "${stderr}" == *"differ only in case"* ]]
    [[ "${stderr}" == *"'proxy-app'"* ]]
}

# ---------------------------------------------------------------------------
# Line-break validation (command injection into the program file)
# ---------------------------------------------------------------------------

@test "validate_proxy_command_vars aborts on a command containing a line feed" {
    # A line feed would start a new line in the rendered program file — extra
    # lines in a supervisor configuration are configuration (command
    # injection, e.g. a second "command=" line).
    export PROXY_APP_PORT="8081"
    export PROXY_APP_COMMAND=$'python3 /srv/backend.py\n8081'
    run --separate-stderr validate_proxy_command_vars
    [ "${status}" -eq 1 ]
    [[ "${stderr}" == *"PROXY_APP_COMMAND must not contain line breaks"* ]]
}

@test "validate_proxy_command_vars aborts on a command containing a carriage return" {
    # A carriage return stays in the line byte-wise but corrupts the rendered
    # program file the same way — validated alongside the line feed.
    export PROXY_APP_PORT="8081"
    export PROXY_APP_COMMAND=$'python3 /srv/backend.py\r8081'
    run --separate-stderr validate_proxy_command_vars
    [ "${status}" -eq 1 ]
    [[ "${stderr}" == *"PROXY_APP_COMMAND must not contain line breaks"* ]]
}

# ---------------------------------------------------------------------------
# write_proxy_command_programs — the rendering rule
# ---------------------------------------------------------------------------
# The command is used EXACTLY as written; the only change the image makes is
# "%" -> "%%" for supervisor. The template is rendered with a RESTRICTED,
# ordered variable list (PROXY_LOCAL_PROGRAM_NAME, PROXY_LOCAL_STOPWAIT_SECS,
# PROXY_LOCAL_COMMAND_LINE last), so a ${VAR} inside the command is NEVER
# replaced at render time — no matter whether an exported variable of that
# name exists. These tests run against the REAL shipped template
# (/container/templates/supervisor/proxy-command.program.conf) and write into
# a sandbox conf.d via SUPERVISOR_DIR — the same paths production uses, except
# that the output directory is disposable.

# Point SUPERVISOR_DIR at the sandbox and render with the given command
# variables already exported. Prints nothing; the caller reads the files.
# CONTAINER_TEMPLATES_DIR is what common-env.sh derives in a real boot
# (${CONTAINER_DIR}/templates) — set explicitly here because unit tests
# bypass the boot.
render_program_file() {
    SUPERVISOR_DIR="${NL_UNIT_SANDBOX}"
    CONTAINER_TEMPLATES_DIR="/container/templates"
    mkdir -p "${SUPERVISOR_DIR}/conf.d"
    run --separate-stderr write_proxy_command_programs
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
}

@test "write_proxy_command_programs uses the command verbatim: variable references stay literal, only % is escaped" {
    # The verified failure of the former every-variable rendering: with ZZ
    # exported, ${ZZ} was replaced by 100% and the raw % landed unescaped in
    # the program file — supervisord refused the whole configuration. The
    # restricted list renders ${ZZ} literally and escapes only the raw %.
    export ZZ="100%"
    export PROXY_APP_COMMAND='echo ${ZZ} 100%'
    export PROXY_APP_STOP_WAIT_SECS="10"
    render_program_file
    local program_file="${NL_UNIT_SANDBOX}/conf.d/proxy-app.conf"
    [ -f "${program_file}" ]
    run grep '^command=' "${program_file}"
    [ "${status}" -eq 0 ]
    [ "${output}" == 'command=gosu www-data echo ${ZZ} 100%%' ]
    # And negatively: neither the replaced value nor a double escape —
    # ${ZZ} must be IN the file, "100%" (the value of ZZ) must NOT be.
    run grep -F 'echo 100%' "${program_file}"
    [ "${status}" -ne 0 ]
    run grep -F '100%%%' "${program_file}"
    [ "${status}" -ne 0 ]
}

@test "write_proxy_command_programs still substitutes its own placeholders (positive control)" {
    # The restricted list must keep working: program name and stopwaitsecs
    # come from the per-key values, here explicitly user-set (no defaults
    # involved), across two keys with underscore keys rendered to their own
    # lowercase program files.
    export PROXY_APP_COMMAND='echo ${ZZ} 100%'
    export PROXY_APP_STOP_WAIT_SECS="75"
    export PROXY_API_V2_COMMAND="true"
    export PROXY_API_V2_STOP_WAIT_SECS="3"
    render_program_file
    run grep -x '\[program:proxy-app\]' "${NL_UNIT_SANDBOX}/conf.d/proxy-app.conf"
    [ "${status}" -eq 0 ]
    run grep -x 'stopwaitsecs=75' "${NL_UNIT_SANDBOX}/conf.d/proxy-app.conf"
    [ "${status}" -eq 0 ]
    run grep -x 'command=gosu www-data true' "${NL_UNIT_SANDBOX}/conf.d/proxy-api_v2.conf"
    [ "${status}" -eq 0 ]
    run grep -x '\[program:proxy-api_v2\]' "${NL_UNIT_SANDBOX}/conf.d/proxy-api_v2.conf"
    [ "${status}" -eq 0 ]
    run grep -x 'stopwaitsecs=3' "${NL_UNIT_SANDBOX}/conf.d/proxy-api_v2.conf"
    [ "${status}" -eq 0 ]
}

@test "write_proxy_command_programs keeps well-known variable references literal too" {
    # ${NGINX_DOC_ROOT} and ${SUPERVISOR_DIR} are exported in every real boot
    # (common-env.sh) — under the old alphabetical rendering they would have
    # been replaced. The command reaches the program file byte-for-byte.
    export PROXY_APP_COMMAND='echo A=${NGINX_DOC_ROOT} B=${SUPERVISOR_DIR}'
    export PROXY_APP_STOP_WAIT_SECS="10"
    render_program_file
    run grep '^command=' "${NL_UNIT_SANDBOX}/conf.d/proxy-app.conf"
    [ "${status}" -eq 0 ]
    [ "${output}" == 'command=gosu www-data echo A=${NGINX_DOC_ROOT} B=${SUPERVISOR_DIR}' ]
}

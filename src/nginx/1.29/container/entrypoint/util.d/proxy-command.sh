#!/bin/bash

# Local proxy backends (PROXY_<KEY>_COMMAND). A proxy key with a command is a
# backend that runs INSIDE this container, supervised as program "proxy-<key>"
# (/etc/supervisor/conf.d/proxy-<key>.conf), while nginx keeps running in proxy
# mode in front of it — usually proxying to the loopback address, which is what
# PROXY_<KEY>_CONTAINER defaults to below.
#
# The naming is load-bearing: in this image family a "*_WORKER_COMMAND" switches
# to worker mode, which DISABLES the web server. This feature must keep nginx
# running, so the variables deliberately live in the PROXY_<KEY>_ namespace and
# the mode selection treats a command exactly like a PROXY_<KEY>_CONTAINER
# (image_env_features). No worker mode, no lifetime recycling, no process-count
# variables here.
#
# Functions only — nothing executes at source time (the entrypoint sources
# every util.d file). The defaults and the validation are wired into
# image-env.sh; the program rendering is called by
# step.d/045-supervisor-proxy-commands.sh.

# Prints the keys that have a non-empty PROXY_<KEY>_COMMAND, uppercase as
# given, sorted and unique. A key is the part between "PROXY_" and the final
# "_COMMAND" and may contain underscores (PROXY_API_V2_COMMAND -> API_V2):
# the anchored pattern makes the greedy middle the whole key, so the two
# strip operations below always reconstruct it exactly. An empty key
# (e.g. PROXY__COMMAND=) is skipped.
proxy_command_keys() {
    local _proxy_command_var _proxy_command_key
    for _proxy_command_var in $(compgen -A variable | grep -E '^PROXY_.*_COMMAND$' | sort -u); do
        _proxy_command_key="${_proxy_command_var#PROXY_}"
        _proxy_command_key="${_proxy_command_key%_COMMAND}"
        [ -n "${_proxy_command_key}" ] || continue
        # An empty COMMAND selects proxy mode (like an empty CONTAINER always
        # did) but contributes nothing else: no defaults, no program, no
        # validation — there is nothing to supervise
        [ -n "${!_proxy_command_var}" ] || continue
        printf '%s\n' "${_proxy_command_key}"
    done
    return 0
}

# Applies the local-backend defaults for every key that has a command. Runs in
# image_env_defaults() — three times per boot — so it must stay idempotent:
# every default goes through default_var, which recomputes only a value it set
# itself and never touches an explicitly set one (PROXY_<KEY>_CONTAINER=127.0.0.2
# from the container env or a custom env file wins every pass).
#
# Proxy mode only: in static mode a PROXY_<KEY>_COMMAND has no effect at all —
# the mode is decided from the container environment before the custom env
# files load — so a command that only an env file provided must not gain
# defaults here. In proxy mode the keys are enumerated at CALL time (not
# snapshotted earlier), so a command a custom env file adds to a container
# that is ALREADY in proxy mode is defaulted like any other, exactly like a
# PROXY_<KEY>_CONTAINER from an env file gets a location in step 025.
apply_proxy_command_defaults() {
    [ "${CONTAINER_MODE}" == "proxy" ] || return 0

    local _proxy_command_key
    while IFS= read -r _proxy_command_key; do
        # The backend runs inside THIS container, so nginx proxies to loopback
        # unless the user pointed the key at a real (external) container
        default_var "PROXY_${_proxy_command_key}_CONTAINER" "127.0.0.1"
        # Supervisor's own stopwaitsecs default is 10 seconds
        default_var "PROXY_${_proxy_command_key}_STOP_WAIT_SECS" "10"
    done < <(proxy_command_keys)
}

# The two validations of the contract, on the final values (image_env_validate).
# Exits the boot with a named error:
#   - PROXY_<KEY>_PORT is required for a local backend: without it the location
#     would proxy to port 80 — which is nginx itself
#   - PROXY_<KEY>_STOP_WAIT_SECS must be a plain integer without leading zeros:
#     the contract's one canonical integer form for every *_STOP_WAIT_SECS
#     value, so a typo is caught at boot instead of silently ending up in the
#     supervisor configuration
#
# Proxy mode only: in static mode a PROXY_<KEY>_COMMAND has no effect at all —
# the mode is decided from the container environment before the custom env
# files load — so a ghost command from an env file must not abort the boot
# over its missing port (image_env_validate runs in every mode). The key
# enumeration is dynamic, so the two contract validations always see the
# command keys of the final values.
validate_proxy_command_vars() {
    [ "${CONTAINER_MODE}" == "proxy" ] || return 0

    local _proxy_command_keys=()
    mapfile -t _proxy_command_keys < <(proxy_command_keys)

    # Keys that differ only in case (PROXY_APP_COMMAND / PROXY_App_COMMAND)
    # would both render to the same program file proxy-<lowercase>.conf and
    # silently overwrite each other. Checked for ALL keys up front — and
    # generically for any number of colliding keys — so the named error is
    # deterministic and does not depend on which key fails its own validation
    # first.
    local -A _proxy_command_lower_seen=()
    local _proxy_command_key _proxy_command_lower _proxy_command_k _proxy_command_conflict_vars
    for _proxy_command_key in "${_proxy_command_keys[@]}"; do
        _proxy_command_lower="${_proxy_command_key,,}"
        if [ -n "${_proxy_command_lower_seen[${_proxy_command_lower}]:-}" ]; then
            _proxy_command_conflict_vars=""
            for _proxy_command_k in "${_proxy_command_keys[@]}"; do
                if [ "${_proxy_command_k,,}" == "${_proxy_command_lower}" ]; then
                    [ -z "${_proxy_command_conflict_vars}" ] || _proxy_command_conflict_vars+=", "
                    _proxy_command_conflict_vars+="PROXY_${_proxy_command_k}_COMMAND"
                fi
            done
            echo "[ENTRYPOINT] Error: ${_proxy_command_conflict_vars} differ only in case — they would share the supervisor program 'proxy-${_proxy_command_lower}' and overwrite each other's program file. Exiting..." >&2
            exit 1
        fi
        _proxy_command_lower_seen["${_proxy_command_lower}"]=1
    done

    local _proxy_command_var _proxy_command_value _proxy_command_stop_wait
    for _proxy_command_key in "${_proxy_command_keys[@]}"; do
        _proxy_command_var="PROXY_${_proxy_command_key}_COMMAND"
        _proxy_command_value="${!_proxy_command_var}"

        # A line feed or carriage return would start a new line in the
        # rendered program file — extra lines in a supervisor configuration
        # are configuration, so this is command injection into the program
        # definition (e.g. a second "command=" or an "[program:...]" header)
        if [[ "${_proxy_command_value}" == *$'\n'* || "${_proxy_command_value}" == *$'\r'* ]]; then
            echo "[ENTRYPOINT] Error: PROXY_${_proxy_command_key}_COMMAND must not contain line breaks — a line feed or carriage return would inject additional lines into the supervisor program file. Exiting..." >&2
            exit 1
        fi

        _proxy_command_var="PROXY_${_proxy_command_key}_PORT"
        if [ -z "${!_proxy_command_var}" ]; then
            echo "[ENTRYPOINT] Error: PROXY_${_proxy_command_key}_PORT is not set, but PROXY_${_proxy_command_key}_COMMAND is set — without a port nginx would proxy to port 80, which is nginx itself. Exiting..." >&2
            exit 1
        fi

        _proxy_command_var="PROXY_${_proxy_command_key}_STOP_WAIT_SECS"
        _proxy_command_stop_wait="${!_proxy_command_var}"
        if ! [[ "${_proxy_command_stop_wait}" =~ ^(0|[1-9][0-9]*)$ ]]; then
            echo "[ENTRYPOINT] Error: PROXY_${_proxy_command_key}_STOP_WAIT_SECS must be a plain integer without leading zeros (seconds), got: '${_proxy_command_stop_wait}'. Exiting..." >&2
            exit 1
        fi
    done
}

# Renders one supervisor program per key into the supervisor conf.d directory.
# Called by step.d/045-supervisor-proxy-commands.sh, which runs AFTER
# 040-supervisor.sh: step 040 renders templates/supervisor/conf.d/ and first
# deletes every *.conf in the output directory, so the program template lives
# OUTSIDE conf.d/ (rendered by 040 it would be wiped or would leak its
# placeholders into every image's boot). The output goes through the
# /etc/supervisor/conf.d symlink into the work data, so this also works on a
# read-only root filesystem (where /container/work is the writable mount).
#
# The per-key values reach the template as three transient local variables set
# right before the rendering — the same technique the proxy location blocks use
# (_render_proxy_location_for_key in step.d/025-nginx-proxy.sh). The rendering
# substitutes EXACTLY these three names (render_template_string_with with an
# explicit list, deliberately NOT render_template_string's every-variable
# mode): the command is used exactly as written — apart from the "%" escape
# below, no ${VAR} inside it is replaced at boot. With the every-variable mode
# a "%" that arrived through such a replacement landed UNESCAPED in the program
# file (supervisord then refuses the whole configuration, nginx included), and
# which ${VAR} of the command got replaced depended on the alphabetical
# variable order. The list order is deliberate: render_template_string_with
# walks the list left to right, so PROXY_LOCAL_COMMAND_LINE LAST means nothing
# is substituted after the command text is inserted. The variables are local:
# gone when the function returns, never exported into the variable snapshot.
#
# Silent when no key has a command: boots without PROXY_*_COMMAND variables
# must stay byte-identical to before — no log lines, no files.
write_proxy_command_programs() {
    local _proxy_command_key _proxy_command_key_lower _proxy_command_var
    local _proxy_command_value _proxy_command_stop_wait _proxy_command_program _proxy_command_output
    local PROXY_LOCAL_PROGRAM_NAME PROXY_LOCAL_COMMAND_LINE PROXY_LOCAL_STOPWAIT_SECS
    while IFS= read -r _proxy_command_key; do
        _proxy_command_key_lower="${_proxy_command_key,,}"
        _proxy_command_var="PROXY_${_proxy_command_key}_COMMAND"
        _proxy_command_value="${!_proxy_command_var}"
        _proxy_command_var="PROXY_${_proxy_command_key}_STOP_WAIT_SECS"
        _proxy_command_stop_wait="${!_proxy_command_var}"
        _proxy_command_program="proxy-${_proxy_command_key_lower}"
        _proxy_command_output="${SUPERVISOR_DIR}/conf.d/${_proxy_command_program}.conf"

        # Supervisor interpolates "%" in program files (its own format strings
        # for environment variables etc.): a raw "%" — from "date +%s", printf
        # formats, URL-encoded strings — makes supervisord refuse the WHOLE
        # configuration, and nginx goes down with it. Escaping to "%%" is
        # understood by supervisor and rendered as a literal "%". The escape
        # always starts from the RAW value, so a re-render (second entrypoint
        # run) never doubles an escape, and the log line below keeps the raw
        # value so the user sees what they configured.
        PROXY_LOCAL_COMMAND_LINE="${_proxy_command_value//%/%%}"

        PROXY_LOCAL_PROGRAM_NAME="${_proxy_command_program}"
        PROXY_LOCAL_STOPWAIT_SECS="${_proxy_command_stop_wait}"

        # Restricted, ordered variable list — see the function header for why
        # the command variable must come LAST
        render_template_string_with "PROXY_LOCAL_PROGRAM_NAME PROXY_LOCAL_STOPWAIT_SECS PROXY_LOCAL_COMMAND_LINE" \
            "${CONTAINER_TEMPLATES_DIR}/supervisor/proxy-command.program.conf" > "${_proxy_command_output}"

        echo "[ENTRYPOINT.proxy] Local backend '${_proxy_command_key}': supervising '${_proxy_command_value}' as program '${_proxy_command_program}' (stopwaitsecs ${_proxy_command_stop_wait})" >&2
    done < <(proxy_command_keys)
}

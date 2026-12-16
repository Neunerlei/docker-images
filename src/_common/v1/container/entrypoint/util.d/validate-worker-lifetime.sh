#!/bin/bash

# Shared validation for the worker lifetime recycling knobs
# (<RUNTIME>_WORKER_MAX_LIFETIME / <RUNTIME>_WORKER_MAX_LIFETIME_JITTER).
#
# Every image with a worker mode calls this from its image_env_validate()
# with its runtime prefix (PYTHON, PHP, NODE) — one home for the shape of the
# check and the 9-digit cap, while the ERROR MESSAGE still names the variable
# the user actually set. The cap is a contract, not style: bin/limit-worker-
# lifetime computes (lifetime + draw) * 60 in bash arithmetic, which silently
# overflows beyond 9 digits; the wrapper rejects the same shape with the same
# message at its own CLI boundary.
#
# The grace period is deliberately NOT validated here: it reuses
# <RUNTIME>_WORKER_STOP_WAIT_SECS, which supervisor itself parses leniently —
# the wrapper only looks at it in managed mode, after the exec pass-through.
#
# Usage:
#   validate_worker_lifetime_vars <RUNTIME_PREFIX>
#   e.g. validate_worker_lifetime_vars PYTHON
validate_worker_lifetime_vars() {
    local prefix="${1:?runtime prefix required}"
    local _var _value
    for _var in "${prefix}_WORKER_MAX_LIFETIME" "${prefix}_WORKER_MAX_LIFETIME_JITTER"; do
        _value="${!_var}"
        if ! [[ "${_value}" =~ ^(0|[1-9][0-9]{0,8})$ ]]; then
            echo "[ENTRYPOINT] Error: ${_var} must be a plain integer without leading zeros, at most 9 digits (minutes), got: '${_value}'." >&2
            exit 1
        fi
    done
    unset _var _value

    # A budget without a worker command does nothing — it does NOT enable
    # worker mode (only <RUNTIME>_WORKER_COMMAND does). Say so instead of
    # failing, so one shared env file can carry the setting to the worker
    # container of a stack while the web container reads it as inert.
    local _lifetime_var="${prefix}_WORKER_MAX_LIFETIME"
    if [ "${CONTAINER_MODE}" != "worker" ] && [ "${!_lifetime_var}" != "0" ]; then
        echo "[ENTRYPOINT] INFO: ${prefix}_WORKER_MAX_LIFETIME is set, but CONTAINER_MODE is '${CONTAINER_MODE}' — worker lifetime recycling only applies in worker mode (set ${prefix}_WORKER_COMMAND to use it)."
    fi
    unset _lifetime_var
}

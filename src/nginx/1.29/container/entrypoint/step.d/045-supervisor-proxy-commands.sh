#!/bin/bash

# Local proxy backends (PROXY_<KEY>_COMMAND) — one supervised program per key,
# rendered from templates/supervisor/proxy-command.program.conf (outside the
# conf.d template directory: step 040 deletes and re-renders every *.conf
# there, see write_proxy_command_programs in util.d/proxy-command.sh).
#
# The guard keeps the step silent when it has nothing to do: boots without any
# PROXY_*_COMMAND variable — proxy mode or not — must stay byte-identical to
# before (no new log lines, no proxy-*.conf files). write_proxy_command_programs
# loops over proxy_command_keys and produces nothing when that loop is empty,
# so the only visible change is one [ENTRYPOINT.proxy] line per command key.
if [[ "${CONTAINER_MODE}" == "proxy" ]] && [[ "${feature_registry}" == *"supervisor"* ]]; then
    write_proxy_command_programs
fi

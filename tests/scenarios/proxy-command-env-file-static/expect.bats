#!/usr/bin/env bats
# Tier 3 — proxy-command-env-file-static: the ghost command from the custom
# env file left a static boot completely untouched.
#
# The golden (Tier 2) pins the capture bytes (exit code 0, mode static, no
# proxy-ghost program in supervisor.conf, no PROXY_GHOST_* defaults in
# vars.sh, no "Local backend" boot-log line); THIS tier pins the live
# behavior: the static boot answers on / and supervisor lists no proxy
# program at all. docker-logs scans follow the established pattern of
# env-file-feat-marker / legacy-* (docker logs merges the container's
# streams; the greps here are order-independent).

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

@test "the static boot serves the default page on / (the env file changed nothing)" {
    # The default static page answers 200 — the boot reached its normal
    # static end instead of aborting over the ghost command's missing port.
    [ "$(nl_int_curl_status "/")" == "200" ]
}

@test "the custom env file arrived, but supervised no proxy program" {
    # Positive control FIRST: the custom-env pass really loaded the file —
    # without the load line the absence assertions below would be vacuous
    # (a broken mount never delivers the ghost command either).
    run docker logs "${NL_INT_CONTAINER}" 2>&1
    [ "${status}" -eq 0 ]
    [[ "${output}" == *"[ENTRYPOINT.custom-env] Loading: /container/custom/env/10-ghost-backend.env"* ]]

    # No proxy-ghost program in supervisor, and no program file either:
    run docker exec "${NL_INT_CONTAINER}" supervisorctl status
    [ "${status}" -eq 0 ]
    [[ "${output}" == *crash-on-fatal* ]]
    [[ "${output}" == *nginx* ]]
    [[ "${output}" != *proxy-ghost* ]]
    run docker exec "${NL_INT_CONTAINER}" bash -c \
        "test ! -e /etc/supervisor/conf.d/proxy-ghost.conf"
    [ "${status}" -eq 0 ]
}

@test "the boot log carries no local-backend line and no port abort" {
    # The mode gate's boot-log side: static mode never announces a local
    # backend and never aborts over the ghost command's missing port.
    run docker logs "${NL_INT_CONTAINER}" 2>&1
    [ "${status}" -eq 0 ]
    [[ "${output}" != *"[ENTRYPOINT.proxy] Local backend"* ]]
    [[ "${output}" != *"PROXY_GHOST_PORT is not set"* ]]
}

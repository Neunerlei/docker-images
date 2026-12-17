#!/usr/bin/env bats
# Tier 3 — proxy-command-env-file-proxy: the env-file command key is a full
# citizen of the contract in an already-proxy-mode container.
#
# The golden (Tier 2) pins the rendered bytes (the program file with the
# DEFAULT stopwaitsecs=10, the /x location block with the defaulted loopback
# upstream, the defaults in the variable snapshot); THIS tier pins the live
# behavior: nginx really proxies /x/ to the supervised backend.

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

@test "GET /x/ answers 200 from the env-file backend (test header + body)" {
    [ "$(nl_int_curl_status "/x/")" == "200" ]
    # Only the mounted backend script produces these — a missing default
    # (PROXY_X_CONTAINER would stay unset and the location would render an
    # empty upstream host) would answer 502 instead.
    [ "$(nl_int_curl_header "/x/" "" "X-Nl-Test-Backend")" == "X-Nl-Test-Backend: proxy-command" ]
    run docker exec "${NL_INT_CONTAINER}" curl -sS --max-time 5 "http://127.0.0.1:80/x/"
    [ "${status}" -eq 0 ]
    [ "${output}" == "nl-test proxy-command backend" ]
}

@test "supervisor runs the env-file program proxy-x beside nginx and the web location" {
    run docker exec "${NL_INT_CONTAINER}" supervisorctl status proxy-x
    [ "${status}" -eq 0 ]
    [[ "${output}" =~ ^proxy-x[[:space:]]+RUNNING ]]
    # Positive control: the container-env key's location coexists — nginx is
    # up beside it, and the rendered config still carries the /web location.
    run docker exec "${NL_INT_CONTAINER}" supervisorctl status nginx
    [ "${status}" -eq 0 ]
    [[ "${output}" =~ ^nginx[[:space:]]+RUNNING ]]
}

@test "nginx renders /x/ onto the loopback backend port 8082" {
    run docker exec "${NL_INT_CONTAINER}" nginx -T
    [ "${status}" -eq 0 ]
    # The env-file key's location, upstreamed to the DEFAULTED loopback host:
    [[ "${output}" == *"set \$upstream http://127.0.0.1:8082;"* ]]
    [[ "${output}" == *"location /x"* ]]
    # And the container-env key's own location is still there beside it:
    [[ "${output}" == *"location /web"* ]]
}

@test "/etc/supervisor/conf.d/proxy-x.conf carries the env-file command with the 10s default" {
    run --separate-stderr docker exec -i "${NL_INT_CONTAINER}" bash -s <<'PROGRAM'
cat /etc/supervisor/conf.d/proxy-x.conf
PROGRAM
    [ "${status}" -eq 0 ]
    # The env file set no PROXY_X_STOP_WAIT_SECS: the program file must show
    # the DEFAULT — proof the env-file key got its default like any other.
    [ "${output}" == "[program:proxy-x]
command=gosu www-data python3 /nl-backend/server.py 8082
stdout_logfile=/dev/stdout
stdout_logfile_maxbytes=0
stderr_logfile=/dev/stderr
stderr_logfile_maxbytes=0
autostart=true
autorestart=true
startsecs=5
startretries=3
stopwaitsecs=10" ]
}

#!/usr/bin/env bats
# Tier 3 — proxy-command: a PROXY_<KEY>_COMMAND backend actually runs inside
# the container, supervised as www-data, and nginx proxies to it on loopback.
#
# The golden (Tier 2) pins the rendered bytes (the program file, the location
# block, the default-carrying variable snapshot); THIS tier pins the live
# behavior: the supervised program is RUNNING, the process really runs as
# uid 33, and a request through nginx is answered BY THE BACKEND (the
# X-Nl-Test-Backend header and the body marker can only be produced by the
# mounted script, never by nginx itself).
#
# Every assertion carries a positive control so a broken exec path or an
# accidentally-stripped feature cannot make it pass vacuously.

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

@test "GET / through nginx answers 200 from the local backend (marker body + test header)" {
    [ "$(nl_int_curl_status "/")" == "200" ]
    # The body marker: only the mounted backend script produces it — nginx in
    # front of a dead upstream would answer 502, nginx's own static root
    # would answer with HTML, neither can produce this plain-text line.
    run docker exec "${NL_INT_CONTAINER}" curl -sS --max-time 5 "http://127.0.0.1:80/"
    [ "${status}" -eq 0 ]
    [ "${output}" == "nl-test proxy-command backend" ]
    # The header the http.txt capture section records (collect_http keeps
    # X-Nl-Test-*): compared as the full line, not grep'd, so an empty or
    # renamed header cannot slip through.
    [ "$(nl_int_curl_header "/" "" "X-Nl-Test-Backend")" == "X-Nl-Test-Backend: proxy-command" ]
}

@test "supervisor runs the proxy-app program (and nginx beside it as the control)" {
    # The program name is the LOWERCASED key: PROXY_APP_COMMAND -> proxy-app.
    # supervisorctl pads the name column even for a single-program status,
    # so the state is matched by regex, not by an exact-prefix glob.
    run docker exec "${NL_INT_CONTAINER}" supervisorctl status proxy-app
    [ "${status}" -eq 0 ]
    [[ "${output}" =~ ^proxy-app[[:space:]]+RUNNING ]]
    # Positive control: the same supervisorctl call against nginx — if the
    # exec path or the supervisor socket were broken, this would fail too.
    run docker exec "${NL_INT_CONTAINER}" supervisorctl status nginx
    [ "${status}" -eq 0 ]
    [[ "${output}" =~ ^nginx[[:space:]]+RUNNING ]]
}

@test "the backend process runs as uid 33 (www-data), via supervisor's pid and /proc" {
    # `ps` is not installed in the image: the pid comes from supervisorctl,
    # the uid from the kernel's own bookkeeping in /proc/<pid>/status (real,
    # effective, saved-set and fs uid — gosu www-data makes them all 33).
    run docker exec "${NL_INT_CONTAINER}" supervisorctl pid proxy-app
    [ "${status}" -eq 0 ]
    # Positive control part 1: a REAL numeric pid came back (a supervisor
    # that never started the program would print an error, not a number).
    [[ "${output}" =~ ^[0-9]+$ ]]
    local pid="${output}"
    run docker exec "${NL_INT_CONTAINER}" bash -c "grep '^Uid:' /proc/${pid}/status"
    [ "${status}" -eq 0 ]
    # Positive control part 2: the Uid line exists and names 33 in all four
    # positions — the program really changed uid, it is not still root.
    [ "${output}" == $'Uid:\t33\t33\t33\t33' ]
}

@test "/etc/supervisor/conf.d/proxy-app.conf is exactly the contract program definition" {
    # Contract item 6, pinned live on the rendered file (the golden pins the
    # same bytes via the supervisor.conf capture section): gosu www-data
    # command, /dev/stdout + /dev/stderr redirects, autostart/autorestart,
    # startsecs=5, startretries=3, and the stopwaitsecs DEFAULT of 10 (the
    # env file sets no PROXY_APP_STOP_WAIT_SECS — the default was applied).
    # No user= line, no priority line.
    run --separate-stderr docker exec -i "${NL_INT_CONTAINER}" bash -s <<'PROGRAM'
cat /etc/supervisor/conf.d/proxy-app.conf
PROGRAM
    [ "${status}" -eq 0 ]
    [ "${stderr}" == "" ]
    [ "${output}" == "[program:proxy-app]
command=gosu www-data python3 /nl-backend/server.py 8081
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

@test "nginx renders the location block pointing at the loopback backend port" {
    run docker exec "${NL_INT_CONTAINER}" nginx -T
    [ "${status}" -eq 0 ]
    # The rendered upstream: the DEFAULTED PROXY_APP_CONTAINER (127.0.0.1)
    # and the user-set PROXY_APP_PORT (8081).
    [[ "${output}" == *"set \$upstream http://127.0.0.1:8081;"* ]]
}

@test "the exported snapshot carries the applied defaults the user never set" {
    # The env file sets NEITHER PROXY_APP_CONTAINER nor
    # PROXY_APP_STOP_WAIT_SECS: both values in the snapshot are what
    # apply_proxy_command_defaults applied (tracked through default_var).
    run docker exec "${NL_INT_CONTAINER}" \
        grep -E '^export PROXY_APP_(CONTAINER|STOP_WAIT_SECS)=' /container/work/container-vars.sh
    [ "${status}" -eq 0 ]
    [ "${lines[0]}" == "export PROXY_APP_CONTAINER=127.0.0.1" ]
    [ "${lines[1]}" == "export PROXY_APP_STOP_WAIT_SECS=10" ]
    [ "${#lines[@]}" -eq 2 ]
}

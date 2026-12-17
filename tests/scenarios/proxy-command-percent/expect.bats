#!/usr/bin/env bats
# Tier 3 — proxy-command-percent: a command containing "%" is supervised
# successfully — the escape round-trips.
#
# The golden (Tier 2) pins the ESCAPED bytes of the program file; THIS tier
# pins the live behavior: supervisor accepted the configuration (the program
# is RUNNING — a refused configuration would crash-loop the whole container),
# nginx reaches the backend (the X-Nl-Test-Backend header can only be
# produced by the mounted script), and the rendered program file really ends
# in the escaped "100%%".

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

@test "GET / through nginx answers 200 from the backend (test header proves the round-trip)" {
    [ "$(nl_int_curl_status "/")" == "200" ]
    # The header: only the mounted backend script produces it. If supervisor
    # had executed the command with a corrupted argument (or not at all),
    # the upstream would be dead and nginx would answer 502.
    [ "$(nl_int_curl_header "/" "" "X-Nl-Test-Backend")" == "X-Nl-Test-Backend: proxy-command" ]
}

@test "supervisor runs the proxy-app program beside nginx (positive control)" {
    # A supervisor that refused its configuration over the raw "%" would take
    # the whole container down — RUNNING here IS the escape's live proof.
    run docker exec "${NL_INT_CONTAINER}" supervisorctl status proxy-app
    [ "${status}" -eq 0 ]
    [[ "${output}" =~ ^proxy-app[[:space:]]+RUNNING ]]
    run docker exec "${NL_INT_CONTAINER}" supervisorctl status nginx
    [ "${status}" -eq 0 ]
    [[ "${output}" =~ ^nginx[[:space:]]+RUNNING ]]
}

@test "/etc/supervisor/conf.d/proxy-app.conf carries the command with % escaped and the PCT reference literal" {
    # The file's bytes, exactly: the raw % is escaped (100%%), the ${PCT}
    # reference is NOT replaced at boot (PCT=50% must not appear here — the
    # rendering is restricted to the program's own placeholders). Pinned on
    # the whole command= line so neither the escape nor the literal
    # reference can drift.
    run --separate-stderr docker exec -i "${NL_INT_CONTAINER}" bash -s <<'PROGRAM'
grep '^command=' /etc/supervisor/conf.d/proxy-app.conf
PROGRAM
    [ "${status}" -eq 0 ]
    [ "${output}" == "command=gosu www-data sh -c 'exec python3 /nl-backend/server.py 8081 100%% \${PCT}'" ]
}

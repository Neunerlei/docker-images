#!/usr/bin/env bats
# Tier 1 — util.d/mask-var.sh
#
# Target: mask_var — the log-output helper behind the
# " - Exporting variable: NAME="…"" boot-log lines (step.d/050-export-vars.sh
# and step.d/090-export-custom-vars.sh). It keeps secret-looking values out of
# the log by matching the variable NAME — never the value — against a keyword
# list, as a substring match. A match is masked ENTIRELY: no first/last-two
# character preview, because a preview would confirm the value's length and,
# for short values, leave only a handful of candidates.

load helpers

setup() {
    nl_unit_sandbox
    nl_unit_source "util.d/mask-var.sh"
}

teardown() {
    nl_unit_teardown
}

@test "masks a name containing each secret keyword" {
    # One keyword per iteration: a dropped or renamed keyword fails with its
    # own message instead of one anonymous mismatch. Keep this list in sync
    # with the regex in util.d/mask-var.sh.
    local keyword masked
    for keyword in TOKEN KEY PRIVATE SECRET PASS AUTH CREDENTIAL SALT; do
        masked="$(mask_var "MY_${keyword}" "some-value")"
        [ "${masked}" == "**** [masked]" ]
    done
}

@test "masks a bare SALT name and SALT as a substring of a longer name" {
    local masked
    masked="$(mask_var "SALT" "hT9xP2mQ")"
    [ "${masked}" == "**** [masked]" ]
    masked="$(mask_var "APP_SALT" "hT9xP2mQ")"
    [ "${masked}" == "**** [masked]" ]
}

@test "a masked value is replaced exactly: no value and no length preview" {
    # Exact-equality assert, not a prefix match: any future preview format
    # (e.g. first/last two characters) fails here even if it keeps the
    # "[masked]" marker.
    local masked
    masked="$(mask_var "PASSWORD_SALT" "verysecret")"
    [ "${masked}" == "**** [masked]" ]
}

@test "over-masks names that merely contain a keyword (by design)" {
    # The substring match is deliberately over-broad: NGINX_KEY_PATH is a
    # path, not a secret, and is still masked (the boot-log goldens pin the
    # same behavior). Better a masked path than a leaked key.
    local masked
    masked="$(mask_var "NGINX_KEY_PATH" "/container/run/ssl/key.pem")"
    [ "${masked}" == "**** [masked]" ]
}

@test "does not mask a clean name even when the value looks secret" {
    # The match is on the NAME only — masking on values would grep every
    # boot log's variable values.
    local out
    out="$(mask_var "MY_SETTING" "my-token-123")"
    [ "${out}" == "my-token-123" ]
}

@test "passes non-sensitive names through unchanged" {
    local out
    out="$(mask_var "CONTAINER_MODE" "supervisor")"
    [ "${out}" == "supervisor" ]
    # Empty values stay empty — no placeholder noise for empty variables.
    out="$(mask_var "EMPTY_VAR" "")"
    [ -z "${out}" ]
}

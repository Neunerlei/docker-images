# 4.6 Unit Tier Example

One bats file in full, runnable as written inside the throwaway image of [`04-06-unit-tier.md`](04-06-unit-tier.md). It tests `src/_common/v1/container/entrypoint/util.d/default-var.sh`, whose `default_var NAME VALUE` helper backs the whole environment pipeline.

```bash
# tests/unit/default-var.bats
# Subject: src/_common/v1/container/entrypoint/util.d/default-var.sh
# Runs inside the throwaway image; the entrypoint is bypassed.

setup() {
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/util.d/default-var.sh
}

@test "default_var sets and exports a missing variable" {
  unset MAX_UPLOAD_SIZE
  default_var MAX_UPLOAD_SIZE "100M"
  [ "${MAX_UPLOAD_SIZE}" = "100M" ]
}

@test "default_var records what it set and recomputes it" {
  unset MAX_UPLOAD_SIZE
  default_var MAX_UPLOAD_SIZE "100M"
  default_var MAX_UPLOAD_SIZE "200M"
  [ "${MAX_UPLOAD_SIZE}" = "200M" ]
}

@test "default_var never overwrites a user-set value" {
  export MAX_UPLOAD_SIZE=500M
  default_var MAX_UPLOAD_SIZE "100M"
  [ "${MAX_UPLOAD_SIZE}" = "500M" ]
}

@test "default_var treats a value equal to its default as not set" {
  unset NGINX_CLIENT_MAX_BODY_SIZE
  default_var NGINX_CLIENT_MAX_BODY_SIZE "100M"
  default_var NGINX_CLIENT_MAX_BODY_SIZE "500M"
  [ "${NGINX_CLIENT_MAX_BODY_SIZE}" = "500M" ]
}
```

Load-bearing lines:

- `setup()` sources exactly one file. Nothing boots; no Docker call happens anywhere in the file.
- The first test calls `default_var` directly and does not use bats `run`. bats executes a `run` command in a subshell, so an export inside it would not reach the test.
- The third test is the user-value promise of `docs/contributing.md` › "The environment pipeline (step.d/015-environment.sh)": a user-set value survives every pass.
- The fourth test is the documented ambiguity. A value equal to the current default is indistinguishable from an untouched default, so it is recomputed (`docs/common.md` › "Environment Files", caveat 2).

A file like `common-env.bats` follows the same shape. Its `setup()` sets `entrypoint_dir` to `/container/entrypoint` first, because `common-env.sh` requires it, and then sources `common-env.sh`.

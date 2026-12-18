# shellcheck shell=bash disable=SC1091,SC2030,SC2031,SC2016
# (why: the subject is sourced from inside the image (SC1091); every @test is an isolated shell by design (SC2030/SC2031); template fixtures are single-quoted literals on purpose (SC2016).)
# tests/unit/render-template.bats
# Subject: src/_common/v1/container/entrypoint/util.d/render-template*.sh
#   — the engine, util.d/render-template-string-with.sh
# Runs inside the throwaway image; the entrypoint is bypassed.
#
# The template rendering engine (docs/common.md › "Templating",
# docs/contributing.md › "Template Rendering Engine"): ${VAR} substitution
# from the exported environment, shell-native, safe against injection, with
# the [[DEBUG_VARS]] marker for troubleshooting. setup sources exactly one
# shipped file — the engine, the only file whose functions work standalone.
# The file-write wrapper render-template-with.sh is a second subject here,
# sourced by its own tests (not by setup): it calls nothing but the engine
# and dirname, so its [[DEBUG_VARS]] contract — the abort must stop the
# caller with the engine's exit code and write no output file
# (docs/common.md › "Templating") — is observable without a dependency web.
# The remaining wrappers (render-template.sh, render-template-string.sh,
# render-filtered-templates-in-dir.sh) call sibling libraries the unit
# isolation rules forbid sourcing, so they stay composition, and their
# behaviour is contract territory.

setup() {
  # Skip when the subject library is not in this image (a downstream
  # derivative may not ship it); the reason names the missing path.
  if [ ! -e /container/entrypoint/util.d/render-template-string-with.sh ]; then
    skip "subject not in image: /container/entrypoint/util.d/render-template-string-with.sh"
  fi
  # State that a function writes goes into a temporary directory that
  # setup() creates and teardown() removes: the template files live here.
  NL_TEST_TMP_DIR="$(mktemp -d /tmp/nl-test-unit-render-template-XXXXXX)"
  export NL_TEST_TMP_DIR
  # Source only the file under test. A unit test runs before any boot:
  # /container/work/container-vars.sh does not exist, so the wrapper bash
  # sources nothing (see "The wrapper-bash constraint").
  source /container/entrypoint/util.d/render-template-string-with.sh
}

teardown() {
  if [ -n "${NL_TEST_TMP_DIR:-}" ]; then
    rm -rf "${NL_TEST_TMP_DIR}"
  fi
}

# This bats-core build ships no assertion library: a failing assertion is a
# command that returns non-zero, and bats renders its TAP failure block from
# whatever that command printed to stderr. The helpers below print
# "expected / actual" first, so every failure message names both values.
fail_test() {
  printf '%s\n' "${1:-assertion failed}" >&2
  return 1
}

render_fixture() {
  # $1 the template content, $2... the "VAR=value" pairs the rendering
  # should substitute. Prints the rendered output.
  local content="$1"
  shift
  local template="${NL_TEST_TMP_DIR}/fixture.tpl"
  printf '%s' "${content}" > "${template}"
  local vars=""
  local pair
  for pair in "$@"; do
    export "${pair?}"
    vars="${vars}${vars:+ }${pair%%=*}"
  done
  render_template_string_with "${vars}" "${template}"
}

@test "render_template_string_with substitutes the listed placeholders" {
  export NGINX_PORT=8080
  out="$(render_fixture 'listen ${NGINX_PORT};' 'NGINX_PORT')"
  [ "${out}" = "listen 8080;" ] || fail_test "expected: 'listen 8080;', actual: '${out}'"
}

@test "render_template_string_with substitutes the same placeholder twice" {
  export APP_NAME=demo
  out="$(render_fixture '${APP_NAME} says: hello from ${APP_NAME}!' 'APP_NAME')"
  [ "${out}" = "demo says: hello from demo!" ] || fail_test "expected both occurrences replaced, actual: '${out}'"
}

@test "render_template_string_with keeps placeholders that are not in the list" {
  # Selective substitution: only the listed variable names are replaced.
  export LISTED_VAR=yes
  out="$(render_fixture '${LISTED_VAR} ${UNLISTED_VAR}' 'LISTED_VAR')"
  [ "${out}" = "yes \${UNLISTED_VAR}" ] || fail_test "expected: 'yes \${UNLISTED_VAR}', actual: '${out}'"
}

@test "render_template_string_with inserts the value literally" {
  # "Safe against injection attacks" (docs/contributing.md › 5): a value
  # with shell-significant characters must land as-is.
  export WEIRD_VALUE='a $b "c" %s \d ${LISTED_VAR}'
  out="$(render_fixture 'value: ${WEIRD_VALUE}; end' 'WEIRD_VALUE')"
  [ "${out}" = 'value: a $b "c" %s \d ${LISTED_VAR}; end' ] \
    || fail_test "expected the value inserted literally, actual: '${out}'"
}

@test "render_template_string_with expands a value's placeholder when that variable comes later in the list" {
  # The list is walked left to right; a value inserted by an EARLIER
  # variable is still subject to the LATER variables' replacement. This is
  # why util.d/proxy-command.sh renders its command variable LAST ("nothing
  # is substituted after the command text is inserted").
  export A_VAL='x${B_VAL}y'
  export B_VAL=REPLACED
  out="$(render_fixture '${A_VAL}' 'A_VAL' 'B_VAL')"
  [ "${out}" = "xREPLACEDy" ] || fail_test "expected: 'xREPLACEDy' (B_VAL comes later), actual: '${out}'"
}

@test "render_template_string_with keeps a value's placeholder when that variable came earlier in the list" {
  export A_VAL='x${B_VAL}y'
  export B_VAL=REPLACED
  out="$(render_fixture '${A_VAL}' 'B_VAL' 'A_VAL')"
  [ "${out}" = 'x${B_VAL}y' ] || fail_test "expected: 'x\${B_VAL}y' (A_VAL comes last), actual: '${out}'"
}

@test "render_template_string_with handles a template without a trailing newline" {
  export NAME_VAL=x
  printf 'no-newline-end' > "${NL_TEST_TMP_DIR}/fixture.tpl"
  line_count="$(render_template_string_with 'NAME_VAL' "${NL_TEST_TMP_DIR}/fixture.tpl" | wc -l)"
  [ "${line_count}" = "1" ] || fail_test "expected: 1 output line for a template without a trailing newline, actual: ${line_count}"
}

@test "render_template_string_with preserves a multi-line template" {
  export V_ONE=1
  export V_TWO=2
  out="$(render_fixture 'a=${V_ONE}
b=${V_TWO}
c=plain
' 'V_ONE' 'V_TWO')"
  [ "${out}" = "a=1
b=2
c=plain" ] || fail_test "expected every line preserved and substituted, actual: '${out}'"
}

@test "render_template_string_with fails loudly on a missing template" {
  run render_template_string_with 'ANY_VAR' "${NL_TEST_TMP_DIR}/missing.tpl"
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"Template file not found"*) ;;
    *) fail_test "expected the missing-template error, actual output: '${output}'" ;;
  esac
}

@test "render_template_string_with returns an empty-var-list template as-is with a warning" {
  printf 'nothing ${HERE}\n' > "${NL_TEST_TMP_DIR}/fixture.tpl"
  run render_template_string_with '' "${NL_TEST_TMP_DIR}/fixture.tpl"
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status}"
  case "${output}" in
    *"There are no variables to substitute"*) ;;
    *) fail_test "expected the empty-var-list warning, actual output: '${output}'" ;;
  esac
}

@test "render_template_string_with aborts on the [[DEBUG_VARS]] marker and lists the variables" {
  # docs/common.md › "Templating": [[DEBUG_VARS]] makes the entrypoint print
  # every substitutable variable with its value and exit.
  export DEBUG_ONE=alpha
  printf 'list:\n[[DEBUG_VARS]]\n' > "${NL_TEST_TMP_DIR}/fixture.tpl"
  run render_template_string_with 'DEBUG_ONE' "${NL_TEST_TMP_DIR}/fixture.tpl"
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${output}" in
    *"DEBUG_VARS detected in template:"*) ;;
    *) fail_test "expected the DEBUG_VARS notice, actual output: '${output}'" ;;
  esac
  case "${output}" in
    *'${DEBUG_ONE} = alpha'*) ;;
    *) fail_test "expected the variable dump to contain the value, actual output: '${output}'" ;;
  esac
}

# render_template_with (util.d/render-template-with.sh) — the file-write
# wrapper around the engine above.

@test "render_template_with exits 1 on a [[DEBUG_VARS]] template, writes no output file and prints the dump on stderr" {
  # docs/common.md › "Templating": [[DEBUG_VARS]] makes the entrypoint print
  # every substitutable variable with its value and exit — the boot stops
  # instead of continuing past an empty output file. --separate-stderr keeps
  # the dump assertions on the stream the dump is printed to ($output would
  # merge both streams).
  if [ ! -e /container/entrypoint/util.d/render-template-with.sh ]; then
    skip "subject not in image: /container/entrypoint/util.d/render-template-with.sh"
  fi
  source /container/entrypoint/util.d/render-template-with.sh
  export DEBUG_WRAPPER_ONE=alpha
  printf 'line one\n[[DEBUG_VARS]]\nline three\n' > "${NL_TEST_TMP_DIR}/fixture.tpl"
  local output_file="${NL_TEST_TMP_DIR}/rendered.out"
  run --separate-stderr render_template_with 'DEBUG_WRAPPER_ONE' "${NL_TEST_TMP_DIR}/fixture.tpl" "${output_file}"
  [ "${status}" = "1" ] || fail_test "expected status: 1, actual: ${status}"
  case "${stderr}" in
    *"DEBUG_VARS detected in template:"*) ;;
    *) fail_test "expected the DEBUG_VARS dump header on stderr, actual stderr: '${stderr}'" ;;
  esac
  case "${stderr}" in
    *'${DEBUG_WRAPPER_ONE} = alpha'*) ;;
    *) fail_test "expected the variable dump on stderr to contain the value, actual stderr: '${stderr}'" ;;
  esac
  [ ! -e "${output_file}" ] || fail_test "expected no output file to be written, found: '${output_file}'"
}

@test "render_template_with renders a template without the marker as before" {
  if [ ! -e /container/entrypoint/util.d/render-template-with.sh ]; then
    skip "subject not in image: /container/entrypoint/util.d/render-template-with.sh"
  fi
  source /container/entrypoint/util.d/render-template-with.sh
  export DEBUG_WRAPPER_TWO=beta
  printf 'value: ${DEBUG_WRAPPER_TWO}\n' > "${NL_TEST_TMP_DIR}/fixture.tpl"
  local output_file="${NL_TEST_TMP_DIR}/rendered.out"
  run render_template_with 'DEBUG_WRAPPER_TWO' "${NL_TEST_TMP_DIR}/fixture.tpl" "${output_file}"
  [ "${status}" = "0" ] || fail_test "expected status: 0, actual: ${status}"
  [ "$(cat "${output_file}")" = "value: beta" ] \
    || fail_test "expected the rendered content in the output file, actual: '$(cat "${output_file}")'"
}

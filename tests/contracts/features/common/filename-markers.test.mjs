// Builds: nginx
// Spec: docs/common.md › "Filename Markers"
// Spec: docs/migration/2026-11-17-environment-pipeline.md › "What Changed"
// Tests: prod, env-*, and mode-* markers select custom files by AND groups in a production boot
// Tests: the https marker selects files when the service protocol is https
// Tests: feat-* markers select env files by the image feature registry

// Feature contract for the file name markers.
//
// Documentation promises (docs/common.md › "Filename Markers"):
// - "Loading conditions live in filenames … Applies to custom snippets, env
//   files and entrypoint hooks — not to core template overrides."
// - "`.` splits the filename into AND-groups; every group containing a known
//   marker must be satisfied. `-or-` builds OR clauses inside one group.
//   Non-marker groups (like `conf`, `ini`, `sh`) are ignored."
// - The marker table: `prod` / `dev` (ENVIRONMENT is production /
//   development), `env-*` (ENVIRONMENT matches; env-prod/env-dev alias
//   production/development, custom values like env-staging work), `mode-*`
//   (CONTAINER_MODE matches), `https` (DOCKER_SERVICE_PROTOCOL=https).
//
// The selection is asserted on the rendered custom snippets directory
// /etc/nginx/snippets/custom.d/ (the documented target of the "NGINX
// Snippets" section): a selected file is rendered there under its own name, a
// file whose markers do not satisfy is not. The boot runs with
// ENVIRONMENT=production and DOCKER_SERVICE_PROTOCOL=http (the defaults); the
// second boot adds DOCKER_PROJECT_PROTOCOL=https, which DOCKER_SERVICE_PROTOCOL
// defaults to. Filenames avoid marker substrings outside their marker groups,
// because every AND-group containing a known marker must be satisfied.
//
// The https boot generates self-signed certificates (no certs shipped) — the
// documented warning of docs/common.md › "SSL Certificates" is part of that
// boot's warning set. The mode markers use the documented nginx mode names
// (docs/common.md › "Container Modes": `proxy` / `static` for the nginx
// image); this boot is static.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { envOf, waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

const RENDERED_DIR = '/etc/nginx/snippets/custom.d';
const WARNING_SELF_SIGNED = 'WARNING: No custom SSL certificates found in /container/custom/certs. Generating self-signed certificates.';

// Every file's marker groups, and the expected selection in a production
// static-mode boot with plain HTTP (the second boot flips https on).
const MARKER_FILES = [
  // Unconditional: no marker group at all.
  { name: '01-plain.conf', selectedPlain: true, selectedHttps: true },
  // prod: ENVIRONMENT is production.
  { name: '02-main.prod.conf', selectedPlain: true, selectedHttps: true },
  // dev: ENVIRONMENT is development — not satisfied in production.
  { name: '03-alt.dev.conf', selectedPlain: false, selectedHttps: false },
  // env-* with a custom value: ENVIRONMENT is production, not staging.
  { name: '04-stage.env-staging.conf', selectedPlain: false, selectedHttps: false },
  // env-* alias: env-prod matches production.
  { name: '05-main.env-prod.conf', selectedPlain: true, selectedHttps: true },
  // mode-* with the nginx static mode.
  { name: '06-static.mode-static.conf', selectedPlain: true, selectedHttps: true },
  // mode-* with the web mode of the runtime images — not this build's mode.
  { name: '07-web.mode-web.conf', selectedPlain: false, selectedHttps: false },
  // AND groups: production AND https — the https group fails on plain HTTP.
  { name: '08-both.prod.https.conf', selectedPlain: false, selectedHttps: true },
  // OR clauses inside one group: production OR staging — production matches.
  { name: '09-any.prod-or-env-staging.conf', selectedPlain: true, selectedHttps: true },
  // OR clauses, none satisfied: dev OR staging in a production boot.
  { name: '10-none.dev-or-env-staging.conf', selectedPlain: false, selectedHttps: false },
  // https marker alone.
  { name: '11-tls.https.conf', selectedPlain: false, selectedHttps: true },
];

function snippetContent(name) {
  return `add_header X-Nl-Marker "${name}" always;\n`;
}

function markerSetup(withHttpsFile) {
  const files = {};
  for (const file of MARKER_FILES) {
    if (file.name === '11-tls.https.conf' && !withHttpsFile) continue;
    files[`nginx/${file.name}`] = snippetContent(file.name);
  }
  return createConsumerSetup({ files, env: {} });
}

async function assertSelection(c, expectedNames) {
  const listing = await exec(c, ['bash', '-c', `ls -1 ${RENDERED_DIR}`]);
  const rendered = listing.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  assert.deepEqual(
    rendered.sort(),
    expectedNames.slice().sort(),
    [
      'docs/common.md › "Filename Markers": markers select files — a file whose AND-groups are all satisfied is '
        + `rendered into ${RENDERED_DIR}, a file whose markers do not satisfy is not.`,
      `expected exactly ${JSON.stringify(expectedNames.sort())}, got ${JSON.stringify(rendered)}`,
    ].join(' '),
  );
}

test('prod, env-*, and mode-* markers select custom files by AND groups in a production boot', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = markerSetup(false);
  const c = await startDetached({
    image,
    name: 'filename-markers-prod',
    custom: setup,
    env: { ...setup.env, ENVIRONMENT: 'production' },
  });
  try {
    await waitUntilReady(c);
    await assertSelection(
      c,
      MARKER_FILES.filter((file) => file.name !== '11-tls.https.conf' && file.selectedPlain).map((file) => file.name),
    );
    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('the https marker selects files when the service protocol is https', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  const setup = markerSetup(true);
  const c = await startDetached({
    image,
    name: 'filename-markers-https',
    custom: setup,
    // DOCKER_SERVICE_PROTOCOL defaults to the project protocol, so
    // DOCKER_PROJECT_PROTOCOL=https turns the https marker on.
    env: { ...setup.env, ENVIRONMENT: 'production', DOCKER_PROJECT_PROTOCOL: 'https' },
  });
  try {
    await waitUntilReady(c);
    await assertSelection(
      c,
      MARKER_FILES.filter((file) => file.selectedHttps).map((file) => file.name),
    );
    // Without shipped certificates the https boot generates self-signed ones
    // with the documented warning (docs/common.md › "SSL Certificates") —
    // exactly one classified line.
    assertWarningSet(await bootLog(c), [WARNING_SELF_SIGNED]);
  } finally {
    await remove(c);
  }
});

test('feat-* markers select env files by the image feature registry', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // docs/migration/2026-11-17-environment-pipeline.md › "What Changed": the
  // feature registry is decided before the env files are marker-filtered
  // (step 3 of the boot sequence), so the `feat-*` markers "keep working on
  // env files". docs/common.md › "Filename Markers" supplies the marker
  // syntax (AND-groups split by dots). This image registers the supervisor
  // feature (read from the source, as the rules allow): the file whose name
  // carries .feat-supervisor. is selected, the one naming a feature the
  // image does not register is not — the absence is the observable.
  const setup = createConsumerSetup({
    files: {
      'env/10-sup.feat-supervisor.env': 'MY_FEAT_SUPERVISOR_ENV=loaded\n',
      'env/20-missing.feat-doesnotexist.env': 'MY_FEAT_MISSING_ENV=loaded\n',
    },
    env: {},
  });
  const c = await startDetached({ image, name: 'filename-markers-feat', custom: setup, env: setup.env });
  try {
    await waitUntilReady(c);

    const loaded = await envOf(c, 'MY_FEAT_SUPERVISOR_ENV');
    assert.equal(
      loaded,
      'loaded',
      'docs/migration/2026-11-17-environment-pipeline.md › "What Changed" (docs/common.md › "Filename Markers"): the feat-* markers select env files — the .feat-supervisor.-marked env file is selected by the supervisor feature of the image and its auto-exported variable is set; expected "loaded", got:\n'
        + JSON.stringify(loaded),
    );
    const missing = await envOf(c, 'MY_FEAT_MISSING_ENV');
    assert.equal(
      missing,
      '',
      'docs/migration/2026-11-17-environment-pipeline.md › "What Changed" (docs/common.md › "Filename Markers"): the .feat-doesnotexist.-marked env file names a feature the image does not register, so it is not selected and its variable never reaches the container; expected an empty value, got:\n'
        + JSON.stringify(missing),
    );

    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

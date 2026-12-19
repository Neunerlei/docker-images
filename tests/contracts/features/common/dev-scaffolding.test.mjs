// Builds: nginx
// Spec: docs/common.md › "The ENVIRONMENT Switch"
// Spec: docs/common.md › "The Custom Directory"
// Spec: docs/nginx.md › "1.2 Per-Service Snippets (Proxy Mode Only)"
// Tests: development scaffolds the customization skeleton on an empty custom mount
// Tests: a production boot does not create the customization skeleton

// Feature contract for the dev-mode custom-directory scaffolding.
//
// Documentation promises:
// - docs/common.md › "The ENVIRONMENT Switch": ENVIRONMENT drives "the dev-mode
//   scaffolding described below"; "In development, mounting an empty
//   /container/custom directory is enough to get the full customization
//   skeleton created for you on boot, so you can discover the available
//   directories by looking at them." The customization skeleton is the tree of
//   docs/common.md › "The Custom Directory": env/, nginx/ with global/ and
//   location/, certs/, entrypoint/, plus the image-specific part the nginx
//   documentation adds for this image: nginx/proxy/ (docs/nginx.md › "1.2
//   Per-Service Snippets (Proxy Mode Only)").
// - The negative case: the scaffolding is the dev-mode scaffolding, so a
//   production boot (ENVIRONMENT unset) does not create the customization
//   skeleton directories.
//
// The empty /container/custom mount of the development test is a suite-created
// volume (the mounts field of the container helpers creates it under the suite
// namespace and registers it for cleanup): the scaffolder writes the skeleton
// as root, and a named volume is removed with `docker volume rm` whatever the
// owner of its content, so no host directory is involved. The production test
// mounts a bind directory instead (createConsumerSetup(), registered for
// cleanup): a named volume is initialized from the image's content at the
// mount path, so a consumer image that ships its own files under
// /container/custom would list directories the boot never created — a bind
// mount shadows the image path with an empty directory, so its listing shows
// only what the boot wrote. The runner removes that directory: empty when the
// boot keeps the promise, through the container-based removal (removeDir in
// tests/run.mjs empties a registered directory that holds root-owned files
// through a throwaway container) when a regressed boot has written into it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { startDetached, exec, remove } from '../../../lib/containers.mjs';
import { createConsumerSetup } from '../../../lib/consumer-setup.mjs';
import { waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

/** The directories /container/custom contains, sorted, one per line. */
async function customDirectoryEntries(c) {
  const listing = await exec(c, ['bash', '-c', 'find /container/custom -mindepth 1 -maxdepth 2 -type d | sort']);
  return listing.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

test('development scaffolds the customization skeleton on an empty custom mount', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // An empty custom directory: a fresh suite-created volume at
  // /container/custom (the mount itself provides the empty directory).
  const c = await startDetached({
    image,
    name: 'dev-scaffolding',
    env: { ENVIRONMENT: 'development' },
    mounts: [{ type: 'volume', name: 'custom-skeleton', target: '/container/custom' }],
  });
  try {
    await waitUntilReady(c);

    // The documented customization skeleton (docs/common.md › "The Custom
    // Directory"), plus the image-specific nginx/proxy/ of docs/nginx.md ›
    // "1.2 Per-Service Snippets (Proxy Mode Only)".
    const expected = [
      '/container/custom/certs',
      '/container/custom/entrypoint',
      '/container/custom/env',
      '/container/custom/nginx',
      '/container/custom/nginx/global',
      '/container/custom/nginx/location',
      '/container/custom/nginx/proxy',
    ];
    const actual = await customDirectoryEntries(c);
    const missing = expected.filter((dir) => !actual.includes(dir));
    assert.deepEqual(
      missing,
      [],
      [
        'docs/common.md › "The ENVIRONMENT Switch" / "The Custom Directory": in development, an empty /container/custom mount is enough to get the full customization skeleton created on boot, so the available directories can be discovered by looking at them.',
        `expected the skeleton directories ${JSON.stringify(expected)} to exist, missing: ${JSON.stringify(missing)}`,
        `actual directory listing:\n${actual.join('\n')}`,
      ].join('\n'),
    );
    // No documentation promise announces a warning for the dev-mode
    // scaffolding boot: the warning set (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('a production boot does not create the customization skeleton', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // An empty custom directory the image cannot initialize: a bind mount of a
  // suite-created temporary directory (createConsumerSetup(), registered for
  // cleanup). A named volume would be initialized from the image's content at
  // /container/custom, so a consumer image that ships its own files there
  // would list skeleton directories the boot never created; the bind mount
  // shadows the image path with an empty directory. The production boot
  // writes nothing, so the runner removes the empty directory with the file's
  // other resources.
  const custom = createConsumerSetup({ files: {}, env: {} });
  const c = await startDetached({
    image,
    name: 'dev-scaffolding-prod',
    mounts: [{ type: 'bind', source: custom.dir, target: '/container/custom' }],
  });
  try {
    await waitUntilReady(c);
    // The documented customization skeleton (docs/common.md › "The Custom
    // Directory"), plus the image-specific nginx/proxy/ of docs/nginx.md ›
    // "1.2 Per-Service Snippets (Proxy Mode Only)" — the same list the
    // development test above asserts.
    const skeleton = [
      '/container/custom/certs',
      '/container/custom/entrypoint',
      '/container/custom/env',
      '/container/custom/nginx',
      '/container/custom/nginx/global',
      '/container/custom/nginx/location',
      '/container/custom/nginx/proxy',
    ];
    const actual = await customDirectoryEntries(c);
    const created = skeleton.filter((dir) => actual.includes(dir));
    assert.deepEqual(
      created,
      [],
      [
        'docs/common.md › "The ENVIRONMENT Switch": the scaffolding is the dev-mode scaffolding ("In development, mounting an empty /container/custom directory is enough to get the full customization skeleton created on boot"), so a production boot does not create the skeleton.',
        `expected none of the skeleton directories ${JSON.stringify(skeleton)} to exist, created: ${JSON.stringify(created)}`,
        `actual directory listing:\n${actual.join('\n')}`,
      ].join('\n'),
    );
    // No documentation promise announces a warning for the production boot:
    // the warning set (04-03-contracts.md) is empty — [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

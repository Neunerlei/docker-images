// The ledger registry (01-01-contracts-and-stability.md): one entry per source
// file with the fields `source`, `kind`, `contract` and `test`. The coverage
// ledger (coverage-ledger.test.mjs) reads this file and applies the five rules
// of ideas/test-refactor/plan/04-03-contracts.md ("The three kinds").
//
// Completed state (phase 2a, task 2a.11): every entry carries the contract
// file name of ideas/test-refactor/plan/04-04-migration-contracts.md and the
// declared test name that maps to it — the coverage ledger asserts both. The
// structure (one entry per source file, the four fields) never changes: when
// a layer expires, its entries are removed together with its file and
// contract.
//
// Kinds:
// - layer: a compatibility layer file in src/_common/v1/container/entrypoint/legacy.d/
// - guide: a migration guide in docs/migration/
// - note:  a breaking-change note in docs/breaking-changes/
//
// Pairwise mapping (04-04, "Ledger mapping notes"): the seven layer sections
// map one layer file and its same-named guide to one contract file, so the
// registry carries both as two entries with the same `contract` and `test`.
// The stub docs/migration/migrate-to-centralized-container-dir.md is an alias
// entry: it maps to the contract of the dated guide it points to (same
// `contract` and `test` as the 2026-02-05 guide entry).

/** @typedef {{ source: string, kind: 'layer' | 'guide' | 'note', contract: string | null, test: string | null }} RegistryEntry */

export const REGISTRY = [
  // 2026-02-05 — centralized container directory (legacy mounts); the stub
  // docs/migration/migrate-to-centralized-container-dir.md is the alias entry
  // of this guide (same contract, same test).
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-02-05-migrate-to-centralized-container-dir.sh', kind: 'layer', contract: '2026-02-05-migrate-to-centralized-container-dir.test.mjs', test: 'a legacy mount path aborts the boot with the documented migration instructions' },
  { source: 'docs/migration/2026-02-05-migrate-to-centralized-container-dir.md', kind: 'guide', contract: '2026-02-05-migrate-to-centralized-container-dir.test.mjs', test: 'a legacy mount path aborts the boot with the documented migration instructions' },
  { source: 'docs/migration/migrate-to-centralized-container-dir.md', kind: 'guide', contract: '2026-02-05-migrate-to-centralized-container-dir.test.mjs', test: 'a legacy mount path aborts the boot with the documented migration instructions' },

  // 2026-11-12 — build mode marker and variables (node-nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-11-12-build-mode-marker-and-variables.sh', kind: 'layer', contract: '2026-11-12-build-mode-marker-and-variables.test.mjs', test: 'an image built with init-build-env refuses to boot with the documented error' },
  { source: 'docs/migration/2026-11-12-build-mode-marker-and-variables.md', kind: 'guide', contract: '2026-11-12-build-mode-marker-and-variables.test.mjs', test: 'an image built with init-build-env refuses to boot with the documented error' },

  // 2026-11-12 — exact command arguments (nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-11-12-exact-command-arguments.sh', kind: 'layer', contract: '2026-11-12-exact-command-arguments.test.mjs', test: 'separate command arguments keep their boundaries' },
  { source: 'docs/migration/2026-11-12-exact-command-arguments.md', kind: 'guide', contract: '2026-11-12-exact-command-arguments.test.mjs', test: 'separate command arguments keep their boundaries' },

  // 2026-11-12 — www-data home directory (nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-11-12-www-data-home-directory.sh', kind: 'layer', contract: '2026-11-12-www-data-home-directory.test.mjs', test: 'a legacy dotfile at /var/www is bridged into the www-data home with the documented warning' },
  { source: 'docs/migration/2026-11-12-www-data-home-directory.md', kind: 'guide', contract: '2026-11-12-www-data-home-directory.test.mjs', test: 'a legacy dotfile at /var/www is bridged into the www-data home with the documented warning' },

  // 2026-11-16 — proxy snippet include pattern (nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-11-16-proxy-snippet-include-pattern.sh', kind: 'layer', contract: '2026-11-16-proxy-snippet-include-pattern.test.mjs', test: 'a legacy-named proxy snippet is still included via the bridge with the documented warning' },
  { source: 'docs/migration/2026-11-16-proxy-snippet-include-pattern.md', kind: 'guide', contract: '2026-11-16-proxy-snippet-include-pattern.test.mjs', test: 'a legacy-named proxy snippet is still included via the bridge with the documented warning' },

  // 2026-11-17 — environment pipeline reordering (node-nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-11-17-environment-pipeline.sh', kind: 'layer', contract: '2026-11-17-environment-pipeline.test.mjs', test: 'the 015 and 017 step overrides run with the documented deprecation warnings and the 017 override replaces the env-file loads' },
  { source: 'docs/migration/2026-11-17-environment-pipeline.md', kind: 'guide', contract: '2026-11-17-environment-pipeline.test.mjs', test: 'the 015 and 017 step overrides run with the documented deprecation warnings and the 017 override replaces the env-file loads' },

  // 2026-12-17 — python-nginx without a compiler (python-nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-12-17-python-nginx-without-compiler.sh', kind: 'layer', contract: '2026-12-17-python-nginx-without-compiler.test.mjs', test: 'a build that compiled with the image compiler boots with the documented five-line warning' },
  { source: 'docs/migration/2026-12-17-python-nginx-without-compiler.md', kind: 'guide', contract: '2026-12-17-python-nginx-without-compiler.test.mjs', test: 'a build that compiled with the image compiler boots with the documented five-line warning' },

  // 2026-12-16 — packages installed without recommends (all four builds)
  { source: 'docs/breaking-changes/2026-12-16-apt-install-without-recommends.md', kind: 'note', contract: '2026-12-16-apt-install-without-recommends.test.mjs', test: 'patch is present, xauth is absent and less is present on the nginx build' },

  // 2026-12-16 — node-nginx on the slim base (node-nginx)
  { source: 'docs/breaking-changes/2026-12-16-node-nginx-slim-base.md', kind: 'note', contract: '2026-12-16-node-nginx-slim-base.test.mjs', test: 'the slim base keeps the documented tools and drops the buildpack-deps toolchain' },

  // 2026-12-16 — php-nginx without the webp tools (php-nginx)
  { source: 'docs/breaking-changes/2026-12-16-php-nginx-without-webp-tools.md', kind: 'note', contract: '2026-12-16-php-nginx-without-webp-tools.test.mjs', test: 'the webp command-line tools are gone and gd keeps its webp support' },
];

/**
 * Sources that are deliberately not mapped, each with a reason (04-03 rule 2:
 * excluded by an explicit exclusion list, each with a reason). A removed file
 * makes its exclusion stale and must be removed with it.
 *
 * @typedef {{ source: string, reason: string }} Exclusion
 */
export const EXCLUSIONS = [
  {
    source: 'docs/migration/README.md',
    reason: 'index of the migration guides, not a change (04-03-contracts.md rule 2)',
  },
  {
    source: 'docs/breaking-changes/README.md',
    reason: 'index of the breaking-change notes, not a change (04-03-contracts.md rule 2)',
  },
];

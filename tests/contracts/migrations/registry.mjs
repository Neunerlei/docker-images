// The ledger registry (01-01-contracts-and-stability.md): one entry per source
// file with the fields `source`, `kind`, `contract` and `test`. The coverage
// ledger (coverage-ledger.test.mjs) reads this file and applies the five rules
// of ideas/test-refactor/plan/04-03-contracts.md ("The three kinds").
//
// Skeleton state (phase 1, task 1.2.5): every entry carries the planned
// `contract` file name of ideas/test-refactor/plan/04-04-migration-contracts.md
// and `test: null`, because no migration contract exists yet. Phase 2a fills in
// `test` per entry as each contract lands (task 2a.11 completes the registry
// and turns the ledger into a gate). A phase-2a task that writes a contract
// only touches the `test` field of its entries — never the structure.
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
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-02-05-migrate-to-centralized-container-dir.sh', kind: 'layer', contract: '2026-02-05-migrate-to-centralized-container-dir.test.mjs', test: null },
  { source: 'docs/migration/2026-02-05-migrate-to-centralized-container-dir.md', kind: 'guide', contract: '2026-02-05-migrate-to-centralized-container-dir.test.mjs', test: null },
  { source: 'docs/migration/migrate-to-centralized-container-dir.md', kind: 'guide', contract: '2026-02-05-migrate-to-centralized-container-dir.test.mjs', test: null },

  // 2026-11-12 — build mode marker and variables (node-nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-11-12-build-mode-marker-and-variables.sh', kind: 'layer', contract: '2026-11-12-build-mode-marker-and-variables.test.mjs', test: null },
  { source: 'docs/migration/2026-11-12-build-mode-marker-and-variables.md', kind: 'guide', contract: '2026-11-12-build-mode-marker-and-variables.test.mjs', test: null },

  // 2026-11-12 — exact command arguments (nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-11-12-exact-command-arguments.sh', kind: 'layer', contract: '2026-11-12-exact-command-arguments.test.mjs', test: null },
  { source: 'docs/migration/2026-11-12-exact-command-arguments.md', kind: 'guide', contract: '2026-11-12-exact-command-arguments.test.mjs', test: null },

  // 2026-11-12 — www-data home directory (nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-11-12-www-data-home-directory.sh', kind: 'layer', contract: '2026-11-12-www-data-home-directory.test.mjs', test: null },
  { source: 'docs/migration/2026-11-12-www-data-home-directory.md', kind: 'guide', contract: '2026-11-12-www-data-home-directory.test.mjs', test: null },

  // 2026-11-16 — proxy snippet include pattern (nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-11-16-proxy-snippet-include-pattern.sh', kind: 'layer', contract: '2026-11-16-proxy-snippet-include-pattern.test.mjs', test: null },
  { source: 'docs/migration/2026-11-16-proxy-snippet-include-pattern.md', kind: 'guide', contract: '2026-11-16-proxy-snippet-include-pattern.test.mjs', test: null },

  // 2026-11-17 — environment pipeline reordering (node-nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-11-17-environment-pipeline.sh', kind: 'layer', contract: '2026-11-17-environment-pipeline.test.mjs', test: null },
  { source: 'docs/migration/2026-11-17-environment-pipeline.md', kind: 'guide', contract: '2026-11-17-environment-pipeline.test.mjs', test: null },

  // 2026-12-17 — python-nginx without a compiler (python-nginx)
  { source: 'src/_common/v1/container/entrypoint/legacy.d/2026-12-17-python-nginx-without-compiler.sh', kind: 'layer', contract: '2026-12-17-python-nginx-without-compiler.test.mjs', test: null },
  { source: 'docs/migration/2026-12-17-python-nginx-without-compiler.md', kind: 'guide', contract: '2026-12-17-python-nginx-without-compiler.test.mjs', test: null },

  // 2026-12-16 — packages installed without recommends (all four builds)
  { source: 'docs/breaking-changes/2026-12-16-apt-install-without-recommends.md', kind: 'note', contract: '2026-12-16-apt-install-without-recommends.test.mjs', test: null },

  // 2026-12-16 — node-nginx on the slim base (node-nginx)
  { source: 'docs/breaking-changes/2026-12-16-node-nginx-slim-base.md', kind: 'note', contract: '2026-12-16-node-nginx-slim-base.test.mjs', test: null },

  // 2026-12-16 — php-nginx without the webp tools (php-nginx)
  { source: 'docs/breaking-changes/2026-12-16-php-nginx-without-webp-tools.md', kind: 'note', contract: '2026-12-16-php-nginx-without-webp-tools.test.mjs', test: null },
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

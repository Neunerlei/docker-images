# 4.9 Documentation

Three documentation pieces ship with the suite, and they change together. The house rule of the repository, stated in `skills/neunerlei-docker-images/SKILL.md`, is the model. When image behaviour changes, update the docs and the skill in the same change. The suite applies the same rule to its own surfaces.

## `tests/README.md`

Written in phase 5, after the suite exists. Contents, in this order:

1. What the suite proves and what it does not (the purpose and boundary of the plan README, shortened).
2. Quick start: the commands of [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md), with the exit codes.
3. The layout of [`04-01-suite-layout.md`](04-01-suite-layout.md) and the placement rules.
4. How to write a contract: the anatomy of [`04-03-contracts.md`](04-03-contracts.md), the warning-set rules, and a pointer to the example files.
5. How to write a unit test: the rules of [`04-06-unit-tier.md`](04-06-unit-tier.md) and the wrapper-bash constraint.
6. The compare mode and the discovery diff of [`04-08-compare-and-discovery.md`](04-08-compare-and-discovery.md), with usage examples.
7. The stable surfaces of [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md), and the rule that a change to one of them updates this file in the same change.
8. The manual procedure for testing against a real downstream project (the D22 stand-in). `--source-image` changes the base image of the suite's own build; it cannot test a downstream image. Build that project's image from its Dockerfile instead. Run the suite against it with `--image <build>=<ref>`: the runner uses the given reference as the image under test for that build and does not build that build. Read the compare report for the differences. The procedure is prose with commands; it ships no fixtures.

## Testing section of `docs/contributing.md`

The section exists as a placeholder today: it says the suite is being rebuilt. Phase 5 rewrites it. Contents:

1. What the suite is, for a contributor who changes `src/`: the one command to run, and what a red contract means.
2. The three contract kinds and the rule that a behaviour change ships with its documentation and its contract.
3. The unit tier: what it covers and how to run it.
4. When to update `tests/`: a new documented behaviour gets a contract; a stable-surface change updates `tests/README.md`.
5. A pointer to `tests/README.md` for everything else. The section stays short; `tests/README.md` is the reference.

## Skill pointer

`skills/neunerlei-docker-images/SKILL.md` gains a short pointer section. The section says three things: the repository ships a test suite under `tests/`; a behaviour change comes with a contract; `tests/README.md` is the entry point. The section is a pointer, not a copy — the skill already links to the human docs, and the suite doc lives in the repository.

## The house rule

Both pieces change together, and the change that touches a stable suite surface updates `tests/README.md` in the same change. The reviewer checklist of phase 6 includes both files.

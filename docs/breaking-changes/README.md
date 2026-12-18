# Breaking Changes

Changes that **should normally not affect you** — unless your project does something really special. They reach every consumer through the rolling tags, but an ordinary project does not notice them: nothing in its setup has to change. The note exists for the exception. It says what changed, who is affected and how to fix it.

That is the line between this directory and the [migration guides](../migration/):

| | Migration guide | Breaking change |
|---|---|---|
| Directory | [`docs/migration/`](../migration/) | `docs/breaking-changes/` |
| Who will notice | some users probably will — the change touches something projects commonly rely on | nobody who is not doing something really special |
| Migration period | yes — a dated compatibility layer keeps the old behavior working, and warnings point at the guide | none |

So the question to ask is *who will notice*. If some users probably will, it is a migration, and they get the period. If nobody should notice who is not doing something really special, it is a breaking change, and the note is written for exactly those projects.

## Convention

- **One file per change**, named after the release date: `YYYY-MM-DD-<slug>.md` — the same scheme as the migration guides.
- **Every file answers three questions**, in this order:
  1. **What Changed** — the behavior before and after, and why the change was made.
  2. **Who Is Affected** — why an ordinary project is *not* affected, then the special setups that stop working, as concrete as possible.
  3. **How to Fix It** — the change in the consuming project, normally in the stage of its Dockerfile that needs the missing piece.
- **Listed in two more places**, so readers find them without knowing this directory exists: [Shared Concepts → Behavior Changes](../common.md#behavior-changes) and the agent skill (`skills/neunerlei-docker-images/SKILL.md`).

# Migration Guides

Changes that **will probably affect some users** — they touch something projects commonly rely on, and those users have to change something in their setup. Because of that, every migration gets a **migration period**: a compatibility layer inside the images keeps the old behavior working, and warnings point here, until the date in the guide.

That is the line between this directory and the [breaking changes](../breaking-changes/):

| | Migration guide | Breaking change |
|---|---|---|
| Directory | `docs/migration/` | [`docs/breaking-changes/`](../breaking-changes/) |
| Who will notice | some users probably will — the change touches something projects commonly rely on | nobody who is not doing something really special |
| Migration period | yes — a dated compatibility layer keeps the old behavior working, and warnings point at the guide | none |

So the question to ask is *who will notice*. If some users probably will, it is a migration, and they get the period. If nobody should notice who is not doing something really special, it is a [breaking change](../breaking-changes/).

## Convention

- **One file per change**, named after the release date: `YYYY-MM-DD-<slug>.md`.
- **The guide opens with the compatibility-layer notice**: what the layer keeps working, and until which date — as a blockquote at the top, with the date in bold. Everything after that is written for the user who has to act.
- **Then, in this order:**
  1. **What Changed** — the behavior before and after, and why the change was made.
  2. **Who Is Affected** — who has to act, who is covered by the layer until the date, and who is not affected at all.
  3. **What to Do** — the change on the user's side, as concrete as possible. Where a switch to the new behavior exists, a section like "Opting Into the New Behavior Early" closes the gap for those who do not want to wait.
- **The compatibility layer is a file in `src/_common/v1/container/entrypoint/legacy.d/` with the same name** as the guide (`.sh` instead of `.md`): functions only, a hard expiry on the date in the guide, a documented call site, and coverage by a scenario's `legacy-layer=` tag. The rules for writing and removing one are in [contributing.md](../contributing.md#legacy-compatibility-layers-legacyd). When the layer expires, it and its call site are deleted, and the removal is noted in the guide — the guide itself stays.
- **Never rename a guide without leaving a stub.** Images that are already published link to the guide by name from their startup messages, so the old name has to keep resolving (see `migrate-to-centralized-container-dir.md` in this directory).
- **Listed in two more places**, so readers find them without knowing this directory exists: [Shared Concepts → Behavior Changes](../common.md#behavior-changes) and the agent skill (`skills/neunerlei-docker-images/SKILL.md`). The list of current guides lives there, not here.

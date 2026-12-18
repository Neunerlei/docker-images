# 4.8 Compare Mode and Discovery Diff

The compare mode answers the question the contracts cannot: *what exactly changed between two images?* It is a human tool, not a gate. It writes nothing into the repository.

## Compare mode

Command:

```sh
node tests/tools/compare-images.mjs <old reference> <new reference> [--only <pattern>]
```

The two arguments are image references the caller provides — typically two `nl-test/*` images built from two source states. The tool:

1. Runs every contract against the old reference, then against the new reference. A contract that targets a build whose image is not among the two references is skipped with the reason `image not provided: <build>`.
2. Reports, per contract and per test.
   - Contracts that pass on old and fail on new — a regression.
   - Contracts that fail on old and pass on new — a repair.
   - Contracts that fail on both — an unrelated failure, listed but not counted.
   - Warnings present on new and absent on old, and the reverse.
3. Prints the discovery diff of the two references (below).
4. Exits `0` when the runs completed, `2` on a usage error. Regressions are reported, never enforced: the compare mode is a reporting tool.

The report goes to stdout in a stable, greppable layout: one header per section, one line per finding. The exact layout is free to change; it is not part of the stable surface.

## Discovery diff

The discovery diff describes two images without running any contract. It collects:

| Section | Content | Source |
|---|---|---|
| Image configuration | environment, entrypoint, command, labels, exposed ports, volumes, user, working directory | `docker inspect` of both references |
| File list | every file path with mode and owner | the image filesystem of both references |
| nginx configuration | the full rendered nginx configuration | `nginx -T` inside a container of each reference |
| supervisord configuration | the full rendered supervisord configuration, including generated programs | the supervisor configuration files of each reference |

Rules:

1. The diff prints to stdout only. It writes nothing into the repository (D19) — no report file, no artifact, no fixture.
2. The collection uses the same hermetic rules as the contracts. Containers run with `--network none` when no network is needed. Files never enter as bind mounts from the checkout.
3. Values the images do not own are still printed — the diff describes, it does not assert. D9 governs assertions, not descriptions.
4. `nginx -T` runs only on images that ship nginx; for other builds the section is omitted with a note.

## Relationship to the contracts

The contracts are the gate; the discovery diff replaces a golden tier. A maintainer who wants to know what a change touches runs the compare mode. A CI run that wants to know whether behaviour survived runs the suite. The two share the helpers of `tests/lib/`. The compare mode reuses the warning-set helper, so the warning report and the contract assertions classify lines identically.

Usage is documented in `tests/README.md` (phase 5, [`04-09-documentation.md`](04-09-documentation.md)).

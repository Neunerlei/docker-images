# 4.8 Compare Mode and Discovery Diff

The compare mode answers the question the contracts cannot: *what exactly changed between two images?* It is a human tool, not a gate. It writes nothing into the repository.

## Compare mode

Command:

```sh
node tests/tools/compare-images.mjs <old> <new> [--only <pattern>…]
```

Each argument is `<build>=<reference>`, or a bare reference. For a bare reference, the tool derives the build by matching a build name of the builds table in the repository part of the reference. Without a match it is a usage error. A reference that does not exist locally is a usage error too. Several `--only` flags form a union, with the rule of the runner.

The tool runs the suite twice through the runner, with the option `--image` and the labels `cmpold` and `cmpnew`. The unit tier runs on both sides. It then compares, per contract file and test:

- Contracts that pass on old and fail on new — a regression.
- Contracts that fail on old and pass on new — a repair.
- Contracts that fail on both — an unrelated failure, listed but not counted.
- Warnings present on new and absent on old, and the reverse.

Tests are matched by contract file and test name. A skip on both sides is not a finding.

The report has these sections, in this order: regressions, repairs, unrelated failures, warnings, discovery diff, and at the end "not compared". The "not compared" section lists one line `image not provided: <build>: <contract file>` for every contract file whose builds include none of the compared builds.

The discovery diff reads the nginx configuration and the supervisord configuration inside a booted container of each reference, because the templates are rendered at boot. These containers carry the label `nl-test.suite=compare` and are removed.

Exit codes: `0` when the runs completed, `2` on a usage error or when a side could not run. Regressions are reported, never enforced: the compare mode is a reporting tool.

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

The warning-set helper records every line it classifies. When the environment variable `NL_TEST_OBSERVED_WARNINGS` names a file, the helper appends the recorded lines to that file at process exit. The runner sets the variable per contract file and stores the lines in the report entry as `observedWarnings`. The exports of the helper do not change.

Usage is documented in `tests/README.md` (phase 5, [`04-09-documentation.md`](04-09-documentation.md)).

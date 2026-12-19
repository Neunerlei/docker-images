# 1. Goal

Give the four rolling images a test suite that proves, for every change: it worked before, it works still, and it shows a warning now.

The suite must never need a re-record step. Every expectation is code, written from the product documentation. The suite observes only what a consumer can observe: the boot, the rendered configuration, the HTTP surface, the container command, the documented warnings and aborts.

Capabilities:

- Prove the documented boot promises of every build with one baseline contract per build.
- Prove every compatibility layer and every documented behaviour change with one migration contract per guide and per note.
- Prove the documented feature behaviour of the shared runtime and of each image with feature contracts.
- Test the shipped bash function libraries inside the image with bats unit tests.
- Report differences between two image references with the compare mode and the discovery diff.
- Run in CI on every pull request and on every push to `main`, in at most ten minutes per build.

## 1.1 Current problems

The numbers are measured facts from the former suite.

| # | Problem | Measured evidence |
|---|---|---|
| 1 | Whole-state recording drowned every signal. | 143 scenario-and-image cells recorded 2,080 files. One feature changed 4 source files and 171 recorded files. Over 37 commits: 2,293 recorded-file changes against 84 source-file changes. |
| 2 | A failing expectation was rewritten by a command. | After about ten such rounds the maintainer stopped reading the differences. Such a test asserts nothing. |
| 3 | Captures included values the images do not own. | Upstream variables and package checksums turned red without a repository change. 13 placeholder classes and one hand-written exception per incident. |
| 4 | One fact was stored many times. | About two thirds of the recorded files were byte-identical copies. One fact was stored up to 143 times. |
| 5 | Migration coverage asserted bytes, not behaviour. | Of 15 scenarios that covered a compatibility layer, 11 had no assertion on behaviour. The warning existed only as recorded bytes. |
| 6 | Harness defects cost several rounds. | A sort order that depended on masked fields; host user id and umask leaked through bind mounts; a chown through a bind mount changed the checkout; a `docker exec` without `-i` ran nothing and passed; two interleaved output streams. |
| 7 | The suite was slow and machine-dependent. | 15 to 25 minutes per image. DNS timing, daemon load, and different captured output on a developer machine and in CI. |
| 8 | The publish pipeline ran no tests. | The old suite ran on pull requests only. |

## 1.2 Success criteria

- **S1:** `tests/` contains no recorded output. Every expectation is code.
- **S2:** A change that adds one file to the images changes zero test files.
- **S3:** A newer patch of a base image changes zero test files and makes no test fail. Verify by running the suite against two patch tags of one base image.
- **S4:** Every file in `legacy.d/` and every guide in `docs/migration/` and `docs/breaking-changes/` has exactly one contract file that names it. A static test fails when one is missing.
- **S5:** A failure output names the contract, shows expected and actual, and prints one command that reproduces the failure.
- **S6:** The full suite passes twice in a row on a developer machine and in CI, with no manual step between the runs.
- **S7:** The full suite runs in at most 10 minutes per build on a GitHub-hosted runner. This is a target. Phase 1 measures the real time and records it in [`07-open-questions.md`](07-open-questions.md).
- **S8:** No test asserts on wall-clock time. No test uses a fixed sleep. Every wait is a poll with a deadline.

## 1.3 Evidence of 2026-12-19

The final review (task 6.1) ended with the verdict **ready with findings**; the findings are applied. The table records the verdict per criterion:

| Criterion | Verdict | Evidence |
|---|---|---|
| S1 | Met | The final review found no recorded output in `tests/` and no update command. |
| S2 | Met locally | A consumer image with one added file under `/container/custom/` changed zero test files. The review found one contract that asserted an undocumented fact (an empty `/container/custom` after a production boot); the contract was corrected to the documented promise (no skeleton directory after a production boot). |
| S3 | Met locally | The images built from `library/nginx:1.29.2-trixie` (the oldest patch tag of the line) and `library/nginx:1.29.8-trixie` (the newest) both passed the nginx suite with zero changes to test files. |
| S4 | Met | The coverage ledger maps every layer, guide, and note, and stays green. |
| S5 | Met | A failure names the contract, the expected value, and the actual value, and prints one re-run command. |
| S6 | Met locally | The full suite passed twice in a row on the maintainer's machine. The run in CI is open until the maintainer pushes the branch. |
| S7 | Met locally | The full suite runs locally within the target; the measurement on a GitHub-hosted runner is open. Note: a build from the older patch tag took 1325 s because of the `apt upgrade` of 64 packages on an old base; the test phase stayed at 303 s for nginx. |
| S8 | Met | No test uses a fixed sleep, and every wait is a poll with a deadline. |

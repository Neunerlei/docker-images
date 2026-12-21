# 4.1 Suite Layout

The suite lives under `tests/` at the repository root. The tree below is the stable layout of [`01-01-contracts-and-stability.md`](01-01-contracts-and-stability.md). New files go into the place their kind dictates; no other top-level entries are added without a plan change.

```
tests/
├── package.json                  # "type": "module", scripts only, no dependencies
├── run.mjs                       # the CLI of 01-01-contracts-and-stability.md
├── README.md                     # written in phase 5 (04-09-documentation.md)
├── lib/                          # host-side helpers; no test logic
│   ├── builds.mjs                # builds table, target resolution
│   ├── image-build.mjs           # buildImage, buildUnitImage, buildConsumerImage
│   ├── containers.mjs            # startDetached, runAttached, exec, remove, removeLeftovers
│   ├── wait.mjs                  # pollUntil
│   ├── boot-log.mjs              # bootLog, warningLines, assertWarningSet
│   └── consumer-setup.mjs        # createConsumerSetup
├── contracts/
│   ├── baseline/                 # one baseline contract per build
│   │   ├── baseline-nginx.test.mjs
│   │   ├── baseline-node-nginx.test.mjs
│   │   ├── baseline-python-nginx.test.mjs
│   │   └── baseline-php-nginx.test.mjs
│   ├── migrations/               # migration contracts + coverage ledger
│   │   ├── registry.mjs          # the ledger registry
│   │   ├── coverage-ledger.test.mjs
│   │   └── <migration-name>.test.mjs   # ten files, see 04-04
│   └── features/                 # feature contracts, see 04-05
│       ├── common/               # shared runtime; runs on the reference image
│       ├── nginx/
│       ├── node-nginx/
│       ├── python-nginx/
│       └── php-nginx/
├── unit/                         # bats files, see 04-06
│   └── <subject>.bats
└── tools/
    └── compare-images.mjs        # compare mode + discovery diff, see 04-08
```

## What belongs where

| Place | Belongs there | Never there |
|---|---|---|
| `tests/lib/` | Host-side helpers: builds, image build, containers, waiting, boot log and warning set, consumer setups. No assertion logic of a specific behaviour. | Any contract, any recorded output. |
| `tests/contracts/baseline/` | The minimal boot contract of each build. | Anything beyond the boot promises. |
| `tests/contracts/migrations/` | One contract per `legacy.d` layer, guide, and note; the registry; the ledger. | Feature behaviour. |
| `tests/contracts/features/common/` | Contracts for shared runtime behaviour. Each runs on the reference image unless the behaviour needs a runtime. | Per-image variables. |
| `tests/contracts/features/<image>/` | Contracts for a documented difference of that image. | Shared behaviour that nginx documents. |
| `tests/unit/` | bats tests of the shipped function libraries. | Anything that boots a container. |
| `tests/tools/` | The compare mode and the discovery diff. | Anything the normal run needs. |

## Placement rules

1. A behaviour of the shared runtime has one contract in `features/common/`, and that contract runs on the reference image (`nginx`).
2. A contract goes into `features/<image>/` only when the documentation states the behaviour for that image: an image-specific variable, an image-specific template, or an image-specific default.
3. A behaviour that the shared documentation states but that cannot run on `nginx` gets a runtime build that documents it. Such behaviours are a `<RUNTIME>_WORKER_COMMAND`, build mode, and a wrapped runtime CLI. The coverage table of [`04-05-feature-coverage.md`](04-05-feature-coverage.md) names the build for every contract.
4. The ledger test is the only test that reads the repository sources. Every other contract treats the image as a black box.

## Files that must not exist

- No recorded expectation file of any format. No snapshot directory, no golden files, no normalizer.
- No `node_modules` and no lockfile under `tests/`. `tests/package.json` carries `"type": "module"` and scripts only.
- No update or re-record command. The runner has no flag that rewrites a test.

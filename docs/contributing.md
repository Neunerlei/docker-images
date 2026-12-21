# Contributing

First off, thank you for considering contributing. This document is intended for developers who want to understand the architecture of this entrypoint framework and how to extend it, for example, by creating a new base image type (like Python or Ruby).

Our goal is to maintain a system that is layered, declarative, and extensible.

> **Important: ** Before you start reading here, make sure you have read the [BUILD.md](../.github/BUILD.md) document to understand how the automated build system works. You need to understand how the images are built to understand how we inherit from library base images.

## Core Design Decisions

Before creating a new image, it's essential to understand the core principles that govern this framework.

The framework is built on a layered principle:

-   **The Common Layer (`src/_common/v1/`):** This directory is the heart of the framework. It contains the core engine, standard utilities, default configuration steps, and common templates. It is intended to be generic and reusable across all container images. **Changes to this layer should be made with extreme care**, as they affect every image that uses it.
-   **The Image-Type Shared Layer (e.g. `src/php-nginx/_common/`):** Once an image type has more than one version directory, this directory holds everything those versions share, in the same subtree layout as a version directory (`container/`, `src/`). It only exists for image types that need it — `nginx`, `node-nginx` and `python-nginx` keep everything in their single version directory until a second version appears.
-   **The Version Layer (e.g. `src/node-nginx/24/`, `src/php-nginx/8.6/`):** This directory contains the `Dockerfile` plus everything unique to one version of an image variant. This includes image-specific variables, new marker conditions, and templates that override or augment the common ones. For image types with a shared layer, the version directory keeps only the files where that version actually drifts from it.

This layering allows us to maintain a consistent base of functionality while providing a clean, isolated space for image-specific customizations — and, within an image type, for the differences between versions.

> **The Common Layer is Sacred:** Only modify `_common` if a feature is genuinely reusable across *all* current and future images.

### 1. **Shared Common Layer Architecture**

All images share a common base layer located in the `_common/v1/` directory:

```
_common/v1/
├── installer.sh           # Single build-time installer
└── container/             # Copied verbatim to /container/ inside the image
    ├── bin/               # Utility commands (added to PATH automatically)
    ├── entrypoint/        # Runtime orchestration system
    └── templates/         # Base configuration templates
```

**Rationale**: Rather than duplicating common functionality across images, we extract shared components into a reusable layer. This reduces maintenance burden and ensures consistency across all images.

**Implementation**: Multi-stage Docker builds with `--build-context common=../../_common` allows efficient sharing without bloating individual image contexts.

### 1.1 **Shared Layer per Image Type (`src/<image>/_common/`)**

Version directories are checkpoints: when a new base image version breaks something, it gets its own directory, and every version without such a directory keeps building from the nearest older one (the cascading fallback described in [BUILD.md](../.github/BUILD.md)). Creating the next version directory by copying the previous one, however, duplicates every file — and from then on a change to shared logic has to be made in every copy. The image type's `_common` directory removes that duplication:

```
src/php-nginx/
├── _common/                        # shared by every version of php-nginx
│   ├── container/                  # the same layout as a version directory
│   │   ├── entrypoint/
│   │   └── templates/
│   └── src/                        # the default document root
├── 7.4/
│   ├── Dockerfile
│   └── container/                  # ONLY the files where 7.4 drifts from _common
│       ├── entrypoint/image-env.sh
│       └── templates/nginx/snippets/default.https.nginx.conf
├── 8.2/
│   └── Dockerfile                  # nothing of its own: everything comes from _common
└── 8.6/
    └── Dockerfile
```

**Implementation**: the Dockerfile copies the shared layer first and its own files on top, both through named build contexts:

```dockerfile
# The files this image type shares with all its versions, then only this
# version's drift on top. A file that exists in both is taken from the version directory.
COPY --chown=www-data:www-data --chmod=u=rwX,go=rX --from=image-common container /container
COPY --chown=www-data:www-data --chmod=u=rwX,go=rX --from=image-common src /var/www/html
COPY --chown=www-data:www-data --chmod=u=rwX,go=rX container /container
```

-   `image-common` points at `src/<image>/_common` (`src/<image>/<type>/_common` for typed images) — the exact counterpart of the `common` context, which points at `src/_common`. The release pipeline passes it automatically whenever that directory exists, and never for image types without one (docker refuses a named context whose directory is missing).
-   The overlay **adds and replaces files, it never removes one**: a version that must not ship a shared file deletes it with an explicit `RUN rm` below the `COPY` lines.
-   A Dockerfile lists a `COPY` line only for the trees its version directory actually has (`container/`, `src/`): `COPY` fails on a tree that does not exist, so a leftover line cannot ship a silently empty overlay.
-   A new version directory starts as a copy of the previous version's `Dockerfile` alone. Add a file under `<version>/container/...` or `<version>/src/...` — at the same relative path as the shared file it replaces — only where the version really differs, together with the `COPY` line for that tree.

> **A shared file ships in every version:** changing a file in `src/<image>/_common` changes all version directories of that image type. When the change would break an older version, fork the file into that version's directory first (copy it to the same relative path, so the old behavior stays pinned there) and change `_common` afterwards — the older version keeps its checkpoint, the newer ones move on.

### 2. **Metadata-Driven Configuration (Marker System)**

This is the most powerful concept in the framework. Instead of writing complex `if/else` logic in shell scripts, we declare the conditions for a file's use directly in its filename. This makes the system's behavior visible at a glance.

The rules are simple and strict:

-   **`.` (dot) is the AND operator:** It separates logical groups. For a file to be processed, **all** of its `.`-separated groups that contain a known marker must be satisfied.
    -   `service.prod.https.conf`: Requires the `prod` condition AND the `https` condition to be true.
-   **`-or-` is the OR operator:** It separates clauses *within* a single logical group. For a group to be satisfied, **at least one** of its `-or-` clauses must be satisfied.
    -   `service.dev-or-test.conf`: Requires the `dev` condition OR the `test` condition to be true.

The parser for this DSL lives entirely within `for-each-filtered-file-in-dir.sh` and should not need to be modified.

```bash
# Examples
service.nginx.conf                    # Always loaded
service.prod.nginx.conf              # Production only  
service.https-or-special.nginx.conf  # HTTPS OR special mode
service.prod.https.nginx.conf        # Production AND HTTPS
```

**Rationale**:
- **Self-documenting**: Filename immediately shows loading conditions
- **No configuration files**: Reduces complexity and avoids YAML/JSON parsing
- **Extensible**: New markers can be added without modifying core logic
- **Atomic**: Each file's conditions are self-contained

**Technical Implementation**:
- `.` separates AND conditions
- `-or-` separates OR conditions within a group
- Registry pattern allows images to define custom markers

### 3. **Registry Pattern for Extensibility**

The framework uses two global associative arrays declared in `entrypoint.sh` to manage features.

-   `file_marker_condition_registry`: This is the primary registry. It's a map where keys are marker names (e.g., `"prod"`) and values are the names of the shell functions that evaluate the condition (e.g., `"_file_marker_is_prod"`). To add a new marker, you simply define its condition function and add an entry to this map.
-   `feature_registry`: A simpler, space-separated string that enables or disables large chunks of logic in the `step.d` scripts (e.g., enabling the entire Nginx or Supervisor setup). This is for coarse-grained control.
-   `user_owned_directories_registry`: A registry for directories that should be owned by www-data. This is used to ensure when we modify the user ID of www-data, we also update ownership of these directories. If the directories are already owned by www-data, they are skipped. If any directory does not exist, it is created.

```bash
# Core system defines registries
declare -gA file_marker_condition_registry
declare -g feature_registry

# Images extend by adding entries
file_marker_condition_registry["composer"]="_file_marker_has_composer"
feature_registry="${feature_registry} nginx supervisor"
```

**Rationale**: Instead of hardcoding logic, we use registries that can be extended by individual images. This allows the core system to remain generic while enabling image-specific behaviors.

### 4. **Environment Variable Management System**

Variables are managed in four layers, in declaration order:

1. **Framework defaults** (`common-env.sh`): Exports well-known directory paths and service
   settings (routing, Nginx timeouts, …). Runs before *every* entrypoint step and also during
   `installer.sh` — keep this file dependency-free. At source time it exports only **constants**
   (expressions with no user input); every value derived from a user-settable variable lives in
   its `derive_common_env()` function, which the environment orchestrator calls once per
   environment-file pass. The installer sources the file too and must only ever see the
   constants — it never calls the function.
2. **Image-specific defaults** (`container/entrypoint/image-env.sh`): Each base image provides
   up to three optional functions, called by the orchestrator step (`step.d/015-environment.sh`)
   at their pipeline positions:
   - `image_env_features()` — `CONTAINER_MODE` and `feature_registry`. Runs **before** the
     custom env files load, so `mode-*`/`feat-*` markers filter the env files.
   - `image_env_defaults()` — the image's runtime defaults. Runs after **every** derive pass
     (three times), so it must be idempotent, and every default must go through `default_var`.
   - `image_env_validate()` — checks that only make sense on final values (after all env files
     loaded), e.g. node's web-command check. Runs once, at the end of the orchestrator.
   The file is optional; an image without it boots with the common defaults only. It lands at
   `/container/entrypoint/image-env.sh` via the standard `COPY container /container` overlay.
3. **Project-specific variables** (`/container/custom/env/`): The canonical place for downstream
   projects to declare derived or dynamic variables — things that are computed from other
   variables, fetched at runtime, or simply don't belong in a Dockerfile `ENV`. Two file types
   are supported (both loaded by the orchestrator step `step.d/015-environment.sh`, before any
   service is configured):
   - `*.env` — plain `KEY=VALUE` files; all assignments are auto-exported.
   - `*.env.sh` — full shell scripts for dynamic logic; must `export` explicitly.
   See [Custom Environment Variables](#custom-environment-variables) for details.
4. **Shell integration**: The Bash wrapper ensures variables are available in all shell contexts
   including `docker exec` sessions.

**Rationale**: Docker's environment variable inheritance is inconsistent across different
execution contexts (`docker exec`, interactive shells, etc.). Our system ensures consistent
variable availability, and `custom/env/` provides a single, discoverable location for all
project-level variable declarations instead of scattering them across Dockerfiles, Compose
files, custom entrypoint scripts, and `-e` flags.

### The environment pipeline (step.d/015-environment.sh)

The orchestrator step runs the whole sequence — the order lives in code, not in step file
names. Derived values are computed **more than once** so that env-file values reach them,
while `${VAR}` references inside `.env` files still see the pass-1 values they expanded to
before:

```
derive_common_env            # pass 1: defaults exist (env files may reference them)
legacy 015 override          # (only if a downstream image ships one — deprecation warning)
image_env_features           # mode + features, before the env files are marker-filtered
image_env_defaults           # image defaults, pass 1
load *.env                   # static data
derive_common_env            # pass 2: .env inputs reach the derived values
image_env_defaults
load *.env.sh                # dynamic data
derive_common_env            # pass 3: .env.sh inputs too
image_env_defaults
image_env_validate           # checks on the final values
```

Recomputation is safe because of two rules:

- **Every default goes through `default_var NAME VALUE`** (`util.d/default-var.sh`): it sets
  and exports the value only when the variable is empty or still holds the value the helper
  itself recorded last time — a user-set value survives every pass untouched, a still-defaulted
  value is recomputed when its inputs changed. `export X="${X:-default}"` and
  `if [ -z "$X" ]; then …; fi` blocks in image defaults are always written as `default_var`.
- **No variable may have defaults in two layers.** A default belongs to exactly one place —
  `common-env.sh`'s `derive_common_env()` for framework variables, the image's
  `image_env_defaults()` for image variables. Two layers both defaulting the same variable
  would fight across passes in ways the tracker cannot resolve.


### 5. **Template Rendering Engine**

```bash
# Simple variable substitution
render_template "template.conf" "output.conf"

# Selective substitution
render_template_with "VAR1 VAR2" "template.conf" "output.conf"
```

**Rationale**: Rather than complex templating languages, we use simple `${VAR}` substitution. This is:
- **Lightweight**: No external dependencies
- **Shell-native**: Uses bash parameter expansion
- **Secure**: Safe against injection attacks
- **Debuggable**: `[[DEBUG_VARS]]` marker for troubleshooting

### 6. **Feature Toggle System**

```bash
# Images declare their features
feature_registry="${feature_registry} nginx supervisor"

# Entrypoint steps conditionally execute
if [[ "$feature_registry" == *"nginx"* ]]; then
  # Configure nginx
fi
```

**Rationale**: Not all images need all features. A Python image might not need nginx, while a Node.js image might not need PHP-FPM. Feature toggles prevent unnecessary configuration overhead.

### 7. **Staged Entrypoint Orchestration**

The main `entrypoint.sh` script is a simple, dumb orchestrator. Its only jobs are:
1.  Declare the global registries (`file_marker_condition_registry` and `feature_registry`).
2.  Source all utility scripts from `util.d/` to populate functions and registries.
3.  Execute all setup scripts from `step.d/` in alphabetical order.
4.  Finally, `exec` the command passed to the container.

The `step.d/` directory enforces a predictable bootstrap sequence. Scripts are executed in alphabetical order based on their numeric prefix (e.g., `010-...` runs before `020-...`). This allows for a clear, debuggable setup process where each file has a single responsibility.

```
entrypoint/step.d/
├── 005-init-custom-on-dev.sh  # Dev skeleton creation
├── 015-environment.sh         # Environment pipeline orchestrator (image-env.sh,
│                              #   derive passes, custom env files)
├── 020-nginx.sh               # Web server setup
├── 040-supervisor.sh          # Process manager
├── 060-user-setup.sh          # Permission handling
├── 080-custom.sh              # Custom entrypoint scripts (custom/entrypoint/)
├── 090-export-custom-vars.sh
└── 100-execute-command.sh     # Final command execution
```

**Rationale**: Complex initialization broken into logical stages that execute in order. Each image can:
- Add new steps by creating numbered files
- Override existing steps by providing same-numbered files — **except 015 and 017**: the
  environment pipeline owns those positions (a downstream `015-image-vars.sh` or
  `017-custom-env.sh` is a deprecated legacy override, see
  [legacy.d](#legacy-compatibility-layers-legacyd)); image environment logic goes into
  `container/entrypoint/image-env.sh`
- Insert steps between existing ones using intermediate numbers

## Build Mode Internals (Marker, Legacy Layer)

Build mode (`CONTAINER_MODE=build`) is invoked by the `init-build-env` utility (`src/_common/v1/container/bin/init-build-env`), which sets an internal selector and execs the entrypoint. Three invocation forms exist, distinguished by the selector value:

| Invocation | Selector | Marker | Bootable | Work-data writes by later `RUN` steps |
|---|---|---|---|---|
| `init-build-env` | `1` | written | **no** (refuses with `exit 1`) | irrelevant — image never boots |
| `init-build-env --allow-boot` | `allow-boot` | not written | yes (CI test stages) | **survive boots** (staging sync-back) |
| entrypoint without a command (**legacy**, deprecated, expires 2027-11-12) | unset | not written | yes | **survive boots** (same sync-back as `--allow-boot`) |

Mechanics worth knowing when touching this:

- **The marker** is `CONTAINER_BUILD_MODE_MARKER` (`/container/build-mode.marker`), defined in `common-env.sh`. It deliberately lives in the image layer next to the work-data staging area — anything under `/container/work` could be hidden by a mount (tmpfs, `emptyDir`, a named volume) or deleted by the boot reset.
- **The check** runs at the top of `entrypoint.sh`, right after `common-env.sh` is sourced and before anything changes state (home bootstrap, dotfile bridge, work-data reset, steps). Non-build boot + marker present → `exit 1` with the fix spelled out.
- **The selector** (`CONTAINER_INIT_BUILD_ENV`) is read and `unset` immediately in `entrypoint.sh`, before any step runs — `get_all_vars` exports every variable it can see, so the selector must never leak into `container-vars.sh`.
- **The legacy layer** restores the pre-2026-11-12 behavior, not just bootability: at the end of a legacy build-mode run, the rendered work data is synced back into the staging area and the build-time `work/data → work-data-staging` symlink is restored (`util.d/sync-work-data.sh`, shared with `init-build-env --allow-boot`), so later `RUN` steps write through to the staging area and their changes survive boots — exactly like images before the work-data model. The known wart (build-time rendered configuration, including anything rendered from build-time env values, becomes the pristine staging state) is the old behavior itself and is accepted under the deprecation umbrella — and is the documented price of `--allow-boot`.
- **Removing the legacy layer** (after 2027-11-12) means: delete `legacy.d/2026-11-12-build-mode-marker-and-variables.sh` and its call site in `entrypoint.sh`, drop the `legacy` case of the selector, and update the migration guide.

## Legacy compatibility layers (legacy.d)

Deprecated compatibility layers live in `container/entrypoint/legacy.d/`, one file per migration guide — same name as the guide in `docs/migration/`, with a `.sh` suffix. The entrypoint sources the directory at the very top (right after `common-env.sh`), so the functions exist before any state changes.

Rules for files in `legacy.d`:

- **Functions only** — nothing executes at source time. The entrypoint calls the functions at their correct boot positions (guards before state changes, bridges after the relevant bootstrap, fallbacks where the legacy behavior hooked in).
- **The file header documents**: the migration guide it belongs to, the expiry date, the rationale, and every call site (searchable function name) — so removal is a two-step delete, not archaeology.
- **Function names start with `legacy_`** and are referenced nowhere outside the layer's file and its call sites.
- **When a layer expires** (the date in its compat-notice): delete the file, delete the call site(s), and note the removal in the migration guide.

A layer can also be the boot half of a mechanism that starts at build time — see the note below the table. What all layers share: they are dated, they are documented in the guide of the same name, and every layer and every guide has one migration contract, registered in the coverage ledger (`tests/contracts/migrations/registry.mjs`) — a layer cannot land without its contract.

Current layers:

| File | Expires | Call site(s) |
|---|---|---|
| `2026-02-05-migrate-to-centralized-container-dir.sh` | 2027-02-05 | `entrypoint.sh` (legacy mount guard, after the marker check) |
| `2026-11-12-exact-command-arguments.sh` | 2027-11-12 | `step.d/100-execute-command.sh` |
| `2026-11-12-www-data-home-directory.sh` | 2027-11-12 | `entrypoint.sh` (dotfile bridge, after the home bootstrap) |
| `2026-11-12-build-mode-marker-and-variables.sh` | 2027-11-12 | `entrypoint.sh` (legacy build-mode end branch) |
| `2026-11-16-proxy-snippet-include-pattern.sh` | 2027-11-16 | `nginx step.d/025-nginx-proxy.sh` (while the proxy locations render) |
| `2026-11-17-environment-pipeline.sh` | 2027-11-17 | `entrypoint.sh` (step-loop filter `legacy_is_absorbed_step`); `step.d/015-environment.sh` (`legacy_run_image_vars_override`, `legacy_custom_env_override_present`, `legacy_run_custom_env_override`) |
| `2026-12-17-python-nginx-without-compiler.sh` | 2027-12-17 | `entrypoint.sh` (`legacy_warn_about_compiled_sources`, right after the installer registry is sourced) |

The last one pairs a layer with the installer: `--deprecate-compilers UNTIL_DATE GUIDE` wraps the compiler drivers of an image whose compiler is deprecated, and the first compile in a consumer's build step records what was compiled. The record path travels in the generated installer registry as a lowercase internal variable (not as an exported constant, which would change the variable snapshot of every image), which is why the layer's call site comes after the registry is sourced. When that layer expires, the flag and the compiler packages leave the image's Dockerfile together with the layer file.

## Documenting Behavior Changes

Because the rolling tags hand every change to every consumer without an opt-in, a behavior change ships with its documentation: one dated file per change (`YYYY-MM-DD-…`), listed in [common.md](./common.md#behavior-changes) and in the agent skill. There are two kinds, in two directories, and the question that decides is *who will notice*:

- **[`docs/migration/`](./migration/)** — the change will probably affect some users: it touches something projects commonly rely on (a mount path, a snippet file name, the way the entrypoint is invoked, a tool that builds depend on). Those users get a migration period. The guide explains the change and their part, and while a `legacy.d` layer keeps the old behavior alive, the guide's name matches the layer's file.
- **[`docs/breaking-changes/`](./breaking-changes/)** — the change should normally not affect anyone who is not doing something really special: a package disappears that no ordinary build calls, the base image loses a toolchain that only a compile-from-source needs. There is no migration period. The note answers three questions in this order: **What Changed** (before/after, and why), **Who Is Affected** (why an ordinary project is not affected, then the special setups, as concrete as possible), **How to Fix It** (the line to add, in the stage that needs it).

Ask who will notice. Will some users probably notice? Then it is a migration: ship the compatibility layer and give them the period. Should nobody notice who is not doing something really special? Then it is a breaking change, and the note is written for exactly those projects.

Before removing a default dependency or switching a base image, check what else depends on it: a package that looks tiny can own a large dependency chain (`apt-cache rdepends --installed`, `dpkg -s <pkg> | grep -E '^(Depends|Recommends)'` inside the built image), and a recommended package can be the reason a tool works at all.

## File Organization Patterns

### Image Structure Convention

We aim to keep the structure of each image consistent for ease of navigation and maintenance.

```
image-name/
├── container/entrypoint/
│   ├── image-env.sh        # Image environment (features/defaults/validate)
│   ├── step.d/             # Image-specific entrypoint steps
│   └── util.d/             # Image-specific utility functions
├── templates/              # Image-specific configuration templates  
├── src/                    # Application source code
└── Dockerfile
```

Inside a container these directories will also be available.

- `bin` will be available at `$CONTAINER_BIN_DIR` which defaults to `/usr/bin/container/`
- `templates` will be available at `$CONTAINER_TEMPLATE_DIR` which defaults to `/etc/container/templates/`
- `src` will be available at `/var/www/html/` or `/var/www/html/public` depending on the image type.

Every directory we put files into can be retrieved using a environment variable. Look for variables ending with `*_DIR`,
e.g. `CONTAINER_CERTS_DIR`, `NGINX_DIR` or `SUPERVISOR_DIR`.

### Naming Conventions

**Entrypoint Steps**: `NNN-descriptive-name.sh` (e.g., `015-environment.sh`)
- Lower numbers = earlier execution
- Use increments of 5-10 to allow insertion of intermediate steps

**Marker Functions**: `_file_marker_is_*()` or `_file_marker_has_*()`
- Prefix with underscore to indicate internal function
- Use descriptive names that match marker purpose

**Template Files**: Follow the marker convention in filenames
- `service.root.nginx.conf` - always loaded
- `worker.mode-worker.conf` - only in worker mode

## Adding a New Base Image

### 1. **Create Image Structure**

```bash
mkdir -p new-image/container/entrypoint/{step.d,util.d}
mkdir -p new-image/templates
```

### 2. **Define Image-Specific Variables**

```bash
# new-image/container/entrypoint/image-env.sh — three optional functions;
# every default goes through default_var (see "The environment pipeline")
image_env_features() {
  if [ -z "${CONTAINER_MODE}" ]; then
    export CONTAINER_MODE="web"
    feature_registry="${feature_registry} nginx supervisor"
  fi
}
image_env_defaults() {
  default_var IMAGE_SPECIFIC_VAR "default_value"
}
```

### 3. **Add Custom Markers**

```bash
# new-image/container/entrypoint/util.d/image-markers.sh
_file_marker_is_debug_mode() {
  [[ "${DEBUG_MODE}" == "true" ]]
}
file_marker_condition_registry["debug"]=_file_marker_is_debug_mode
```

### 4. **Create Templates**

Follow marker conventions in template filenames and use `${VAR}` substitution for dynamic content.

### 5. **Dockerfile Pattern**

```dockerfile
# Key elements for all images
ENV CONTAINER_TEMPLATE_DIR=/etc/container/templates
ENV CONTAINER_BIN_DIR=/usr/bin/container

# Install common dependencies
RUN --mount=type=bind,from=common,source=v1,target=/tmp/installer \
    bash /tmp/installer/installer.sh

# Load common files  
RUN --mount=type=bind,from=common,source=v1,target=/tmp/common \
    cp -r /tmp/common/templates/* "$CONTAINER_TEMPLATE_DIR/" && \
    cp -r /tmp/common/bin/* "$CONTAINER_BIN_DIR/"

# Load image-specific files
COPY templates/ "$CONTAINER_TEMPLATE_DIR/"
COPY --chmod=+x bin/ "$CONTAINER_BIN_DIR/"
```

## Extension Patterns

### Custom Environment Variables

`/container/custom/env/` (pointed to by `$CONTAINER_CUSTOM_ENV_DIR`) is the single,
discoverable place for all project-level environment variable declarations. It is loaded by
the environment orchestrator (`step.d/015-environment.sh`, via
`util.d/load-custom-env-files.sh`), which runs **before** any service configuration step
(`020-nginx.sh`, `040-supervisor.sh`, …), so every variable declared here is available to
templates and all subsequent steps. The pipeline derives the framework/image defaults
**again after each env-file pass**, so env-file values reach every derived variable — see
[The environment pipeline](#the-environment-pipeline-stepd015-environmentsh) above and the
caveats in [Shared Concepts](./common.md#environment-files).

**Why here instead of the Dockerfile or Compose file?**

Putting derived or dynamic values in a Dockerfile `ENV` or a Compose `environment:` block works,
but it scatters "what is my project's environment?" across multiple files and makes the dependency
between variables invisible. For example, `APP_URL` depends on `APP_PROTOCOL` and `APP_HOST`, but
a Dockerfile reader has to hunt across files to see that relationship. Declaring it here keeps that
logic in one place, version-controlled alongside the rest of the project's container configuration.

**Plain `.env` files** — for static derived values, no shell required:

```dotenv
# docker/env/10-routing.env
APP_URL=${APP_PROTOCOL}://${APP_HOST}
VITE_REVERB_HOST=${APP_HOST}
VITE_REVERB_SCHEME=${APP_PROTOCOL}
```

Every assignment is automatically exported. Variable references to already-exported variables
(like `${APP_HOST}`) are expanded by bash at source time.

**`.env.sh` files** — for dynamic lookups or any logic that needs real shell:

```bash
# docker/env/20-dynamic.env.sh
export CACHE_TTL=$(redis-cli get cache_ttl 2>/dev/null || echo "3600")
export BUILD_DATE=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
```

Must `export` explicitly — `set -a` is *not* active for `.env.sh` files.

**Load order:** plain `.env` files are sourced first (alphabetically), then `.env.sh` files
(alphabetically). Use numeric prefixes to control order within each group. Because both passes
go through `for_each_filtered_file_in_dir`, the full marker DSL works on env files too:

```
docker/env/
├── 10-routing.env           # always loaded — derives APP_URL from APP_HOST / APP_PROTOCOL
├── 10-routing.prod.env      # production only — overrides / extends 10-routing.env
├── 20-services.env          # always loaded — derives DATABASE_URL
└── 30-dynamic.env.sh        # runtime lookups (secrets manager, redis, …)
```

Mount the directory (or its parent) in your Compose file:

```yaml
volumes:
  - ./docker:/container/custom
```

In **development mode** the `005-init-custom-on-dev.sh` step automatically creates the
`custom/env/` skeleton so it shows up in your mount even on first run.

### Adding Custom Markers

The framework supports two types of markers, distinguished by their function signature:

**1. Scalar Markers (Exact Match)**

These are for simple, boolean-like conditions. They are registered with an exact string.

-   **Registry Key:** An exact string (e.g., `"https"`).
-   **Condition Function Signature:** Must take **no arguments**.
-   **Example:**
    -   Filename: `my-config.https.conf`
    -   Registry: `file_marker_condition_registry["https"]=_file_marker_is_https`
    -   Function: `_file_marker_is_https() { [[ ... ]]; }`
    -   The function `_file_marker_is_https` is called with zero arguments.

**2. Wildcard Markers (Pattern Match)**

These are for dynamic, pattern-based conditions. They are registered with a `*` wildcard. This is the preferred method for related groups of conditions, like environments or modes.

-   **Registry Key:** A pattern ending in `*` (e.g., `"env-*"`).
-   **Condition Function Signature:** Must accept **one argument**, which will be the part of the filename that the `*` matched.
-   **Example:**
    -   Filename: `my-config.env-staging.conf`
    -   Registry: `file_marker_condition_registry["env-*"]=_file_marker_is_env`
    -   Function: `_file_marker_is_env() { local env_suffix="$1"; [[ ... ]]; }`
    -   The parser matches `env-staging` against the `env-*` pattern.
    -   The function `_file_marker_is_env` is called with `"staging"` as its first argument.

1. **Create marker function**:
```bash
_file_marker_meets_condition() {
  # Your logic here
  [[ "${MY_VAR}" == "expected_value" ]]
}
```
OR a wildcard version:
```bash
_file_marker_is_mode() {
  local mode_suffix="$1" # Will receive 'web', 'worker', 'build', etc.
  [[ "${CONTAINER_MODE}" == "${mode_suffix}" ]]
}
# Register the single wildcard handler
file_marker_condition_registry["mode-*"]=_file_marker_is_mode
```

2. **Register the marker**:
```bash
file_marker_condition_registry["my-marker"]=_file_marker_meets_condition
```

3. **Use in filenames**:
```bash
config.my-marker.conf          # Only when condition met
config.prod.my-marker.conf     # Production AND condition met  
config.dev-or-my-marker.conf   # Development OR condition met
```

### Adding Custom Features

```bash
# In your image's step file
feature_registry="${feature_registry} my-feature"

# In entrypoint step
if [[ "$feature_registry" == *"my-feature"* ]]; then
  echo "Configuring my-feature..."
  # Your configuration logic
fi
```

### Adding Utility Commands

Utility commands are shell scripts placed in a `container/bin/` directory. `/container/bin` is part of `PATH` in every container (set via `CONTAINER_BIN_DIR` in `common-env.sh`), so any executable dropped there is immediately available as a regular shell command — no copying, no Dockerfile changes, and fully compatible with read-only filesystems.

**Common commands (available in all images):**

Place the script in `_common/v1/container/bin/<command-name>`. It is copied to `/container/bin/` by the installer alongside all other common container files.

```bash
# _common/v1/container/bin/my-command
#!/bin/bash
# Brief description of what the command does.
exec some-tool --some-flag
```

**Image-specific commands:**

Place the script in the image's own `container/bin/<command-name>`. It lands in `/container/bin/` via the standard `COPY container /container` step in the image's Dockerfile.

```bash
# src/my-image/1.0/container/bin/my-command
#!/bin/bash
exec some-image-specific-tool
```

After a rebuild, the command is callable from any shell inside the container:

```bash
docker exec my-container my-command
```

**Guidelines:**

- Keep commands small and focused on a single task.
- Only add a command to `_common` if it is genuinely useful across *all* images. Prefer the image-specific location otherwise.
- The command name is taken verbatim from the filename. Use `kebab-case` (e.g. `reload-supervisor`). Note that `/container/bin` precedes the system directories in `PATH`, so utility names can shadow system commands — keep names kebab-case and specific enough to never collide (e.g. `init-build-env`, not `env`).
- No `.sh` extension — the filename is the command name.

## How to Create a New Base Image (e.g., Python)

Let's walk through creating a new `python-nginx/3.12` image.

### Step 1: Create the Directory Structure

Create a new directory `src/python-nginx/3.12`. It should contain the standard directories for image-specific logic:

```
src/python-nginx/3.12/
├── container/
│   └── entrypoint/
│       ├── image-env.sh             # Python-specific environment (optional
│       │                            #   functions: features/defaults/validate)
│       └── util.d/
│           └── python-conditions.sh  # Python-specific markers
├── templates/
│   └── supervisor/
│       └── conf.d/
│           └── gunicorn.service.mode-web.conf # Python-specific templates
└── Dockerfile
```

This is the first version of a new image type, so everything lives in the version directory. Once a second version directory is needed, move what the versions share into `src/python-nginx/_common/` and keep only the drift in the version directories (see *Shared Layer per Image Type* above).

### Step 2: Write the `Dockerfile`

The `Dockerfile` for a new image should be minimal. It leverages the common installer and copies the common and image-specific files.

```dockerfile
# syntax = docker/dockerfile:1.4
ARG SOURCE_IMAGE=python:3.12-slim-bookworm

FROM ${SOURCE_IMAGE}

# ... LABELs ...

# Run the common installer script
# Pass arguments to the installer if needed (e.g., --no-nginx)
# Add Python-specific dependencies via the ENV var
ENV INSTALLER_EXTRA_DEPENDENCIES="python3-pip python3-venv"
RUN --mount=type=cache,id=apt-cache,target=/var/cache/apt,sharing=locked \
    --mount=type=bind,from=common,source=v1,target=/tmp/common \
    bash /tmp/common/installer.sh

WORKDIR /var/www/html

# Load common and image-specific files
RUN --mount=type=bind,from=common,source=v1,target=/tmp/common \
    cp -r /tmp/common/bin/* "$CONTAINER_BIN_DIR/"
COPY --chmod=+x bin/ "$CONTAINER_BIN_DIR/"
COPY templates/ "$CONTAINER_TEMPLATE_DIR/"
RUN find "$CONTAINER_BIN_DIR" -type f -name "*.sh" -exec chmod +x {} \;

ENTRYPOINT ["/usr/bin/container/entrypoint.sh"]
CMD ["supervisord", "-c", "/etc/supervisor/supervisord.conf"]
```
**Build Command:** Remember to build from the `src` directory with the common context:
`docker build --build-context common=../../_common -f python-nginx/3.12/Dockerfile -t my-python-image .`

### Step 3: Define Image-Specific Logic

-   **`container/entrypoint/image-env.sh`**: This is where you define and export environment variables specific to Python (e.g., `GUNICORN_WORKERS`, `PYTHONPATH`). This is also where you set the `CONTAINER_MODE` and populate the `feature_registry` based on the image's purpose. All three functions are optional; every default goes through `default_var` so the environment pipeline can re-derive it after the custom env files loaded (see [The environment pipeline](#the-environment-pipeline-stepd015-environmentsh)).
-   **`container/entrypoint/util.d/python-conditions.sh`**: If your Python image needs a unique marker (e.g., `.mode-gunicorn`), define the condition function and register it here.

    ```bash
    # In python-conditions.sh
    _file_marker_is_gunicorn_mode() {
      [[ "${CONTAINER_MODE}" == "gunicorn" ]]
    }
    file_marker_condition_registry["mode-gunicorn"]=_file_marker_is_gunicorn_mode
    ```

### Step 4: Add Image-Specific Templates

Place any Supervisor or Nginx templates that are unique to the Python environment in the `templates/` directory. Use the file marker DSL to control when they are rendered (e.g., `gunicorn.service.mode-gunicorn.conf`).

## Build Optimization Strategies

### Layer Caching

The installer step is expensive, so structure Dockerfiles to maximize cache hits:

```dockerfile
# Stable layers first
RUN mount-installer-and-run

# Variable content later  
COPY src/ /app/
```

### Build Context Management

Use `--build-context` to share common files without bloating individual contexts:

```bash
# From inside a version directory (src/<image>/<version>):
docker build --build-context common=../../_common -t my-image .

# Image types with a shared layer additionally get it as a second context
# (the release tooling passes it automatically):
docker build --build-context common=../../_common --build-context image-common=../_common -t my-image .
```

## Testing

The repo ships a test suite under [`tests/`](../tests/README.md). One entry point, run from the repository root:

```sh
node tests/run.mjs
```

It builds the four images under test (`nginx`, `node-nginx`, `python-nginx`, `php-nginx`), runs the unit tier and every contract, and prints one summary. Exit codes: `0` every selected test passes, `1` at least one failed, `2` setup error. The options for day-to-day work: `--build <name>` restricts the run to one build, `--only <pattern>` runs the contracts whose path, file name, or test name contains the pattern, and `--keep` keeps the containers of failed contracts for inspection.

A red contract is a disagreement between the image and its documentation: the failure names the contract, the expected value, the actual value, and one re-run command. If image and documentation disagree, the contract stays red until a human decides which side is wrong — never relax a contract to make it green.

Contracts come in three kinds: **baseline contracts** (one per build; the documented boot promises of a default boot), **migration contracts** (one per `legacy.d` layer, migration guide, and breaking-change note; the coverage ledger asserts the mapping), and **feature contracts** (one per documented behaviour of the shared runtime or of one image). A behaviour change ships with its documentation and its contract: write the guide or note first, then the contract that proves it (see [Documenting Behavior Changes](#documenting-behavior-changes)).

The unit tier runs the bats files of `tests/unit/` inside a throwaway image and covers the shipped bash libraries: the pure functions of `util.d/`, `common-env.sh`, the pure functions of the `legacy.d/` layers, and the per-image `image-env.sh`. It runs as part of every build's run; there is no separate flag.

When to update `tests/`:

-   A new documented behaviour gets a contract — a feature contract for a behaviour of the docs, a migration contract for a layer, guide, or note.
-   A change to a stable suite surface (commands, layout, helpers, the contract anatomy) updates `tests/README.md` in the same change.

Everything else — writing contracts and unit tests in detail, the compare mode and discovery diff, the warning set, testing against a downstream project — is documented in [tests/README.md](../tests/README.md).

## Debugging

### Debugging Templates

Add `[[DEBUG_VARS]]` to any template to see available variables:

```bash
# In template file
server_name ${NGINX_SERVER_NAME};
[[DEBUG_VARS]]  # Will exit with variable dump
```

## Advanced Topics & Gotchas

-   **The Bash Wrapper (`installer.sh`):** A wrapper script in `/bin/bash` is installed to automatically `source /etc/container-vars.sh`. This ensures that variables exported by `step.d/050-export-vars.sh` are available in `docker exec` sessions. Do not remove this "black magic."
-   **Docker Build Cache:** The `Dockerfile` uses a single `RUN --mount` to copy the `_common` files. This means any change in `_common` will invalidate this layer. This is an intentional trade-off for simplicity. The `installer.sh` step is separate and will remain cached unless it changes.
-   **PID 1:** `tini` is PID 1 of every image (installed by the installer as a default dependency); the container command `container/bin/run-supervisor` starts supervisord and owns the container exit code — `70` after a fatal program failure.

### File Discovery

The marker system uses filesystem operations to discover files. For directories with many files, consider organizing into subdirectories to improve performance.

### Variable Expansion

The `get_all_vars()` function filters out bash internals and common system variables to reduce template processing overhead.
It also filters out variables starting with a lower case letter or an underscore, as these are typically not intended for template use.

## Future Extensibility

The architecture is designed to accommodate future needs:

- **Version Management**: `_common/v1/` allows for `v2/` with breaking changes
- **Plugin System**: Registry pattern supports unlimited extensions
- **Multi-Architecture**: Build system works with different CPU architectures
- **Config Validation**: Framework could be extended with validation hooks

This design enables building sophisticated, maintainable container images that share common functionality while remaining flexible and extensible.

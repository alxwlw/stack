# @alxwlw/stack

## 1.28.0

### Minor Changes

- 41777b9: The names of the sync branch, the post-sync hook and the sync workflow come from the command of the canon: `<command>/v<version>`, `<command>:post-sync`. A command is lower-case letters, digits and single hyphens, starting with a letter. The reusable `renovate-post-sync.yml` takes an input `command` (default `stack`). Nothing changes for the command `stack`.
- bfd0242: `renovate-post-sync.yml` takes an optional input `registry-scope` (with `registry`) and hands it to the setup action, so the hook of a canon that lives in a private registry under its own scope installs it from there.
- 6174872: A canon may live in a private registry. The setup action takes an input `registry-scope` (with `registry`) and writes the registry of that scope into the npmrc of the job, so `bunx` finds the packages there. The wait for a published version asks the registry that npmrc names, with its token, and sends the token to the origin of that registry only.
- 6919020: The reusable workflows `check.yml` and `sync.yml` serve another canon. Both take `package` (the canon package `bunx` runs) and `registry-scope` (the scope of that package in a private registry); `check.yml` also takes `command` and `config`. The defaults are `@alxwlw/stack`, `stack` and `.stack.jsonc`, so callers need no change.

### Patch Changes

- Updated dependencies [4cebd40]
- Updated dependencies [6fff5fa]
- Updated dependencies [cff0cf4]
- Updated dependencies [b4972ac]
- Updated dependencies [3086aae]
- Updated dependencies [2dcd2b8]
- Updated dependencies [c5a052d]
- Updated dependencies [876e87e]
  - @alxwlw/stack-engine@1.28.0
  - @alxwlw/repo-rules@1.28.0

## 1.27.0

### Minor Changes

- 1422784: Messages of the command, of `repo-rules` and of the oxlint preset are now in English; quoted names use `"` instead of
  guillemets. Finding codes, exit codes and the shape of `--json` are unchanged, but `repo-rules --json` now writes the
  minus sign of `message` as the ASCII `-`.
- c9ec6cb: The command entry is now a node script, `src/cli.mjs`, that starts Bun. Without Bun on `PATH` the command prints
  one line saying so and exits with code 2, where the shell used to fail with "command not found". The engine gains
  the entry point `@alxwlw/stack-engine/start` for canon packages. `pnpm install` updates `node_modules/.bin/stack`
  to the new file. Run from `node_modules/.bin` (`pnpm exec`, `npx`), the command now needs both node and Bun on
  `PATH`. `bunx` needs only Bun when `PATH` has no `node` or a working one: a `node` shim with no version to resolve
  fails `bunx` too.

  Signals are handled by the node process now: `nohup stack …` no longer survives SIGHUP, and SIGKILL on the node
  process leaves Bun running. Under a proto `node` shim, Bun does not inherit the node version the shim pinned
  (`PROTO_NODE_VERSION`, whether set by the shim or by hand).

- 803fd80: `--help` and `-h` now print help for the command line and for every command, and `--version` prints the versions of
  the canon and the engine. A run without a command prints the general help on stderr and still exits with code 2. A
  parsing error now points at `--help` and drops Node's advice about positional arguments.
- 3cd65c7: Messages of the sidecar action and the descriptions of its inputs and outputs are now in English; quoted values use `"`
  instead of guillemets. Inputs, outputs, defaults, exit codes and behaviour are unchanged. A workflow that calls
  `alxwlw/stack/.github/actions/sidecar@v1` gets the new texts when the `v1` tag moves.
- 24ef403: The texts of the reusable workflows (`check`, `gates`, `sync`, `renovate`, `renovate-post-sync`) and of the setup
  action are now in English: descriptions of inputs and secrets, step names, `::error::` and `::warning::` messages and
  the summary of `gates`; quoted values use `"` instead of guillemets. Job names, inputs, secrets, step ids, outputs,
  defaults, exit codes and behaviour are unchanged. A caller of `@v1` gets the new texts when the `v1` tag moves.

### Patch Changes

- Canon pins move: proto 0.65.2, pnpm 12.31.0, oxlint 1.99.0, oxfmt 0.84.0, knip 6.58.0, the Nest packages 12.7.6, `@tanstack/react-query` 5.108.9, `@tanstack/react-table` 9.3.7, zustand 5.1.1, lucide-react 1.96.0, `@vitejs/plugin-react` 6.4.0, viem 2.58.15.
- @alxwlw/stack-engine@1.27.0
  - @alxwlw/repo-rules@1.27.0

## 1.26.0

### Minor Changes

- 9f8c022: Two new opt-in file groups for the `node` profile, both synced verbatim.

  `deploy` puts `scripts/ci/deploy-env.sh` in place: it re-points the floating tags of the images at the build of a
  commit and then moves the `env/<production|staging>` branch to that commit. See
  [Environment branch](https://github.com/alxwlw/stack#environment-branch).

  `healthcheck` puts `scripts/healthcheck.mjs` in place: the container healthcheck that asks Redis for the readiness key
  `sg:service:healthy:<name>`. The repository installs `ioredis` itself; the script is written for `ioredis` 6, and
  with an older one the output stays as clean but the reason may be another code. See
  [Readiness key](https://github.com/alxwlw/stack#readiness-key).

  A repository that enables a group and already has its own file at that path: `sync` overwrites it with the canon's
  file, so compare the two first. A healthcheck of your own may differ in behaviour: this one goes to `localhost` when
  neither `REDIS_URL` nor `REDIS_HOST` is set, exits `2` without a service name and sets no deadline on a reply, so keep
  a `--timeout` on the container healthcheck. It sends `REDIS_PASSWORD` only together with `REDIS_USERNAME`: for a Redis
  that has only `requirepass`, set `REDIS_USERNAME=default` or `REDIS_URL`.
  The script prints its own lines only, so that the address, the user and the password stay out of the health log: a
  check that could not ask Redis prints `healthcheck error: <reason>` with a fixed text or an error code, and a refused
  `SELECT` prints `healthcheck warning: …`. A healthcheck of your own that printed the message of an error now prints a
  code. Percent-encode the user and the password in `REDIS_URL`: a URL that does not parse ends with code `1` and
  `healthcheck error: REDIS_URL is not a valid URL`.

  `sync` does not set the executable bit, so call the files through `bash`, `node` or `bun`. Without the new groups
  nothing changes.

- bfd2011: A new opt-in group `renovate-post-sync` for the `node` and `contracts` profiles. It puts
  `.github/workflows/renovate-post-sync.yml` in place: on every push to a `renovate/**` branch it runs the
  repository's `stack:post-sync` script and commits what the script changed. The script runs in a job without a write
  token; a second job, which runs no code of the branch, pushes the commit and refuses a change under `.github/`. See
  [Post-sync on Renovate branches](https://github.com/alxwlw/stack#post-sync-on-renovate-branches).

  It needs the `stack:post-sync` script in the root `package.json` and the GitHub App Renovate runs under, secrets
  `RENOVATE_APP_ID` and `RENOVATE_APP_PRIVATE_KEY`, with `Contents: write`.

  A repository that enables the group and already has its own file at that path: `sync` overwrites it with the
  canon's file, so compare the two first. Without the group nothing changes.

  Enable the group once the `v1` tag has moved to this release: until then `renovate-post-sync.yml@v1` does not exist
  and the workflow is invalid.

- 0aa4e34: The setup action takes a new input, `git-identity` (default `'false'`): with `'true'` git gets the user `ci`
  `<ci@example.invalid>` and the default branch `main` for that job only, without a write to `~/.gitconfig`.

  The action also installs the proto version that `.prototools` pins (`proto = "x.y.z"`) instead of the latest one.
  Once `v1` moves, this reaches every job on the setup action and on the reusable `check.yml`, `gates.yml` and
  `sync.yml`. See [CI](https://github.com/alxwlw/stack#ci).

- 1206c5d: A new action, `alxwlw/stack/.github/actions/sidecar@v1`: one step starts a container next to a job (Postgres, Redis,
  MinIO), waits until it is ready, hands over `host` and `port`, and removes the container at the end of the job, a
  failed or cancelled one included. It works on a runner that itself runs in a container, with the Docker that runs
  that container, and on a runner on the machine. Nothing changes for a workflow that does not call it. See
  [Service containers](https://github.com/alxwlw/stack#service-containers).

### Patch Changes

- d316b8a: The Renovate preset `night.json5` now sets `updateNotScheduled: false`. Before, the window held back only new branches:
  open ones were still rebuilt by a run outside it, so their CI took the runners during the day. An open PR that gets a
  conflict now waits for the night, or for the rebase checkbox in the PR. Vulnerability PRs ignore the window as before.
- Updated dependencies [7627705]
  - @alxwlw/stack-engine@1.26.0
  - @alxwlw/repo-rules@1.26.0

## 1.25.0

### Minor Changes

- e58343d: New reusable workflow `alxwlw/stack/.github/workflows/gates.yml@v1`: it runs the moon tasks `lint`, `format`,
  `typecheck` and `test` of a repository and fails when one of them would not run. Nothing changes for a repository
  that does not call it. How to start: the section
  [Gates](https://github.com/alxwlw/stack#gates) of the README.
- 1542703: `@alxwlw/oxlint-config` has a new entry point for `oxlint.config.{ts,mts}`: every preset (`base`, `node`, `nest`,
  `react`, `next`, `library`) as an object, read from the same `.jsonc` files, and two layers to spread into
  `overrides`. `reactLayer` is what `react` adds to `base`; `outOfProgramLayer` is the `base` override for files
  outside the tsc programs. See
  [Rule layers](https://github.com/alxwlw/stack/blob/main/packages/oxlint-config/README.md#rule-layers).

  `reactLayer` turns `react/refs` and `react/set-state-in-effect` off, as the `react` preset does, although oxlint
  enables both together with the `react` plugin. A repository whose own override enables that plugin has them on today and
  loses them when it switches to the layer, unless its override writes `error` for both. With
  `--report-unused-disable-directives` the disable comments for these rules then show up as unused.

  `stack` accepts `oxlint.config.{ts,mts}` in place of the seeded `.oxlintrc.json`: `sync` does not add the JSON file
  next to it, and `check` reports `canon-not-extended` when the file does not import `@alxwlw/oxlint-config`. `check`
  now reads .oxlintrc.jsonc the same way. oxlint refuses a JSON and a TypeScript config in one directory, so delete
  the seeded `.oxlintrc.json` when you write the TypeScript one.

  The `lint` task of the `moon-tasks` group now hashes the oxlint config under any of its four names, at the
  repository root and in the project directory, so an edit of a nested config no longer returns a cached result.
  `sync` rewrites the oxlint tasks file of the group.

  For the author of a canon: the engine has a new seed kind, `module-import`, and a key of `seeds` may now name a path
  from the `satisfiedBy` list of a canon file.

### Patch Changes

- Updated dependencies [1542703]
  - @alxwlw/stack-engine@1.25.0
  - @alxwlw/repo-rules@1.25.0

## 1.24.0

### Minor Changes

- 5fa3d73: Catalog `dev` gains `playwright`, at the version of `@playwright/test`; the canon moves the two together. `stack sync` writes the entry for a repository that refers to it as `catalog:dev`, and moves `playwright` there from another catalog of the same major (see the note on catalogs for when a move is left to you). An inline version is not touched: in `dependencies` or `devDependencies` it gets `inline-version`, so declare `playwright` as `catalog:dev` in the sync PR. A `playwright` left outside `catalog:dev` next to `"@playwright/test": "catalog:dev"` can fall behind at the next canon bump: the lockfile then holds two versions of Playwright, and the Playwright test runner can fail to find the tests.
- c32bf5a: Of the canon's entries in `dev` and `libs`, `stack sync` now writes only those the repository refers to as `catalog:<name>`, in a `package.json` or in `overrides`.

  In the sync PR:

  - other entries of the canon are deleted, and `stack check` reports one as `catalog-unused`. An entry stays when an exception with its `catalog` and `name` holds it, when it is under a YAML anchor or alias or its value is not one line, and while some `package.json` does not parse;
  - a canon package taken from a catalog of your own moves to the canon's catalog when the major is the same (for `0.x`, the minor too): the references are rewritten and the old entry is deleted, also when nothing refers to it. The references take the canon's version, which can be lower or higher than yours; in `peerDependencies` your range becomes that exact version.

  Left to you:

  - an inline version. `inline-version` reports it in `dependencies` and `devDependencies`; in `peerDependencies` and `optionalDependencies` it is not reported;
  - a package from your own catalog of another major or with another kind of range, taken from it by `overrides` (directly or as `$<package>`), or whose entry is under a YAML anchor or alias, is not one line, or is written under both `catalog` and `catalogs.default`;
  - a package whose move an exception stops (on the pair, or on writing the canon's entry), whose canon catalog is a YAML alias in your file, or that the canon keeps in two catalogs;
  - every move while some `package.json` does not parse;
  - the catalogs of a nested `pnpm-workspace.yaml` (a sample, a template): the references of its packages are rewritten together with the root's, but only the root workspace file is edited. Add the `libs` or `dev` entry to the nested file by hand or from the `stack:post-sync` script, otherwise `pnpm install` there fails with `No catalog entry … was found`.

  `libs` gains `vite`, `@vitejs/plugin-react`, `viem`, `clsx`, `tailwind-merge`, `@testing-library/react`, `class-variance-authority`, `tw-animate-css`, `@happy-dom/global-registrator`, `yaml` and `recharts`. With `libs` enabled, one of them declared with an inline version in `dependencies` or `devDependencies` is now an `inline-version` finding. If your own `libs` catalog already holds one of them, that entry is now the canon's: `sync` sets it to the canon's version, across a major too, or deletes it when nothing refers to it.

  To take a canon package you do not use yet, declare it (`"vite": "catalog:libs"`), run `stack sync`, then `pnpm install`.

  In the `knip` group, `sync` updates `knip.base.json`: its schema URL now points at knip 6.

### Patch Changes

- Updated dependencies [c32bf5a]
  - @alxwlw/stack-engine@1.24.0
  - @alxwlw/repo-rules@1.24.0

## 1.23.1

### Patch Changes

- e0b5fcb: The canon's foundry pin moves to 1.11.0: `stack sync` rewrites the `version` input of every `foundry-rs/foundry-toolchain` step to `v1.11.0`, and `stack check` reports a step still on `v1.10.1` until then.
- 2badf62: `stack sync` keeps the version that `pnpm-lock.yaml` still holds in the `minimumReleaseAgeExclude` entry of each of the canon's own packages, next to the new one (`<name>@<locked> || <version>`). Before, the entry named the new version alone, and with an active `minimumReleaseAge` the `pnpm install` after `sync` failed with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` when the previous release was younger than the age: a second release within a day opened no sync PR.
- Updated dependencies [2badf62]
  - @alxwlw/stack-engine@1.23.1
  - @alxwlw/repo-rules@1.23.1

## 1.23.0

### Minor Changes

- b5bbb6a: A new report-only rule `catalog-source` (no parameters) finds a canon package that a repository takes from a catalog other than the one the canon keeps it in: a `catalog:` reference in `dependencies` or `devDependencies` that points elsewhere, an entry for the package in such a catalog of `pnpm-workspace.yaml`, and an `overrides` entry of `pnpm-workspace.yaml` or `pnpm.overrides` of the root `package.json` that is not `catalog:<the canon's catalog of that package>`, the canon version, `workspace:…` or `$<same name>` resolving to one of those through the root `package.json`. `sync` changes nothing for it, and a canon that does not list the rule gets no findings. An exception `{ catalog, name }` names the other catalog (`default` for `catalog:`) and holds the references and the entry there, not the drift of the canon's own entry nor an `overrides` entry, which is held by an exception on its file. The exceptions schema of `@alxwlw/stack` names the new rule.
- 8283d60: An exception in the consumer's settings file can be narrowed to one rule with the new optional key `rule`, the code of a finding (the word before the colon in a line of `check`), for both forms of address. Without it an exception holds every finding at its address, as before. A narrowed exception holds only the findings of that code, so one workflow file can keep the finding of one rule while the other rules still check and fix it. With a narrowed exception the pin copies follow the repo's own toolchain file, and an image tag is left alone for a held catalog entry, only when the code fits the state of that file or entry (`file-drift` or `file-missing`, `catalog-drift` or `catalog-missing`). A `rule` that is not a code an exception can hold is a configuration error (exit code 2); a narrowed exception that covers nothing is reported as stale with the rule named. The generated JSON schema gets the same key.
- 2543548: The canon now turns on four rules that the engine already had: `release-age` (`minimumReleaseAge` of at least 1440 minutes), `catalog-source`, `action-input-pin` (foundry, in the `version` input of `foundry-rs/foundry-toolchain`) and the `toolchain-pin` parameters (`latest`, the moon pin in `@moonrepo/cli` and in the `moonrepo.dev/install/moon.sh` installer, the uv pin in the `version` input of `astral-sh/setup-uv`, the tag of the `mcr.microsoft.com/playwright` image behind `@playwright/test` of catalog `dev`).
  `stack sync` rewrites these by itself: a missing `minimumReleaseAge` is written as 1440, the copies of the moon, uv and bun pins, the Playwright image tag and the foundry version are replaced in place, and a bare `latest` of any pinned tool (node, bun, pnpm, proto, moon, uv) becomes the pin.
  These are left to you, and `check` reports them: a `foundry-rs/foundry-toolchain` step without the `version` input, a `minimumReleaseAge` below 1440, a package of the canon declared from a catalog other than the canon's (`catalog:legacy` instead of `catalog:dev`, a `package.json` reference, an entry of another catalog, or an `overrides` entry), and a foundry `version` that is an expression (`${{ … }}`) or sits under a YAML anchor. A place that cannot follow the canon is held by an exception: `{ "file": …, "rule": …, "reason": … }`, and for a catalog entry `{ "catalog": …, "name": …, "rule": …, "reason": … }`.
  An explicit `minimumReleaseAge` turns on the strict mode of pnpm: a package younger than a day is installed only when `minimumReleaseAgeExclude` names it.
- 9d24907: A new rule `release-age` requires `minimumReleaseAge` in `pnpm-workspace.yaml` to be set and at least `minutes`, its only parameter (a whole number of minutes above zero, checked when the canon is read). When the key is absent or empty, `sync` writes the number; a smaller value, `0` included, and a value that is not a whole number of minutes are one finding with no change, fixed by hand. An exception `{ file }`, with or without `rule: "release-age"`, holds the finding and the write. A canon that does not list the rule gets no findings from it. The exceptions schema of `@alxwlw/stack` names the new rule. When the rule `release-age-exclude` is enabled too, the same `sync` run that writes the key also writes the `minimumReleaseAgeExclude` entries of the own packages, so the following `pnpm install` does not reject their fresh versions; a held finding writes neither. With `release-age` off, `release-age-exclude` now reads the key as the rule does: a reference to an anchor counts as a set age, and a value that is not a whole number of minutes (`true`, `1440.5`) no longer does.
- 2885a81: The Renovate preset now also switches off the tag of the `mcr.microsoft.com/playwright` image and the `version` input of `astral-sh/setup-uv` and `foundry-rs/foundry-toolchain`, the places `stack sync` moves since the canon turned the pin rules on. The actions themselves are still updated by Renovate.

### Patch Changes

- 5c1fbfb: Canon pins move: bun 1.5.0 and `@types/bun` 1.5.0, hadolint 2.17.0, knip 6.57.0, the Nest packages 12.7.3, react-router 8.5.5, `@tanstack/react-query` 5.108.8. In `@types/bun` 1.5.0 `exitCode` of `Bun.spawnSync` is `number | null` (`null` when a signal ended the process), so code that passes it on as a `number` stops type-checking.
- Updated dependencies [9c619ca]
- Updated dependencies [b5bbb6a]
- Updated dependencies [8283d60]
- Updated dependencies [9d24907]
- Updated dependencies [5a18f35]
  - @alxwlw/stack-engine@1.23.0
  - @alxwlw/repo-rules@1.23.0

## 1.22.1

### Patch Changes

- 18d0df6: The `canon.json5` Renovate preset turns on `osvVulnerabilityAlerts`: Renovate starts opening `[SECURITY]` pull requests for direct dependencies with a known vulnerability, read from osv.dev. With the automerge preset a patch vulnerability fix merges without the 3-day wait. It takes effect when the `v1` tag moves, and the Dependabot alerts permission of the Renovate App can be removed.
- a343e0f: The npm page of every package has a README, a description, keywords and a link to its directory. `@alxwlw/stack` and `@alxwlw/stack-engine` had no README before.
- 97e8819: The rollout reaches every repository where the App is installed and the sync workflow is active on the default branch. There is no list to join any more, and the dispatch goes to the repository's default branch. A delivery that did not happen turns the rollout run red.
- Updated dependencies [a343e0f]
  - @alxwlw/stack-engine@1.22.1
  - @alxwlw/repo-rules@1.22.1

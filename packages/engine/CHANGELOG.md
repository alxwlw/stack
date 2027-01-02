# @alxwlw/stack-engine

## 1.30.1

### Patch Changes

- 812fc0b: The README that `create` writes now offers to try the canon on a copy of a repository before it is published, names the system library that Node can miss on a minimal Linux, says that the `minimumReleaseAgeExclude` lines which `pnpm install` adds belong in the commit, and says that a repository on pnpm 10 without a delay of its own, whose `minimumReleaseAgeExclude` does not name the three packages of a release, passes `pnpm add` and fails at a later `pnpm install`, the one after `sync` or the one in CI. A canon created earlier keeps its README.
- @alxwlw/repo-rules@1.30.1

## 1.30.0

### Minor Changes

- a989cd9: A new command of a canon author, `stack-engine release-notes <tag>`, prints the text of a GitHub Release: what the changelog of each published package says about that version. The new reusable workflow `canon-github-release.yml` writes the release of a tag with that text. `create` does not add the calling workflow; [GitHub Release](https://github.com/alxwlw/stack/blob/main/docs/workflows.md#github-release) has it.
- a989cd9: `create` writes a canon that also lints. Its consumers get `.oxlintrc.json`, with the category `correctness` and `typescript/no-explicit-any` as errors, and the workflow `<command>-lint.yml`, which runs `oxlint` on every pull request; the instructions for agents name the rule and the command. The canon repository pins `npm`, so `proto install` brings the version that `npm trust` needs. Its README now says what `sync` changes in a repository before it changes it, and how to hold something back. A canon created earlier does not change: [The linter of a new canon](https://github.com/alxwlw/stack/blob/main/docs/canon-author.md#the-linter-of-a-new-canon) says how to add the linter by hand.

### Patch Changes

- 184a2e6: The README that `create` writes now says, for those who install tools with proto, how to give the repository being connected its tools before the first `sync`: proto picks a version by the directory, so without that `pnpm` may not start there. It also says that `sync` sets `packageManager` to the pnpm of the canon, which can lower a newer one. A canon created earlier keeps its README.
- @alxwlw/repo-rules@1.30.0

## 1.29.0

### Minor Changes

- d824f56: A manifest can have entries with `"strategy": "block"`: text that `sync` keeps between two markers in a `.md`
  file such as AGENTS.md or CLAUDE.md, leaving the rest of the file to the repository; `check` reports a missing or edited
  block, and `canon-block` for broken markers or when none of the existing files reads as UTF-8. A canon written by
  `stack-engine create` now carries instructions for coding agents this way. For the consumers of an existing canon
  nothing changes until it adds such an entry. Its config schema gets the new code, so run `stack-engine schema` with the
  engine update.

### Patch Changes

- @alxwlw/repo-rules@1.29.0

## 1.28.5

### Patch Changes

- c94092f: The author's canon package is now `@alxwlw/canon`, and the package page of the engine names it. The `package` input of the shared workflows `check.yml` and `sync.yml` at `v1` defaults to `@alxwlw/canon`. A caller that passes `package` changes nothing. A caller that leaves it out and runs a version of the author's canon older than 1.30.0 passes `package: '@alxwlw/stack'` itself: those versions are not published under the new name.
- @alxwlw/repo-rules@1.28.5

## 1.28.4

### Patch Changes

- 3ce72a6: Fix: the setup action sets `MOON_PLUGINS_USE_URL_DIST=true` for the job, unless the job sets the variable itself. moon 2.3.1 to 2.6.10 takes the plugins of configured toolchains from `ghcr.io/moonrepo`, which answers 403, so without a cache every moon command that loads such a workspace failed; with the variable moon downloads the same versions from GitHub releases. The action now calls `titon/setup-toolchain`, the new name of `moonrepo/setup-toolchain`, at the same commit: GitHub does not promise a redirect for a renamed action.
- @alxwlw/repo-rules@1.28.4

## 1.28.3

### Patch Changes

- eacf2e5: Fix: the setup action installs proto 0.65.3 when `.prototools` names a version from 0.57.0 to 0.65.2. These take their plugins from `ghcr.io/moonrepo/*`, which answers 403, so a job without a cache of them failed at `proto install`; `check.yml` and `sync.yml` call this action, so the sync PR with a newer pin could not open either. A job that calls the action at `v1` gets this without a change, and `.prototools` is not edited. Two cases stay: a job that calls `setup-toolchain` by itself, and moon 2.6.10 in a workspace that configures moon toolchains, which downloads its own plugins from the same address and fails without a cache of them.
- @alxwlw/repo-rules@1.28.3

## 1.28.2

### Patch Changes

- 3d00e8f: Fix: `create` writes proto 0.65.3. The moonrepo project is now titon and `ghcr.io/moonrepo/*` answers 403, so proto 0.65.2 without a plugin cache fails at `proto install` with `Failed to load plugin from ghcr.io/moonrepo/schema_tool:0.20.0`, and the first CI run of a new canon was red. A canon that already exists sets `proto = "0.65.3"` by hand in its `.prototools` and in `packages/canon/canon/files/prototools`. Its consumers get the pin with its next release, but `sync.yml` installs the tools at the old pin before it opens the sync PR: a consumer whose runner has no proto plugins cached sets `proto = "0.65.3"` in its own `.prototools` by hand first.
- @alxwlw/repo-rules@1.28.2

## 1.28.1

### Patch Changes

- 037e24c: Fix: `publish` publishes a package after every package of the repository it depends on, not in the alphabetical order of the directories, so a publish that stops half way leaves no version that cannot be installed. Packages that depend on each other are the exception: between them the gap stays until the tag is run again.
- 3cf0d9d: Fix: the `rollout.yml` that `create` writes now starts a rollout only after a `publish` run that a tag push started. A canon that already exists must change the `if:` line of that file by hand: see [Rollouts](https://github.com/alxwlw/stack/blob/main/docs/canon-author.md#rollouts).
- @alxwlw/repo-rules@1.28.1

## 1.28.0

### Minor Changes

- 4cebd40: A canon repository releases itself with three reusable workflows: `canon-publish.yml` (npm, trusted publishing), `canon-publish-registry.yml` (a private registry) and `canon-rollout.yml` (dispatch to the consumers of the App of the canon). They run the engine of their own commit and install no dependencies.
- 6fff5fa: `stack-engine create <dir> --package <name> --command <name> --repo <owner/name>` writes the repository of a new canon: a small canon package, its CI, release and rollout through the reusable workflows, and a README with the steps that are left. With `--registry <host>` the canon is private: it is published to that npm registry and its consumers read it from there.
- cff0cf4: The engine ships its sources and test helpers under `./internal/*` for the tests of a canon of the same author; nothing there is promised, so pin the engine to an exact version. `@alxwlw/stack-engine/start` now has a type declaration, so a canon can type-check its `cli.mjs`.
- 3086aae: The `renovate-preset` rule takes `moved`, a map of former preset address → new address: `check` reports a former address in the Renovate config and `sync` replaces it in place.
- c5a052d: `stack-engine rollout` and `stack-engine schema`. `rollout` dispatches `<command>-sync.yml`, named after the command of the canon, in every repository of the App installations that has this workflow active, so each canon reaches its own consumers only; `rollout --list` prints them. `schema` writes `schema.json` next to the `canon/` directory of the canon package, and `schema --check` fails when the file is stale. `schema.json` of `@alxwlw/stack` is now written by this command: the same schema, every object and list on its own lines.
- 876e87e: The engine has a command for authors of a canon, `stack-engine`: `version`, `sync-version`, `check-tag` and `publish`. It releases the packages of `packages/*` in lockstep and publishes them to npm with provenance, or to the `publishConfig.registry` of a package with the token of the npmrc of the job.

### Patch Changes

- b4972ac: An own package among the dependencies of the canon is expected in the exact version written there. A range, `workspace:` or `catalog:` still means the version of the canon package.
- Updated dependencies [2dcd2b8]
  - @alxwlw/repo-rules@1.28.0

## 1.27.0

### Patch Changes

- @alxwlw/repo-rules@1.27.0

## 1.26.0

### Patch Changes

- 7627705: `stack init` writes `with` one group per line when the single line would be longer than 100 columns, so that the new
  `.stack.jsonc` passes `oxfmt --check`.
- @alxwlw/repo-rules@1.26.0

## 1.25.0

### Minor Changes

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

- @alxwlw/repo-rules@1.25.0

## 1.24.0

### Minor Changes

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

- @alxwlw/repo-rules@1.24.0

## 1.23.1

### Patch Changes

- 2badf62: `stack sync` keeps the version that `pnpm-lock.yaml` still holds in the `minimumReleaseAgeExclude` entry of each of the canon's own packages, next to the new one (`<name>@<locked> || <version>`). Before, the entry named the new version alone, and with an active `minimumReleaseAge` the `pnpm install` after `sync` failed with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` when the previous release was younger than the age: a second release within a day opened no sync PR.
- @alxwlw/repo-rules@1.23.1

## 1.23.0

### Minor Changes

- 9c619ca: A new rule `action-input-pin` keeps an input of a named action's step on a version from the canon's settings, for a tool that has no pin in `.prototools`. Its parameter `pins` is a non-empty list of `tool`, `action`, `input`, `prefix` (optional) and `version` (N.N.N), checked when the canon is read; two entries for one `action` and `input` are an error of the canon, and so is an entry for an input that `toolchain-pin` already reads.
  `check` reports one finding per workflow file for values `sync` can replace (`sync` rewrites them in place, together with the `toolchain-pin` copies of the same file) and one more for a step without the input or with a value that cannot be replaced (an expression, a block scalar, an input without a value, a value or a `with` that has a YAML anchor or is taken by an alias): those are fixed by hand. An exception `{ file }` holds both. A canon that does not list the rule gets no findings from it.
- b5bbb6a: A new report-only rule `catalog-source` (no parameters) finds a canon package that a repository takes from a catalog other than the one the canon keeps it in: a `catalog:` reference in `dependencies` or `devDependencies` that points elsewhere, an entry for the package in such a catalog of `pnpm-workspace.yaml`, and an `overrides` entry of `pnpm-workspace.yaml` or `pnpm.overrides` of the root `package.json` that is not `catalog:<the canon's catalog of that package>`, the canon version, `workspace:…` or `$<same name>` resolving to one of those through the root `package.json`. `sync` changes nothing for it, and a canon that does not list the rule gets no findings. An exception `{ catalog, name }` names the other catalog (`default` for `catalog:`) and holds the references and the entry there, not the drift of the canon's own entry nor an `overrides` entry, which is held by an exception on its file. The exceptions schema of `@alxwlw/stack` names the new rule.
- 8283d60: An exception in the consumer's settings file can be narrowed to one rule with the new optional key `rule`, the code of a finding (the word before the colon in a line of `check`), for both forms of address. Without it an exception holds every finding at its address, as before. A narrowed exception holds only the findings of that code, so one workflow file can keep the finding of one rule while the other rules still check and fix it. With a narrowed exception the pin copies follow the repo's own toolchain file, and an image tag is left alone for a held catalog entry, only when the code fits the state of that file or entry (`file-drift` or `file-missing`, `catalog-drift` or `catalog-missing`). A `rule` that is not a code an exception can hold is a configuration error (exit code 2); a narrowed exception that covers nothing is reported as stale with the rule named. The generated JSON schema gets the same key.
- 9d24907: A new rule `release-age` requires `minimumReleaseAge` in `pnpm-workspace.yaml` to be set and at least `minutes`, its only parameter (a whole number of minutes above zero, checked when the canon is read). When the key is absent or empty, `sync` writes the number; a smaller value, `0` included, and a value that is not a whole number of minutes are one finding with no change, fixed by hand. An exception `{ file }`, with or without `rule: "release-age"`, holds the finding and the write. A canon that does not list the rule gets no findings from it. The exceptions schema of `@alxwlw/stack` names the new rule. When the rule `release-age-exclude` is enabled too, the same `sync` run that writes the key also writes the `minimumReleaseAgeExclude` entries of the own packages, so the following `pnpm install` does not reject their fresh versions; a held finding writes neither. With `release-age` off, `release-age-exclude` now reads the key as the rule does: a reference to an anchor counts as a set age, and a value that is not a whole number of minutes (`true`, `1440.5`) no longer does.
- 5a18f35: The `toolchain-pin` rule takes `latest`, `sites` and `images` parameters from the canon settings, checked for shape and against the canon's `.prototools` and `catalogs.json` when the canon is read; a repeat inside a list (two `sites` entries for one place, two `images` entries for one image) is an error of the canon.
  With `latest` on, a value `latest` in a place the rule reads is a pin copy of a tool that has a pin of the form N.N.N, and `sync` writes the whole pin.
  A `sites` entry reads a pin copy at a place of the canon's choosing: a `<package>@<version>` literal in a Dockerfile (`package-literal`), an input of a named action's step (`action-input`), or the version after `--` behind an installer URL in a `run` line (`installer`). A place that a built-in one already reads is corrected once.
  An `images` entry makes the tag of an image in a Dockerfile `FROM` (`<image>:<tagPrefix><version>` with an optional suffix) follow an entry of a canon catalog at the tag's precision; a tag without the prefix, `latest`, a variable or a digest is not a copy, an exception `{ catalog, name }` on the entry holds the tag, and the finding ends with `the tag of <image> follows <package> of catalog <catalog>`.

### Patch Changes

- @alxwlw/repo-rules@1.23.0

## 1.22.1

### Patch Changes

- a343e0f: The npm page of every package has a README, a description, keywords and a link to its directory. `@alxwlw/stack` and `@alxwlw/stack-engine` had no README before.
- Updated dependencies [a343e0f]
  - @alxwlw/repo-rules@1.22.1

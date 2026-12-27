# stack

Toolchain canon for a family of repositories: one source of truth for lint/format config,
`tsconfig` presets, CI workflows, moon task definitions and pinned dependency versions, kept in
sync by a small CLI instead of copy-pasted by hand.

## What it is

`stack` is three things:

- a **CLI** (`stack init | sync | check`) that seeds a repo with the canon's files, keeps them in
  sync, and fails CI the moment a repo's copy drifts from the canon;
- a **file canon**: `.editorconfig`, `.gitleaks.canon.toml`, `.yamllint`, `.markdownlint-cli2.jsonc`,
  `.prototools` (+ vendored `proto` plugins), `.oxfmtrc.jsonc`, `.oxlintrc.json`, `tsconfig.options.json`,
  GitHub Actions workflows and `moon` task files, chosen per repo **profile**;
- a **dependency catalog**: pinned versions for the shared toolchain (TypeScript, oxlint, oxfmt, …)
  and, opt-in, for common application libraries, synced into a pnpm workspace's
  `pnpm-workspace.yaml#catalogs`, each repo getting only the entries it refers to.

A repo adopts the canon once, drifts away from it never (or gets caught doing so in CI).

Terms used here and in the code (profile, group, drift, exception, rollout, …) are defined in [`GLOSSARY.md`](./GLOSSARY.md).

## Who it's for

Repositories already on:

- **pnpm** workspaces with **moon** as the task runner
- **proto** for toolchain pinning (node/bun/pnpm/moon)
- **TypeScript 7**
- **oxlint** + **oxfmt** for lint/format (not eslint/prettier)

The CLI's sync/drift-check mechanism is generic, but the file contents this repo ships are opinionated
for that exact stack.

## Packages

Released in lockstep — all five always share one version number.

| Package                 | What it ships                                                                                                                                                                                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@alxwlw/stack`         | The `stack` CLI (`init`, `sync`, `check`) and the canon file/catalog sources it syncs                                                                                                                                                  |
| `@alxwlw/stack-engine`  | The engine of `stack`: rules, groups, readers and the command function. The canon package `@alxwlw/stack` depends on it, so a consumer does not install it. Its command `stack-engine` creates and releases a canon of your own        |
| `@alxwlw/oxlint-config` | oxlint presets — `base`, `node`, `nest`, `react`, `next`, plus the `library` overlay — plus an in-house `stack` JS plugin; an object entry with the same presets and two [rule layers](./packages/oxlint-config/README.md#rule-layers) |
| `@alxwlw/tsconfig`      | TypeScript 7 `tsconfig` presets — `base`, `node`, `library`, `react`, `refs`, `nest`, `bun`                                                                                                                                            |
| `@alxwlw/repo-rules`    | Whole-repo rules from the defect corpus — long files, unjustified suppressions, skipped tests, `Number(x) \|\| <default>`, removed assertions — with a shrink-only baseline; Node ≥ 20, no bun                                         |

`@alxwlw/oxlint-config` and `@alxwlw/tsconfig` also work standalone — see each package's own README.
`@alxwlw/stack` is what wires all of it into a repo and keeps it there.

To make a canon of your own, read [Your own canon](docs/canon-author.md).

## Quick start

```bash
pnpm add -D @alxwlw/stack
npx stack init --profile node
npx stack sync
```

The CLI requires **bun** on `PATH`: it uses Bun-only APIs. The entry itself is a small node script that
starts Bun, so without Bun `npx stack …` prints one line saying so and exits with code 2. Run from
`node_modules/.bin` (`pnpm exec`, `npx`), it needs both node and Bun. `bunx` needs only Bun when `PATH` has no
`node` or a working one: a `node` shim with no version to resolve fails `bunx` too.

`init` writes `.stack.jsonc` at the repo root (it refuses to run if one already exists):

```jsonc
{
	"$schema": "./node_modules/@alxwlw/stack/schema.json",
	"profile": "node",
	"with": [],
	"exceptions": [],
}
```

These four keys are the whole file. Any other top-level key, and any key of an exception other than `file`,
`catalog`, `name`, `rule` and `reason`, is a configuration error: a typo such as `"wiht"` stops `check` and `sync`
with exit code `2` instead of silently switching the groups off.

`sync` seeds or updates every canon file that applies to the chosen profile and groups, and pins the
canon's dependency versions the repo refers to into `pnpm-workspace.yaml#catalogs`. Some files are synced **verbatim**
(canon owns the content forever, e.g. `.prototools`, `.oxfmtrc.jsonc`); others are **seeded once**
and then left alone (`create-if-absent`, e.g. `.gitleaks.toml`, `.oxlintrc.json` — the repo owns them
from that point on). The oxlint seed is not written when the repo already has the config under another of its names,
`.oxlintrc.json`, .oxlintrc.jsonc or `oxlint.config.{ts,mts}`: `sync` adds no second config next to it. Running `sync` again with nothing changed touches nothing (idempotent).
Anything held by an exception (see [Exceptions](#exceptions)) is left as it is: `sync` prints it
as `allowed (<reason>): …` and moves on, and `check` reports the same item as allowed — `sync`
never turns a held item into a stale exception. (Among `check`'s report-only rules — `engines.node`,
a Renovate config without the canon preset (`sync` only replaces the former addresses of a moved preset
there), a leftover Dependabot config, inline versions, a seed that no longer
extends the canon, a needed entry of a catalog that is a YAML alias — none is something `sync` fixes. A package of the
canon taken from another catalog (`catalog-source`) is fixed or only reported, depending on the entry.)

An entry of the canon's catalogs is **needed** when something takes it as `catalog:<catalog>`: `dependencies`,
`devDependencies`, `peerDependencies` or `optionalDependencies` of a `package.json`, or a value in `overrides` of
`pnpm-workspace.yaml` or in `pnpm.overrides` of the root `package.json` (keys such as `parent>package` and
`package@version` count). References are counted as the same run leaves them, after `catalog-source` (below) has moved
those it can. `sync` writes a needed entry (`catalog-missing`, `catalog-drift`) and deletes one that
nothing takes, at any version (`catalog-unused`): the comment right above it goes with it, and so does a catalog that
is left empty. An inline version takes nothing. A `package.json` under `node_modules`, `dist`, `build` or a hidden
directory is not read, so a reference there does not count.

Left alone: entries the canon does not know; every unused entry while some `package.json` does not parse, because what
it refers to is unknown; and an unused entry that is not a one-line version, whose value is a YAML alias, or that has
an anchor on its value, on its key or on anything above it (the key or the map of its catalog or of `catalogs`).

A catalog that is itself a YAML alias (`dev: *base`, or `catalogs: *all`) is read through it, but `sync` does not write
into a map that lives elsewhere in the file: a needed entry that is missing there or has another version is reported
without a fix, and an unused one is not reported. Change the version where the map is, or hold the finding.

To take one more package of the canon, write the reference into `package.json`, for example `"zod": "catalog:libs"`
in a repo with the `libs` group (the `inline-version` finding names the catalog), run `stack sync`, which adds the
entry, then `pnpm install`.

A seed stays under one check after that: it has to keep extending the canon. `check` reports `canon-not-extended` when one of these files is present but does not pull the canon in:

| Seed                     | What it has to keep                                                                                                                                                                                                              |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the gitleaks seed        | an `[extend]` table whose `path` is the canon ruleset file next to it, and no `useDefault = true` in that table: gitleaks refuses a config that sets both                                                                        |
| `.oxlintrc.{json,jsonc}` | an `extends` entry inside `@alxwlw/oxlint-config/`, such as `./node_modules/@alxwlw/oxlint-config/node.jsonc`                                                                                                                    |
| `oxlint.config.{ts,mts}` | a static import or re-export of `@alxwlw/oxlint-config` itself (not a subpath, not `import type`), such as `import { node } from '@alxwlw/oxlint-config'`. The check sees the import, not whether the preset gets into `extends` |
| `tsconfig.options.json`  | an `extends` entry inside `@alxwlw/tsconfig/`, such as `@alxwlw/tsconfig/node.json`                                                                                                                                              |

Every one of these files that is present is read, so with both `.oxlintrc.json` and `oxlint.config.{ts,mts}` in the repo each has to keep the link. Only the file itself is read: a seed that extends a file of the repo's own, which in turn extends the canon, is reported too. So is a seed that does not parse, and a directory in its place. A missing seed is not this finding (`sync` seeds it), and a profile whose canon has no such seed is not checked. `sync` never edits a seed, so it does not fix `canon-not-extended`: restore the link by hand, or hold the file with an exception whose `file` is the finding's target (with a `reason`).

`sync` also rewrites **pin copies** — versions of node, bun, pnpm and proto repeated outside `.prototools` (and, where the
canon's settings name them, of moon, uv and the Playwright image tag, see the rule parameters below):

- in a Dockerfile (a file named Dockerfile, `Dockerfile.<suffix>` or `<name>.Dockerfile`, but not a `.dockerignore` file, anywhere in the tree outside `node_modules`, `dist`, `build` and hidden directories): the tag of a `node` or `oven/bun` image in `FROM`, and a `pnpm@<version>` literal;
- in the workflows and composite actions of the `.github` directory: the `proto-version`, `node-version` and
  `bun-version` inputs directly under a `with`.

A copy is compared at its own precision and keeps it, together with the tag suffix: with the pins `26.13.1` and
`1.4.4`, `node:26.11.1-alpine` becomes `node:26.13.1-alpine`, `node:24-slim` becomes `node:26-slim`, and
`oven/bun:1.4-alpine` is left alone. `check` reports one `toolchain-pin` finding per file, and `sync` rewrites
every copy in that file, leaving comments, quotes and line endings as they were, with two exceptions: an
unquoted two-number value that YAML would read as another number gets quotes (`'26.10'`), and the integrity hash
after a `pnpm@<version>` that changes is dropped. The copies follow the
`.prototools` the repo has after `sync`: the canon's pins, or the repo's own pins when an exception holds
`.prototools`. An exception whose `file` is the path of the Dockerfile or workflow (with a `reason`) holds its
finding, and `sync` then leaves that file alone. An exception on `.prototools` without `rule` holds the file
whatever the finding; a narrowed one holds it only with the code that fits the file's state: `file-drift` for a file the repo has and `file-missing`
for one it lacks; any other code, or the other state's code, does not hold it, and the copies keep following the
canon's pins. An exception narrowed to the drift of `.prototools` does not hold the `package-manager` finding either,
so `sync` still moves the package manager to the canon's pnpm; leave `rule` out to hold both.

Not a pin copy, and never touched: a tag without a version (`node:lts`) or built from a variable
(`node:${NODE_VERSION}`), an image pinned by digest, an image under a registry or another namespace, an image
named in `COPY --from`, a version range (`26.x`), a list of versions or an expression (`${{ … }}`),
`node-version-file` and a matrix entry. `latest` is not a copy either, unless the canon turns the `latest`
parameter on. Even then it is a copy only for a tool with a pin of the form N.N.N.

The canon can extend the rule with `toolchain-pin` parameters in its settings: `latest`, `sites` and `images`. With
`{}` only the places above are read. A `sites` entry names a tool, and that tool must be a
pin of the canon's `.prototools`; an `images` entry follows a package of a `catalogs.json` group, and that group must
hold the package. A tool without a pin or an image without a catalog entry is an error of the canon package, raised
when the canon is read, and so is a repeat inside a list: two `sites` entries for one place (the same `package`, the
same `url`, or the same `action` and `input`, whatever the `tool`) or two `images` entries for one `image`. An
`images` entry whose group is not `dev` is compared only in repositories whose `with` switches that group on.

A `sites` entry is one of three kinds, and a `tool` that names the pin the copy follows:

- `package-literal` (`package`): `<package>@<version>` in a Dockerfile, with the same borders as `pnpm@<version>`;
  `@scope/name-extra@1.0.0` and `@scope/name@1.2.3.4` are not copies.
- `action-input` (`action`, `input`): the `input` key directly under the `with` of a step whose `uses` names the
  `action` before its first `@`, by tag or by SHA with a version comment; the same input of another action is not a copy.
- `installer` (`url`): in the value of a `run` key, the version after `--` that follows the `url` on a line,
  up to the first `&&`, `||` or `;`; a longer address that starts with the `url` is another address, and a line
  that starts with `#` is not read.

A place that a built-in one already reads (`pnpm@` as a `package-literal`, `bun-version` as an `action-input`) is
corrected once. With `latest` on, `latest` in these places is a copy too. For example:

```json
{
	"toolchain-pin": {
		"sites": [
			{ "kind": "package-literal", "tool": "tool-a", "package": "@scope/cli" },
			{
				"kind": "action-input",
				"tool": "tool-b",
				"action": "owner/setup-tool",
				"input": "version"
			},
			{ "kind": "installer", "tool": "tool-a", "url": "https://example.test/install.sh" }
		]
	}
}
```

Here `tool-a` and `tool-b` are pins of the canon's `.prototools`.

An `images` entry (`image`, `tagPrefix`, `catalog`, `package`) makes the tag of an image in a Dockerfile `FROM` follow
a catalog entry instead of a pin: `<image>:<tagPrefix><version>` with an optional `-<suffix>`, where `image` matches
the whole name and `tagPrefix` (default none) is the text before the version. The version is one to three numbers,
written at the tag's own precision (`v1.65` becomes `v1.66`), and the suffix stays. A tag without the prefix, `latest`, a tag built
from a variable, an image pinned by digest (with or without a tag), an image under another registry and an image in
`COPY --from` are not copies. When an exception `{ catalog, name }` holds the entry, the repo keeps its own version and
the tag is not compared. A narrowed exception holds the entry only with the code that fits its state:
`catalog-drift` for a needed entry the repo has, `catalog-unused` for one it has and nothing takes, `catalog-missing`
for one it lacks (an entry with an empty value counts as lacking). When the workspace file does not parse, or a
`package.json` does not and no reference is found in the others, the state is unknown: every code that may still fit
holds the image tag, and `check` reports the exception itself as stale, next to the `unreadable-file` finding. The
version is the canon's, so the tag follows it in a repo that does not have the entry too. For example, with `dev`
holding `@scope/e2e` at `1.66.1`:

```json
{
	"toolchain-pin": {
		"images": [
			{
				"image": "registry.example/e2e",
				"tagPrefix": "v",
				"catalog": "dev",
				"package": "@scope/e2e"
			}
		]
	}
}
```

`FROM registry.example/e2e:v1.65.2-slim` then becomes `FROM registry.example/e2e:v1.66.1-slim`, and the finding ends
with `the tag of registry.example/e2e follows @scope/e2e of catalog dev`.

The canon of `@alxwlw/stack` turns these on: `latest` (a bare `latest` of a pinned tool counts as a version to replace), the pin of moon (`@moonrepo/cli` in a Dockerfile and the
`moonrepo.dev/install/moon.sh` installer) and of uv (the `version` input of `astral-sh/setup-uv`), the tag of the
`mcr.microsoft.com/playwright` image behind `@playwright/test` of catalog `dev`, foundry in the `version` input of
`foundry-rs/foundry-toolchain` (the number lives in the canon settings, a dependency bot moves it, so it is not written
here), a `minimumReleaseAge` of at least 1440 minutes, and `catalog-source`.

The `action-input-pin` rule keeps an input of a named action's step on a version that the canon's settings name, for
a tool that has no pin in `.prototools` (a version of such a tool moves through the settings, and a dependency bot can
move it there). Its one parameter is `pins`, a non-empty list of objects with `tool` (the name in the finding),
`action`, `input`, `prefix` (the text before the version, default none) and `version` (exactly N.N.N). The input of the
`uses` step (also one whose `uses` is a YAML alias) that names the `action` before its first `@` must equal `<prefix><version>`: with the entry below, `v1.10.0`,
`stable` and `nightly` become `v1.10.1`. `check` reports one finding per workflow or composite action file for the
values `sync` can replace, and `sync` rewrites each of them in place, leaving quotes, comments and line endings alone.
A step without the input, an input without a value (`version:`), an expression (`${{ … }}`), a block scalar and a value
or a `with` that has a YAML anchor or is taken by an alias are left to you (a plain value under an anchor is reported with its text): a separate finding of the file asks for a
hand edit, and `sync` does not touch them (an anchor on the whole step changes nothing). The rule does not read a file that the canon writes.
An exception whose `file` is the workflow holds every finding of the rule in it, and an exception narrowed to this rule
(see [Exceptions](#exceptions)) holds them without freezing the `toolchain-pin` copies of the same file.

```json
{
	"action-input-pin": {
		"pins": [
			{
				"tool": "tool-a",
				"action": "owner/setup-tool",
				"input": "version",
				"prefix": "v",
				"version": "1.10.1"
			}
		]
	}
}
```

Two entries for one `action` and `input` are an error of the canon package, and so is an entry for an input that
`toolchain-pin` already reads (a built-in input such as `bun-version`, or a `sites` entry with the same `action` and
`input`), because both rules would edit one place. A canon that does not list the rule in its settings gets none of
its findings.

The rule `release-age` requires `minimumReleaseAge` in `pnpm-workspace.yaml` to be set, and at least the number of
minutes the canon names in its parameter `minutes`:

```json
{ "release-age": { "minutes": 1440 } }
```

When the key is absent or has no value (`minimumReleaseAge:` or `~`), `sync` writes it after the last entry of the file
(an exclude list created in the same run follows it), or fills the empty value in place and keeps its comment. A value
below `minutes`, `0` included, and a value that is not a whole number of minutes (`-5`, `1440.5`, `abc`, `true`, a list)
are reported with no change: raise or fix it by hand. A quoted `'1440'`, a hexadecimal `0x5A0` and a reference to an
anchor are read as pnpm reads them. An explicit key turns the strict mode of pnpm on by default
(`minimumReleaseAgeStrict: false` overrides it): a version younger than the age that is not in
`minimumReleaseAgeExclude` is not installed. An exception
`{ "file": "pnpm-workspace.yaml", "rule": "release-age", "reason": "…" }` holds both the finding and the write; one
without `rule` holds them too, with every other finding addressed to that file; a canon that does not list the rule in
its settings gets none of its findings.

When `pnpm-workspace.yaml` sets `minimumReleaseAge` above zero, or when the rule `release-age` writes the key in
the same `sync` run (it is enabled and no exception holds its finding), `sync` also keeps
`minimumReleaseAgeExclude` covering every Own package's version, including the packages that arrive
transitively as dependencies of `@alxwlw/stack`, so a rollout on the day of publication is not
rejected by `pnpm install`. A version counts as covered by a bare name,
`@alxwlw/*`, or `<name>@<v1> || <v2>` containing it. Otherwise `sync` rewrites the package's own entry
to the versions of the package that `pnpm-lock.yaml` still holds plus the new one (`<name>@<locked> || <version>`),
or, when the package has no entry, adds such an entry (creating the list if absent). The locked version has to stay:
pnpm checks the old lock file against the age before it updates it, and refuses it when the previous release is
younger than the age. Versions that are in neither place are dropped, so the entry does not grow from release to
release. An entry that already covers the version is left as it is, whatever else it lists. Other entries,
their order and comments are left alone. A `catalog: dev` + `name` exception on the package holds this
too, for a transitive package as well. Hold the entry with that exception to keep other versions of
an Own package excluded by hand; the same exception holds the package's `dev` catalog entry, so its
version then moves by hand as well.

`sync` also keeps `package.json#packageManager` on the canon's pnpm pin whenever that field names
pnpm (a `+sha512…` suffix on the same version is fine) — otherwise pnpm switches itself to the
version in the field and the `.prototools` pin silently stops applying. An exception on
`.prototools` holds this field back too.

The rule `catalog-source` reports a canon package that the repository takes from a catalog other than the one
the canon keeps it in. It reads four places: a reference in `dependencies`, `devDependencies`, `peerDependencies` or
`optionalDependencies` of a `package.json` (`catalog:`, `catalog:default` and `catalog:<name>` all name a catalog, and
spaces around the name do not count) that points at a catalog the canon does not keep the package in; an entry for the
same package in such a catalog of `pnpm-workspace.yaml` (the `catalog` key is the catalog `default`); the `overrides`
of `pnpm-workspace.yaml`; and the `pnpm.overrides` of the root `package.json`.

`sync` moves such a package to the canon's catalog: every `package.json` reference to it from that other catalog
becomes `catalog:<the canon's catalog>`, its entry in the other catalog is deleted, and the canon's entry is written at
the canon's version, all in one run. The references and the entry move together or not at all; an entry that nothing
refers to is only deleted. The version can go down as well as up, and a range in the entry gives way to the canon's
exact version, for `peerDependencies` too. The package moves when all of this is true, and is only reported otherwise:

- the entry is a version, or a `^` or `~` range, of the canon's major (for `0.x`, of the canon's minor too). Another
  major, `^18 || ^19`, `>=5 <8`, `latest` and an `npm:` alias stay: a new major is the repository's decision;
- no `overrides` entry takes the package from that catalog, neither as `catalog:<name>` nor as `$<package>` through the
  root `package.json`: it sets the version for the whole graph;
- the other catalog has one entry for the package that `sync` can delete: a one-line version with no YAML anchor or
  alias on it or above it, as for an unused entry;
- the canon keeps the package in one catalog only, and `sync` can write there: that catalog is not a YAML alias, and no
  exception holds the canon's own entry (one without `rule`, with `catalog-drift`, or, while the entry is absent, with
  `catalog-missing`);
- every `package.json` parses.

A nested `pnpm-workspace.yaml` (a sample, a template) is not edited: `sync` rewrites the references in its
`package.json` files together with the root's, but changes catalogs in the root workspace file only. Give the nested file
its `libs` or `dev` entry by hand or from the `stack:post-sync` script of a sync PR (see
[Rollout to consumers](#rollout-to-consumers)), otherwise `pnpm install` there fails with `No catalog entry … was found`.

To move the rest by hand, point the references at the canon's catalog (those in `overrides` too), delete the old entry and run `stack sync`. To
keep a package in its own catalog, hold it with an exception (see [Exceptions](#exceptions)). An inline version is
never moved: `inline-version` only reports it.

`overrides` are only reported. An `overrides` entry keyed by the name of a canon package is not reported
when its value is `catalog:<the canon's catalog of that package>` (a reference to another canon group is reported),
the version the canon pins, `workspace:…`, or `$<same name>` while the root `package.json` takes that package in one
of those ways: like pnpm, the rule looks the name up in `optionalDependencies`, then `dependencies`, then
`devDependencies`. Anything else, such as `catalog:`, another catalog, a range, `-` or `$<other name>`, is reported.
Prefer the `catalog:` form: a literal version has to be raised by hand with every canon release that moves the
package, because `sync` does not touch `overrides`. Keys such as `parent>package` and `package@version` are not
reported. A canon that does not list the rule gets no findings from it, and nothing is moved. A catalog group that the
repository did not enable is not part of the canon, so its packages are not checked.

Wire `check` into CI to fail the build on drift instead of finding out later:

```bash
npx stack check
```

`check` never writes anything. Exit codes: `0` — nothing has drifted; `1` — it found something:
drift that `stack sync` fixes, or a report-only finding to fix by hand (the hint under the list counts
each kind; the finding codes say which is which); `2` — a usage error (no `.stack.jsonc` yet, an unknown key or a malformed exception in it, an
unknown `--profile`, an unknown group in `with` (from `.stack.jsonc` or `--with`), an unknown flag, or a flag that belongs to another command).
`stack --help` lists the commands, `stack <command> --help` describes one of them, and `stack --version`
prints the versions of the canon and the engine. Argument parsing stays strict, and
`stack init --profile <node|contracts|infra>` is the only way to create the config file. Every command accepts
`--repo <path>` to target a repo other than the current directory. `stack check --base <ref>` hands
the ref to the `diff` part of the `repo-rules` group and to the PR-commits scan of the `guardrails` group
(gitleaks over the commits from the merge-base with the ref); it has no effect without either group.

`stack sync-pr [--base <branch>] [--no-install]` is meant for the sync workflow (it commits the whole
tree and force-pushes) and does the whole consumer side of a release in one command: `stack sync`;
when the repo has a root `package.json`, a wait until every Own package (the `@alxwlw/*` entries of
the canon's `dev` catalog and the `@alxwlw/*` dependencies of `@alxwlw/stack`) is listed in the npm
registry and its tarball answers a HEAD with 200 (skipped with `--no-install`),
`proto install`, `pnpm install --no-frozen-lockfile` and `pnpm dedupe` (both skipped with
`--no-install`) and the `stack:post-sync` hook; with the `repo-rules` group — in a repo with no root `package.json` and with
`--no-install` too — it lowers the fixed entries of the repo-rules baseline; then the changed files one by one, a commit by the GitHub App's bot on
`stack/v<version>`, a force-push and a PR (or the open one, reused). After the PR it closes the open
sync-PRs of the bot for older versions on the same base, with a comment that links this version's PR, and
deletes their branches unless another open PR still uses one; when there is nothing to commit it closes them the same way, and the comment
says the canon is already on the base. The bot's git commands run
without the repository's git hooks (`core.hooksPath` points at `/dev/null`, so neither `.git/hooks` nor a hooks path set by husky or
lefthook runs); the consumer's CI on the PR checks the result. The version is the package's own;
`GH_TOKEN` and `STACK_APP_SLUG` come from the environment. Exit codes: `0` — PR opened or updated, or
nothing to commit; `1` — a step failed; `2` — a usage or configuration error.

`stack peers-baseline [--init | --allow-grow]` writes the baseline of the `peers` group (see
[Peer dependencies](#peer-dependencies)): `--init` records every current peer issue in a new file,
no flag only drops the entries the lockfile no longer has, `--allow-grow` also records new ones.
Exit codes: `0` — the file is written; `1` — `pnpm peers check` could not answer (no
`pnpm-lock.yaml`, pnpm missing or failing), or there are new entries and no `--allow-grow`; `2` — a
usage or configuration error (the `peers` group is off, the file is missing, already there with
`--init`, or does not parse — it is never overwritten then).

`stack repo-rules <arguments>` runs the repo-rules of this `@alxwlw/stack` version: everything after
`repo-rules` goes to it unchanged, so a repo does not declare `@alxwlw/repo-rules` in its manifests to
use it. The rules are the same version as `@alxwlw/stack`, even when the repo has an older copy of its
own. `repo-rules` has to be the first argument; the directory is set by its own `-C <dir>`, and the
`--repo` flag of stack does not apply to it. Examples: `stack repo-rules baseline --init`,
`stack repo-rules baseline --allow-grow`. Exit codes are those of repo-rules: `0`, `1`, `2`.

## Profiles and groups

`profile` (required, set once by `init`) picks which canon files apply at all. `with` is a list of
opt-in groups layered on top — extra files, one more catalog to take packages from, or an extra check of `stack check`
(`peers`, `repo-rules`), that not every repo on a profile needs.

| Profile     | For                                                                                                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node`      | A TypeScript/Node service or library — the full canon: oxlint, oxfmt, tsconfig, moon tasks, Renovate (see [Dependency updates](#dependency-updates)).                                                                                                                           |
| `contracts` | A Hardhat/Solidity repo with a TypeScript test/deploy layer — same JS/TS canon as `node`.                                                                                                                                                                                       |
| `infra`     | A repo with no pnpm workspace/TS toolchain — canon reduces to what's stack-agnostic (editorconfig, gitleaks, yamllint, markdownlint, `.prototools`, one moon task, its own `stack-check` workflow, Renovate). Catalog checks are skipped when there's no `pnpm-workspace.yaml`. |

| Group                | Adds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Profiles                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `libs`               | Catalog pins for common application libraries (a NestJS/Prisma/React-ish stack) and shared web packages (Vite, viem, Testing Library, …), written when the repo refers to them. A package enters a catalog of the canon when at least four consumers declare it, forks not counted; entries added earlier that fall below that stay                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | any                          |
| `moon-tasks`         | Syncs `.moon/tasks/{typescript,oxlint,oxfmt,bun-test}.yml` **verbatim** — Bun-run `typecheck` (`tsc --noEmit`), `lint`, `format`, `test` — for `node`/`contracts`; the task files hash the lockfile, `.prototools` and the package manifests, and `lint` also the oxlint config, root and per-project, under any of its names; seeds `stack.yml` (repo-owned) for every profile, the only file `infra` gets. `typecheck` is `--noEmit` and does not build project `references` (refs/nest presets) — override it with `tsc --build`, calling the compiler in the same form as the canon, `"$MOON_WORKSPACE_ROOT/node_modules/typescript/bin/tsc"` — not moon's workspace-root token, or its hash is its own in every checkout; override a task's args in a project's moon config file with `mergeArgs: 'replace'`; skip the group if you hand-roll moon tasks | `node`, `contracts`, `infra` |
| `knip`               | Syncs `knip.base.json` **verbatim** — the canon's base for unused-code detection; build your own knip config on top of it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `node`                       |
| `depcruise`          | Syncs the base dependency-cruiser config **verbatim** — import/architecture boundary rules; your own dependency-cruiser config pulls them in with `extends`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `node`, `contracts`          |
| `deploy`             | Syncs `scripts/ci/deploy-env.sh` **verbatim** — moves an environment to a commit: re-points its floating image tags, then pushes the `env/<name>` branch (see [Environment branch](#environment-branch))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `node`                       |
| `healthcheck`        | Syncs `scripts/healthcheck.mjs` **verbatim** — the container healthcheck that succeeds while the readiness key of a service is in Redis (see [Readiness key](#readiness-key)); the repository installs `ioredis` itself                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `node`                       |
| `renovate-post-sync` | Syncs `.github/workflows/renovate-post-sync.yml` **verbatim** — runs the repo's `stack:post-sync` script on Renovate branches and commits what it changed (see [Post-sync on Renovate branches](#post-sync-on-renovate-branches))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `node`, `contracts`          |
| `peers`              | Adds the `pnpm peers check` gate to `stack check`, against a committed baseline (see [Peer dependencies](#peer-dependencies)); needs `pnpm-lock.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `node`, `contracts`          |
| `repo-rules`         | Adds the rules of `@alxwlw/repo-rules` to `stack check`, at the version the engine depends on and against the repo's own repo-rules baseline (see [Repo rules](#repo-rules)); needs a git repository                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | any                          |
| `guardrails`         | Adds actionlint, shellcheck, gitleaks, hadolint, markdownlint-cli2 and yamllint to `stack check`, over the files git tracks; the versions are the pins in the repo's `.prototools` (four tools), the `@alxwlw/stack-engine` dependency (markdownlint-cli2) and a constant in the engine (yamllint, run through the pinned uv); gitleaks also scans the commits of a pull request, and the group requires `timeout-minutes`, `permissions` and `concurrency` in every workflow file (see [Guardrails](#guardrails)); needs a git repository                                                                                                                                                                                                                                                                                                                    | any                          |
| `renovate`           | Deprecated, does nothing: Renovate is the canon's dependency bot for every profile. Still accepted so older `.stack.jsonc` files parse                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —                            |

A group whose files do not apply to the profile is accepted and adds nothing.

```bash
npx stack init --profile node --with libs --with moon-tasks
```

The `stack.yml` seed defines one `stack-check` task that every moon project inherits. It runs from the
workspace root, where `.stack.jsonc` lives: `pnpm exec stack check`, or `bunx @alxwlw/stack check` on `infra`
(no `package.json` there). `moon run <project>:stack-check` checks the repo once; `moon run :stack-check`
repeats the same check for every project.

## Dependency updates

Renovate is the canon's only dependency bot; Dependabot is no longer seeded. `stack sync` brings two
files:

- `.github/workflows/renovate.yml` (canon, overwritten) runs Renovate every day at 06:00 UTC and on
  demand (`workflow_dispatch`, with a `debug` log level when a run needs explaining). It calls the
  reusable `alxwlw/stack/.github/workflows/renovate.yml@v1` under a GitHub App (`RENOVATE_APP_ID`, `RENOVATE_APP_PRIVATE_KEY`;
  Repository: Checks, Commit statuses, Contents, Issues, Pull requests, Workflows read and write; Administration,
  Metadata read; Organization: Members read). There is no PAT fallback since 1.19.0: without the App secrets the run fails. A fine-grained PAT has no Checks permission, so auto-merge never worked under one, and a PAT in Actions secrets is the owner's account in every workflow that can read them. The reusable workflow still declares the unused `token` secret, so a caller from an older canon that still passes a PAT through it stays valid until its sync-PR. The workflow sets `RENOVATE_IGNORE_PR_AUTHOR` and `RENOVATE_GIT_IGNORED_AUTHORS` (Renovate's default commit author), so PRs opened under the old PAT stay managed and their branches don't read as edited by someone else.
- `renovate.json5` (seeded once, yours to edit) extends `config:recommended`, the canon preset
  `github>alxwlw/stack//renovate/canon.json5#v1` and the automerge preset
  `github>alxwlw/stack//renovate/automerge.json5#v1` (see Automerge below). It isn't seeded when the repo already has a
  Renovate config under any name Renovate looks for (`renovate.json`, `.github/renovate.json5`, …).

The preset turns Renovate off for everything `stack sync` moves: `@alxwlw/*` packages and
`alxwlw/stack/...` workflow/action refs, the canon's catalogs (`dev`, and `libs` for repos with that
group), `packageManager`, `engines`, the `.prototools` pins and their copies: the `node` and `oven/bun` images
of Dockerfiles and the `node-version`, `bun-version` and `proto-version` inputs of workflow steps. It also switches off
the tag of the `mcr.microsoft.com/playwright` image (it follows `@playwright/test` of catalog `dev`) and the `version`
input of `astral-sh/setup-uv` and `foundry-rs/foundry-toolchain`; the actions themselves stay with Renovate. Without it the bot and the rollout would fight: Renovate bumps a pin, the next `stack sync` reverts it. The preset
is read from the floating `v1` tag, so a release updates it everywhere without a PR: the update arrives once the
release moves the `v1` tag, and until then `#v1` and `@v1` still point at the previous release.

Vulnerabilities come from osv.dev (`osvVulnerabilityAlerts`), so the App needs no Dependabot alerts permission. The
option is experimental, and compared with Dependabot alerts the repository loses advisories for GitHub Actions (osv.dev
has no ecosystem for them). What the preset switches off stays off for vulnerability fixes too: those versions move
with a canon release.

One rule is not a switch-off: npm versions younger than a day are not proposed (`minimumReleaseAge: '1 day'`), except
vulnerability fixes, which skip the wait. In a repo that sets `minimumReleaseAge` itself pnpm still refuses a fixed
version that is too fresh: the PR shows a lock file error until the version is old enough or is added to
`minimumReleaseAgeExclude` in `pnpm-workspace.yaml` by hand (since version 45 Renovate does not add it by default).
Where `pnpm-workspace.yaml` sets `minimumReleaseAge` itself (strict mode), pnpm refuses a fresher version, so a
Renovate PR for it would leave the lock file stale and fail its checks; elsewhere pnpm 12's built-in 1-day
default is non-strict and falls back to an older version. The automerge preset, which comes later in `extends`,
raises the age to 3 days for the updates it merges. The preset also turns off Renovate's `renovate/stability-days`
commit status (`statusCheckNames`): a PAT without the Commit statuses permission got a 403 on it and the run failed (kept
for the App runs too).

The preset is wider than `sync`: Renovate stops moving some places that `sync` does not rewrite either, so nobody
moves them and they are changed by hand. They are:

- an image of `node`, `oven/bun` or `mcr.microsoft.com/playwright` pinned by digest, with a tag built from an `ARG`, named
  in `COPY --from`, or (Playwright) with a tag that has no `v` prefix;
- an image in a file `sync` does not read: a Dockerfile in a hidden directory such as `.devcontainer`, in `dist` or
  `build`, or a `Containerfile`;
- the `node-version`, `bun-version` and `proto-version` inputs, and the `version` input of `astral-sh/setup-uv` and
  `foundry-rs/foundry-toolchain`, in an action file outside the `.github` directory;
- every image and version input the preset switches off, and the foundry version, in a file held back by an
  exception.

An image under a registry or another namespace is not a pin copy and stays with Renovate, and so do the actions
themselves. A `pnpm@<version>` literal, `@moonrepo/cli@<version>` in a `RUN` line and the `moonrepo.dev/install/moon.sh`
installer are not something Renovate reads at all.

`stack check` fails when the Renovate config (the first one found, in Renovate's own lookup order)
doesn't extend the preset with exactly the `#v1` tag — no tag or `#main` would pull an unreleased
canon — and when `.github/dependabot.yml` (or `.yaml`) exists. Neither can be held back by an exception.
A canon that has moved its presets lists the former addresses in `rules.renovate-preset.moved` of its settings: `check`
reports the ones still written in the Renovate config, and `sync` replaces them in place, keeping the comments, layout and
quotes of the file. An address written with escapes, or with another tag, is not recognized. When the canon writes the
Renovate config whole (no `create-if-absent`), `sync` rewrites the file from the canon, and there is no finding about a
former address.

`stack check` also reports a `version` set in moon's toolchain config (in the `.moon` directory) for any tool the canon pins (`node: { version: … }`),
even when it equals the `.prototools` pin: `.prototools` owns the version, so leave it unset (`node: {}`). `stack sync` does
not fix it; an exception whose `file` is the path before the colon in the finding's target (with a `reason`) holds it.

`stack check` also reports that toolchain config when it still sits under its moon 1 file name (singular
`toolchain`, extension yml, in the `.moon` directory) as `moon-v1-toolchain`: moon 2 reads only the plural name, so
nothing in the file applies — not its pins either. `stack sync` does not delete it: move the settings moon 2 still
needs to the config it reads, under their moon 2 keys (moon's 2.0 migration guide lists the renames), and delete
the file. An exception whose `file` is the finding's target (with a `reason`) holds it.

`stack check` also fails when moon's YAML workspace config (a workspace file with the extension yml or yaml in the `.moon` directory; the
first one found is the config) has no `vcs.defaultBranch`, or an empty one. Other formats moon accepts (json, jsonc, toml, pkl,
hcl) are not checked. Without the setting moon takes `master` as the base: a PR check passes because moon gets the base from the
PR event, and then CI on the push to `main` dies with `fatal: ambiguous argument 'master'`. `stack sync` writes `main` — the
branch the canon's `stack` workflow runs on — when the value is missing, empty or not a string, and leaves any other non-empty
string alone. It never creates the file: the list of projects is the repo's own. A `vcs` that is not a map is only reported.
An exception whose `file` is the path of the config found (with a `reason`) holds it.

Upgrading an existing consumer: on the first `stack/v<version>` PR after the move to Renovate, `check` goes red
on `renovate-preset` if the repo already has its own Renovate config without the preset (add
`github>alxwlw/stack//renovate/canon.json5#v1` to its `extends`), and on `dependabot-config` if
`.github/dependabot.yml` (or `.yaml`) exists (move its rules into the Renovate config and delete the file).
The seeded `renovate.json5` is never overwritten, so a repo that already has it gets the automerge preset only
when you add `github>alxwlw/stack//renovate/automerge.json5#v1` to its `extends` by hand; the daily schedule
arrives with the canon workflow.

Upgrading to the release that checks pin copies: the first `stack/v<version>` PR rewrites the Dockerfiles and
workflows whose copies lag behind `.prototools`. The rewrite can change a major inside an image (node, or the
pnpm it installs), and the tag of a freshly pinned version may not be in the image registry yet. CI that does not
build the image on a pull request shows neither, so build the image from the PR branch before merging it — or
hold the file back with an exception (`{ "file": "<path>", "reason": "…" }`) added in that same PR.
The lockfile diff of that PR can also carry packages the canon does not touch: `pnpm dedupe` collapses whatever
was already duplicated on the base branch.
The same release reports a moon toolchain config left under its moon 1 file name (`moon-v1-toolchain`): `sync`
does not fix it, so delete the file in that PR, or hold it with an exception.

Upgrading to the release that turns the version rules on: the first `stack/v<version>` PR rewrites by itself a missing
`minimumReleaseAge` (written as 1440), the moon, uv and bun pin copies, the Playwright image tag, the foundry
`version` input and a bare `latest` of any pinned tool. `check` stays red on what only a hand can fix: a
`foundry-rs/foundry-toolchain` step without the `version` input, a `minimumReleaseAge` below 1440, and a package of
the canon taken from another catalog that `sync` does not move (`catalog-source`: another major, an `overrides` entry,
an entry with a YAML anchor). In that PR, fix the place or hold it with an exception:
`{ "file": "<path>", "rule": "<code>", "reason": "…" }`, and for a catalog entry
`{ "catalog": "<name>", "name": "<package>", "rule": "catalog-source", "reason": "…" }` (an `overrides` entry is not
held by it: fix it). An explicit `minimumReleaseAge` turns on the strict mode of pnpm: a version younger than the age
installs only when `minimumReleaseAgeExclude` lists it (an entry `name@version` or a bare `name`). `sync` writes the
entries of the canon's own packages; for a package of your own that you install on the day it is released, a bare name
saves editing the entry at every release. Build the Playwright image from the PR branch before merging, as for pin
copies.

Upgrading to the release that checks seeds: on the first `stack/v<version>` PR after it, `check` goes red on `canon-not-extended` in a repo whose gitleaks seed, `.oxlintrc.json` or `tsconfig.options.json` no longer extends the canon — typically a gitleaks config that predates the canon ruleset and still says `useDefault = true`, or a `tsconfig.options.json` that spells every option out. `sync` does not fix it. In that PR, restore the link (for gitleaks: replace `useDefault = true` with the `path` the finding names) or hold the file with an exception (`{ "file": "<path>", "reason": "…" }`). The link can also be restored before the release: it needs nothing from the new version.

Upgrading to the release that accepts `oxlint.config.{ts,mts}`: `canon-not-extended` can now come from the `jsonc` form of `.oxlintrc.{json,jsonc}` and from `oxlint.config.{ts,mts}` as well, which `check` did not read before. `sync` also stops seeding `.oxlintrc.json` next to one of them; a `.oxlintrc.json` seeded earlier stays where it is and is still checked. When you write `oxlint.config.{ts,mts}`, delete the seeded `.oxlintrc.json`: oxlint refuses both in one directory. An exception on `.oxlintrc.json` in such a repo then turns into `stale-exception`, so remove it in the same change. For the presets and layers such a file imports, see [Rule layers](./packages/oxlint-config/README.md#rule-layers).

Upgrading to the release that adds the `guardrails` group: the first `stack/v<version>` PR adds the hadolint pin and
its plugin to `.prototools` and to the moon proto plugins directory, changes the lockfile (markdownlint-cli2 joins
the dependencies of `@alxwlw/stack`) and rewrites the three canon workflow files (`permissions` and
`concurrency`). Without the group `check` reports nothing new. Before adding `"with": ["guardrails"]`, run the
tools by hand (the commands of [Guardrails](#guardrails)), fix what they report or hold it with the means of the
tool itself, and add the keys of [Workflow hygiene](#workflow-hygiene) to your own workflow files. None of the
findings can be held by an exception.

### Automerge

An optional second preset lets Renovate merge the safe updates itself. Add it after the canon preset:

```json5
extends: [
  'config:recommended',
  'github>alxwlw/stack//renovate/canon.json5#v1',
  'github>alxwlw/stack//renovate/automerge.json5#v1',
],
```

What merges: `patch` updates of any dependency, `minor` updates of `devDependencies` and of GitHub Actions and
reusable workflows (only when the current version is 1 or later; not the `with` inputs, container images or
runners), and lock file maintenance where the repo enables it. What does not: `major` updates, `minor` updates of
runtime dependencies, and any `0.x` version, where a minor may break.

Renovate merges the pull request itself (not GitHub auto-merge) on its next run, and only when every check of the
branch is green; a branch without checks is not merged. It needs the GitHub App above; its bot, not the token owner, opens the PRs. A group merges whole or not at all: every update in it must
qualify (Renovate source, group generation: `upgrades.every((upgrade) => upgrade.automerge)`). Schedule, groups and `ignorePaths` stay with the repo.

Updates wait 3 days after the release before they merge, a guard against freshly published compromised versions
(`internalChecksFilter: 'strict'` keeps the wait even if a repo loosens that filter). Lock file maintenance has no such
wait: Renovate leaves its age to the package manager, so newer transitive versions are held only by the package manager's
own release age. A release with no timestamp (images on ghcr.io or quay.io, some private registries) has no wait and is
not held back. Renovate reads each branch's check runs before it merges, which is why it runs only under the GitHub App
above (a fine-grained PAT has no Checks permission). The branch is rebased only on a conflict,
not each time the base moves: otherwise Renovate rebases it on every run and a busy `main` outruns the merge (Renovate
source, branch reuse: `determineRebaseWhenValue`). It merges at most two PRs per run in a repo: after a merge it restarts
the repo job once (Renovate source, repository run: "Restarting repository job after automerge result").

A pull request that fixes a vulnerability does not wait the 3 days, and a patch fix merges by itself on the next run once
its checks are green. The reason is in Renovate's source: the vulnerability rule forces the `minimumReleaseAge: null` of
`vulnerabilityAlerts` over every other rule, and that default sets no `automerge`.

### Night window

An optional third preset, `github>alxwlw/stack//renovate/night.json5#v1`, sets `schedule: ['before 7am']` in
`Europe/Warsaw` and `updateNotScheduled: false`: Renovate creates and rebases branches only at night, so the CI wave of
its PRs lands on idle runners. A branch that gets a conflict during the day waits for the night; the checkbox in its PR
rebases it on the next run.
Add it after the automerge preset. A repo's own `schedule` replaces it whole. Vulnerability PRs ignore any schedule
(Renovate's design), and automerge still happens on runs outside the window.

The window needs a run inside it. In some accounts GitHub starts the canon's 06:00 UTC cron 9–13 hours late
(measured 2026-11-30), so a repo there needs its own night dispatch: a host timer running
`gh workflow run renovate.yml` at 02:00 UTC, for example. Without a run inside the window the preset stops regular
updates.

### Post-sync on Renovate branches

A repository with generated files that follow a version (a copy of a catalog, a lock file of a sample, a rendered
template) has its `stack:post-sync` script run by the sync PR (see [Rollout to consumers](#rollout-to-consumers)).
Renovate bumps versions too and runs no such step, so its branch goes to CI with those files stale. The group
`renovate-post-sync` closes that:

```jsonc
// .stack.jsonc
{ "profile": "node", "with": ["renovate-post-sync"] }
```

`stack sync` then writes `.github/workflows/renovate-post-sync.yml`; a file of your own at that path is
overwritten. The workflow runs on every push to a `renovate/**` branch and calls the reusable
`alxwlw/stack/.github/workflows/renovate-post-sync.yml@v1`. It needs the `stack:post-sync` script in the root
`package.json` and the GitHub App that [Renovate runs under](#dependency-updates) (`RENOVATE_APP_ID`,
`RENOVATE_APP_PRIVATE_KEY`; Repository: Contents read and write).

GitHub takes the workflow from the commit of the push, so a Renovate branch opened before the file reached the base
branch gets no run until Renovate rebases it.

It has two jobs, so that the branch's own code never runs next to a token that can write:

- `compute`, on the `RUNNER_LABEL` runner, checks the branch out without keeping credentials, installs with
  `pnpm install --frozen-lockfile` (the setup action), runs `pnpm run stack:post-sync` and hands the changes over as
  a patch. It has no App secrets; it has the registry read token when you set one.
- `push` runs no code of the branch. It applies the patch, refuses one that touches `.github/`, commits it as
  `chore(deps): stack:post-sync` and pushes with a token of the App for this repository only, so that CI runs on the
  commit. The push goes only onto the commit the hook ran on. The job always runs on a GitHub-hosted runner, not on
  `RUNNER_LABEL`: the write token never appears on a persistent runner where the branch's code has just run. So each
  change the hook makes costs a short job of GitHub-hosted minutes.

The split protects the token, not the content: whatever runs during the install or the hook, a new version of a
dependency included, decides what the patch holds outside `.github/`, and it lands in a branch that
[automerge](#automerge) may merge.

The commit is authored as `Renovate <renovate@whitesourcesoftware.com>`, the address the canon's `renovate.yml`
lists in `RENOVATE_GIT_IGNORED_AUTHORS`, so Renovate keeps treating the branch as its own.

What the script has to be ready for:

- it runs again on every later push to the branch, so a second run over its own result must change nothing;
- it may commit its changes itself, with a git name and email of its own (the runner has none): they reach the
  branch too, folded into the one commit;
- `VERSION` is not set on Renovate branches (the sync PR sets it);
- ignored files are not sent; every other change in the working tree is, so whatever the install leaves there
  unignored goes into the commit too.

| What you see                                                                                       | What is left                       | What to do                                                                                                                                              |
| -------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compute` fails: the group is on and there is no `stack:post-sync` script                          | the branch is unchanged            | add the script on the base branch, or remove the group and delete the workflow file (`sync` leaves it in place); then rebase the open Renovate branches |
| `compute` fails in the setup step: `pnpm install --frozen-lockfile` refuses the lock file          | the branch is unchanged            | get the lock file of the branch right: rebase it from the Renovate PR, or push the fix yourself (Renovate then treats the branch as edited by you)      |
| `compute` fails there because a version is younger than `minimumReleaseAge`                        | the branch is unchanged            | the lock file is right: re-run later, or list the version in `minimumReleaseAgeExclude`                                                                 |
| `compute` fails in the hook                                                                        | the branch is unchanged            | fix the script on the base branch and rebase the Renovate branch                                                                                        |
| `compute` is `cancelled`: a newer push to the branch                                               | nothing of this run is sent        | nothing: the newer push started its own run                                                                                                             |
| `compute` is `cancelled`: "exceeded the maximum execution time" (`timeout-minutes`, 30)            | the branch is unchanged            | make the script faster or fix it on the base branch and rebase the Renovate branch; after a one-off delay re-run the job                                |
| `push` fails: the patch touches `.github/`                                                         | the branch is unchanged, all of it | make the script leave `.github/` alone, or make that change by hand                                                                                     |
| `push` fails: no `app-id` or `app-private-key`                                                     | the branch is unchanged            | set the two secrets and re-run the failed job within a day (the patch is kept one day), later re-run all jobs                                           |
| `push` fails at the App token step                                                                 | the branch is unchanged            | install the App on the repository with Contents read and write, check the two secrets                                                                   |
| `push` fails: the branch is no longer at the commit, or the server refused the push                | the hook's commit is not pushed    | branch moved: the newer push has its own run, unless it starts none (a push with `GITHUB_TOKEN`); branch deleted: nothing; refused: the reason is above |
| any other failure                                                                                  | the hook's commit is not pushed    | the reason is in the log of the failed step                                                                                                             |
| both jobs are `skipped`                                                                            | nothing to do                      | the head commit is the workflow's own `chore(deps): stack:post-sync`                                                                                    |
| no run at all on a Renovate branch: it was opened before the workflow file reached the base branch | the branch is as Renovate made it  | tick the rebase box in its pull request or in the Dependency Dashboard; with [automerge](#automerge), Renovate rebases by itself only on a conflict     |

A `compute` run that changes nothing is green, and `push` is then skipped.

## Exceptions

A drifted or missing canon **file**, a missing or too small `minimumReleaseAge`, a gitleaks, oxlint or tsconfig seed that no longer extends the canon, a catalog entry that's missing, off-version or unused, a canon package taken from another catalog, a Dockerfile or workflow
whose pin copies differ from `.prototools`, or a workflow whose action input differs from the canon's settings, can be held back by an exception in `.stack.jsonc` — an exception addresses one file or one catalog entry (several
exceptions may name the same address, for instance narrowed to different rules), `reason` required on both shapes. A held item is suppressed in `check` and left untouched by `sync`:

```jsonc
{
	"exceptions": [
		{ "file": ".oxlintrc.json", "reason": "not yet migrated off a repo-local override" },
		{
			"catalog": "libs",
			"name": "react",
			"reason": "migrating off React 18, tracked in acme/app#123",
		},
	],
}
```

A `catalog`+`name` exception also covers that package declared with an inline version instead of
`catalog:` in any `package.json`: a package held back from the canon is declared directly, and one
reason covers both symptoms of the same decision. It also keeps an entry that nothing refers to: the
`catalog-unused` finding is held, and `sync` does not delete the entry.

An exception for the rule `catalog-source` names the other catalog (`"default"` stands for `catalog:`, the
`catalog` key and `catalogs.default`): it holds every reference to the package from that catalog and the package's
entry in it, but neither the entry the canon keeps nor an `overrides` entry, which changes the version for the whole
graph. `sync` then leaves the references and the entry where they are and does not add the canon's entry for them.
Without `rule`, a `catalog`+`name` exception also holds the `inline-version` finding of that package:

```jsonc
{
	"exceptions": [
		{
			"catalog": "legacy",
			"name": "react",
			"rule": "catalog-source",
			"reason": "this repository still builds against the old line",
		},
	],
}
```

A finding of an `overrides` entry is addressed by its file, so only an exception with `"file":
"pnpm-workspace.yaml"` or `"file": "package.json"` holds it, and it holds the findings of every `overrides` entry in
that file, not of one package; add `"rule": "catalog-source"` to leave the other rules of that file open.

An exception can be narrowed to one rule with the optional key `rule`: the word before the colon in a finding's line
of `check` (its code), for either form of address. Without `rule` an exception holds every finding at its address; with
it, only the findings of that code, so one workflow file can hold the finding of one rule while the other rules go on
checking and fixing it:

```jsonc
{
	"exceptions": [
		{
			"file": ".github/workflows/ci.yml",
			"rule": "action-input-pin",
			"reason": "this repository keeps its own version of the tool",
		},
	],
}
```

Only a code that an exception can hold is accepted; a typo or a code that no exception holds is a configuration error
(exit code `2`), and the message lists the accepted codes. A `rule` that cannot match the address (a catalog code on a
`file` exception) holds nothing, so the exception turns stale and `check` names the rule in that line. Two exceptions
for one file, one with `rule` and one without, both hold what they cover; the first in the list is the one shown.

Not every `check` finding is suppressible this way: a `package.json#engines.node` range that the
canon's node pin doesn't satisfy, a Renovate config whose `extends` lacks
`github>alxwlw/stack//renovate/canon.json5#v1` (or no Renovate config at all), a former preset address in that config
(`sync` replaces it), and a
`.github/dependabot.yml` (or `.yaml`) — these always block; there's no exception shape for any of them. `check` prints every exception it actually
suppressed as a warning, and fails on one that no longer suppresses anything — the canon moved on
and the exception is now stale, so it gets deleted, not carried forward silently. The findings of
the `peers` group have no exception shape either: their baseline is the record of what the repo
accepts (see [Peer dependencies](#peer-dependencies)); the same goes for the `repo-rules` group,
whose accepted places are recorded in the repo-rules baseline (see [Repo rules](#repo-rules)).

## Peer dependencies

A peer dependency that a repo does not declare itself is resolved by pnpm from whatever the
lockfile happens to hold. When a lockfile refresh moves that peer to another major, nothing says
so: `pnpm install --frozen-lockfile` stays quiet, and every version the diff shows can look fine.
`pnpm peers check` sees it. The opt-in `peers` group makes it a gate of `stack check`, measured
against a baseline of the issues the repo already has:

```bash
# .stack.jsonc: "with": ["peers"]
npx stack peers-baseline --init   # once: record what is already there
git add .stack-peers-baseline.json
```

`check` runs `pnpm peers check --lockfile-only --json` in the repo root. It reads the lockfile
alone, with no install, so `pnpm-lock.yaml` must exist. Three findings come out of it:

| Code                  | When                                                                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `peer-dependency`     | an unmet, missing or conflicting peer that the baseline does not record                                                                       |
| `stale-peer-baseline` | a baseline entry that pnpm no longer reports — drop it, or the same issue could come back unnoticed                                           |
| `peers-unavailable`   | no `pnpm-lock.yaml`, or pnpm gave no usable answer (not installed, failed, printed something other than its JSON report); never read as clean |

None of them can be held by an exception. To turn the gate off, drop `peers` from `with`.

An entry is keyed by the importer (the workspace package), the peer, the kind (`unmet`, `missing`
or `conflict`), the package that declares the peer, and, for `unmet`, the line of the version
found: the major, `0.minor` below 1.0, `0.0.patch` below 0.1, with pre-release and build tags
dropped. A patch or minor bump on either side keeps the key, so a routine lockfile refresh adds no
noise; a peer that moves to another major gets a new key and fails the check.

`stack peers-baseline` with no flag only drops fixed entries. It refuses to record new ones (exit
`1`, listing them) unless `--allow-grow` is passed, so accepting a new issue is a visible change of
the baseline in the PR diff. Sync-PRs drop fixed entries on their own: after the install,
`stack sync-pr` removes from the baseline what the new lockfile fixed and commits it with the rest
of the canon; new entries stay findings for the PR's CI.

## Repo rules

The opt-in `repo-rules` group makes `stack check` run the `check` and `diff` commands of
`@alxwlw/repo-rules` in process and turn their result into findings. The rules are those of this
`@alxwlw/stack` version, so the package does not have to be in the repo's manifests, and an older copy
of repo-rules that the repo declares itself is not used by the group. Without the group nothing
changes: repo-rules is not called.

```bash
# .stack.jsonc: "with": ["repo-rules"]
npx stack repo-rules baseline --init   # once: record what is already there
git add <the file it wrote>
```

The file it writes is the repo-rules baseline file, described in
[`packages/repo-rules/README.md`](packages/repo-rules/README.md). Without it every violation of the
current rules is a finding. Three findings come out of the group:

| Code                        | When                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `repo-rules-violation`      | a place breaks a rule and the baseline does not cover it                                                                                         |
| `stale-repo-rules-baseline` | a baseline entry is higher than reality; lower it with `stack repo-rules baseline`                                                               |
| `repo-rules-unavailable`    | a call did not run or its answer cannot be read (a baseline that does not parse, a directory outside git, no merge-base); never read as no drift |

None of them can be held by an exception. To turn the gate off, drop `repo-rules` from `with`.

The `diff` part compares the branch with a base: `--base <ref>` names it. In GitHub Actions on a
`pull_request` or `pull_request_target` the base is `origin/$GITHUB_BASE_REF`. On other events, and locally
without `--base`, the part is skipped with a note on stderr; a note never changes the exit code. The
`history` step of `check.yml` runs on `pull_request` only. A commit trailer
`Tests-Removed: <reason>` in the range accepts a removal of assertions.

The group checks the whole git repository that holds the `--repo` directory, and the paths in findings
are relative to the git root. For the rules themselves see
[`packages/repo-rules/README.md`](packages/repo-rules/README.md).

In a pull request job the reusable `check.yml` fetches the history this part needs; see
[History in pull requests](#history-in-pull-requests).

A repo that already wires repo-rules by hand keeps the same baseline file. The rules of the new version
may find more: `stack repo-rules baseline --allow-grow` records the growth, and it shows in the PR diff.

Sync-PRs lower fixed entries on their own: right before its commit, `stack sync-pr` runs
`repo-rules baseline --drop-fixed` in process, so an entry that the new rules or the rewritten canon files no
longer need leaves the baseline in the same commit. An entry that grew and a new violation are not recorded:
they stay findings for the PR's CI. The step needs neither the install nor a root `package.json`. When it
fails (a baseline file that does not parse, for one), `stack sync-pr` prints one line on stderr and goes on;
`stack check` on the PR then reports `repo-rules-unavailable`.

## Guardrails

The opt-in `guardrails` group makes `stack check` run six tools — actionlint, shellcheck, gitleaks, hadolint,
markdownlint-cli2 and yamllint — on the files git tracks, gitleaks also on the commits of a pull request, and
turn their violations into findings. It also checks the hygiene of the workflow files (see
[Workflow hygiene](#workflow-hygiene)). Without the group no tool is run, no workflow is checked and nothing
changes in the output.

```bash
# .stack.jsonc: "with": ["guardrails"]
proto install   # locally: the versions pinned in .prototools
proto trust     # locally, for any .prototools: proto ignores the pins of one it does not trust, and the proto tools are then `guardrails-unavailable` (CI trusts the config itself)
```

For the six tools the inputs are the tracked files of the working tree. Untracked files, ignored files and a worktree inside the
repository are not checked; a directory outside git is `guardrails-unavailable`. The file sets:

- actionlint: the workflow files directly under `.github/workflows`.
- shellcheck: `*.sh` and `*.bash` files, and files with no extension whose first line is a shebang for sh,
  bash, dash or ksh (also through `env`). shellcheck runs without `-x`.

- gitleaks: every tracked file of the working tree.
- hadolint: the tracked Dockerfiles in any directory, named like the Dockerfiles of the toolchain pins (the bare name, with a suffix or with a prefix).
- markdownlint-cli2: the tracked `*.md` and `*.mdx` files.
- yamllint: the tracked `*.yaml` and `*.yml` files.

gitleaks, hadolint, markdownlint-cli2 and yamllint run in a temporary copy of the tracked files, so the seeded
configs, the gitleaks `[extend]`, the ignore files and the paths in findings are the same as in the repository,
while untracked and ignored files (a local `.env`, a worktree inside the repository) are never read, and an
untracked config or ignore file has no effect. The copy is removed when the run ends.

A tool with no files is not run, and its binary, uv and the runner are not looked up. actionlint is needed only
when there are workflow files; shellcheck is needed when there are scripts or workflow files, because actionlint
runs the pinned shellcheck on the `run:` steps.

The version of a tool comes from one of three places:

- actionlint, shellcheck, gitleaks and hadolint: the pin in the repo's `.prototools`; a missing pin is
  `guardrails-unavailable`.
- markdownlint-cli2: the exact dependency of `@alxwlw/stack-engine`. It runs as a library through a runner script of
  the engine, under the same bun as `stack`, started with `--no-install` and with an empty bun config, so the `preload`
  of a repository's bun config file does not run.
- yamllint: the exact version `YAMLLINT_VERSION` in `packages/engine/src/guardrails-yamllint.ts`, with its
  dependencies pinned beside it (`PYYAML_VERSION`, `PATHSPEC_VERSION`), run through the uv of the repo's
  `.prototools` pin (`uv tool run`); the Python interpreter is not pinned. The first run downloads the package
  from PyPI; with no network and an empty cache the tool is `guardrails-unavailable`.

The binary of a proto tool, and uv, comes from the variable `ACTIONLINT_BIN`, `SHELLCHECK_BIN`, `GITLEAKS_BIN`,
`HADOLINT_BIN` or `UV_BIN` when it is set and not empty,
otherwise from `proto bin`; its version must equal the pin, so a stale variable or an untrusted
`.prototools` (proto then ignores the pins) is never read as clean. shellcheck also runs inside actionlint,
on the `run:` steps of the workflows, at the pinned version; pyflakes inside actionlint is switched off.

What the repo has to provide for the new tools:

- yamllint: a yamllint config file in the repository root, among the tracked files (`.yamllint`, also with the suffix `.yaml` or `.yml`)
  whenever there are YAML files; without one the tool is `guardrails-unavailable`, because yamllint would
  otherwise look for a config upward from the copy and in the home directory.
- markdownlint-cli2: a tracked markdownlint-cli2 config with `globs`; without them the tool is
  `guardrails-unavailable`. `stack` switches `fix` off, also when the config turns it on, so no file is
  rewritten. A rule from a package (`customRules` by a package name) is not found in the copy, because the
  runner does not install packages: the tool is `guardrails-unavailable`.
- hadolint: its config file only in the repository root, among the tracked files; the home directory and the
  XDG config directory are replaced by an empty one, so no other config is read. A config that does not parse
  is `guardrails-unavailable`, not the default config.

### Commits of a pull request

Besides the files, gitleaks scans the commits from the merge-base of `HEAD` and the base branch up to `HEAD`,
so a secret that a pull request adds and a later commit removes is still found. The base is chosen like this:

- `--base <ref>` of `stack check`, when given;
- in a `pull_request` job of GitHub Actions, `origin/<base branch>`;
- otherwise the scan is skipped, with a note: outside a pull request, and locally without `--base`, no range
  is known.

A pull request job whose clone has no history of the base (no `origin/<base branch>`, no merge-base) is
`guardrails-unavailable` with target `gitleaks commits`, never a clean result; the reusable `check.yml` fetches
that history, see [History in pull requests](#history-in-pull-requests). The finding of a commit reads
`guardrails-violation: <path>:<line> — gitleaks <rule>: <description> (commit <12 hex digits>)`.

### Secrets in the output and holding a finding

`stack` never prints the value of a secret: gitleaks runs with `--redact`, and from its report `stack` reads
only the rule, the file, the line, the description and the commit. To hold a finding use the means of gitleaks
itself: the comment `# gitleaks:allow` on the line, the fingerprint of the finding in the gitleaks ignore file
in the repository root, or an allowlist in the gitleaks config file of the repository (the one `stack sync` seeds). The variables `GITLEAKS_CONFIG` and
`GITLEAKS_CONFIG_TOML` are not passed to gitleaks, so the environment cannot replace the config of the
repository. gitleaks reads the ignore file from the root also when it scans commits, so an untracked ignore
file holds a finding of a commit locally and does not in CI. `stack` also sets the git config for the scan
(`color.ui` and `color.diff` to `never`, `format.pretty`, `log.date` and `log.abbrevCommit` to their defaults):
coloured output would hide a secret from gitleaks, and another log format would drop the commit of a finding.
Any `ERR` or `FTL` line in the stderr of gitleaks is `guardrails-unavailable` with target `gitleaks`, or
`gitleaks commits` for the scan of the commits, even with exit code 0.

The other tools are held by their own means too: hadolint by its inline directives in the Dockerfile and by the
`ignored` and `override` lists of its config file; markdownlint-cli2 by its inline comments and by its ignore
file, the one the seeded config names in `gitignore`; yamllint by its inline directives and by the ignore files
of the seeded canon (the canon file and the repo-local one the config lists in `ignore-from-file`).
`stack` removes the variables `HADOLINT_*` and `YAMLLINT_CONFIG_FILE` from the environment of the tools, as it
does `SHELLCHECK_OPTS`: the first change the levels, the ignores and the output of hadolint, the second replaces
the yamllint config, and a setting of the caller's environment would make the run differ from the run of a
neighbour. The `UV_*` variables stay: the proxy, mirror and cache settings of uv are needed in CI.

The threshold is the output of the tool, after the repo's own decisions about a single rule: `warning` and above
for all six tools. For markdownlint-cli2 a rule set to the severity `warning` is a finding too. For hadolint the
`failure-threshold` of its config has no effect, while its `override` and `ignored` lists do. For scripts, the
shellcheck config file and directives in the code apply. For workflows, only directives in the code and the
ignored paths in the actionlint config apply: actionlint runs shellcheck without reading its config file.
`error` and `warning` are findings; `info` and `style` are not, inside actionlint too. `stack` runs the tools
without the `SHELLCHECK_OPTS` variable of the caller, so it cannot move the threshold. A shellcheck config file
above the repository root, such as one in the home directory, is still read by shellcheck; it is not part of
the repository. Three findings come out of the group:

| Code                     | When                                                                                                                                                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `guardrails-violation`   | a tool reports a violation at or above the threshold; the line reads `guardrails-violation: <path>:<line> — <tool> <rule>: <message>`, without `:<line>` when the tool gives no line                |
| `guardrails-unavailable` | a tool did not run or its answer cannot be read (no pin, no binary, a binary of another version, a crash, output that does not parse, a directory outside git); never read as no drift              |
| `workflow-hygiene`       | a workflow file lacks `timeout-minutes`, `permissions` or `concurrency`, or cannot be read; the line reads `workflow-hygiene: <path> — missing <parts>` (see [Workflow hygiene](#workflow-hygiene)) |

None of them can be held by an exception. To turn the gate off, drop `guardrails` from `with`.

Inside a git repository each tool also leaves one note on stderr: `guardrails <tool> <version>: <m> file(s),
<n> finding(s)`, `guardrails <tool>: skipped (no files)` or `guardrails <tool>: unavailable`. After the six
tools comes one more note for the commits of a pull request: `guardrails gitleaks commits <range>: <n> finding(s)`,
`guardrails gitleaks commits: skipped (<reason>)`, for example `skipped (no --base outside GitHub Actions)` or
`skipped (not a pull request)`, or `guardrails gitleaks commits: unavailable`. Outside git the six tools leave no notes; the
`guardrails-unavailable` finding stands in for them. A note never changes the exit code.

To run the tools by hand at the pinned versions:

```bash
proto run shellcheck -- <files>
proto run actionlint -- -shellcheck="$(proto bin shellcheck)" -pyflakes=
proto run gitleaks -- git --redact --log-opts="$(git merge-base origin/main HEAD)..HEAD"
proto run hadolint -- -f json --no-fail -- <Dockerfiles>
uv tool run -q --from yamllint==<version> --with pyyaml==<version> --with pathspec==<version> yamllint -f parsable -c <config> .
```

For yamllint and markdownlint-cli2 use the version of the note `guardrails <tool> <version>` of the run you want
to reproduce; the README holds no version. The two `--with` versions are not in the note: take `PYYAML_VERSION`
and `PATHSPEC_VERSION` from `guardrails-yamllint.ts` at the `stack` version of that run: from `packages/engine/src/`
after the engine split, from `packages/stack/src/` up to 1.19.0.
markdownlint-cli2 is run with `npx markdownlint-cli2@<version>` in the repository, with `fix` off in its config. These
commands read the working tree, not the copy of the tracked files: untracked and ignored files are read too.

The last line scans the commits of a branch. For the files there is no equal one: `proto run gitleaks -- dir
--redact .` reads untracked and ignored files too, which the group does not. It reads the git config of the
user: with `color.ui = always` it scans no commits and prints nothing, and with another log format it drops the
commit of a finding. Run it with colour off and the default format, for example with
`GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=color.ui GIT_CONFIG_VALUE_0=never GIT_CONFIG_KEY_1=format.pretty
GIT_CONFIG_VALUE_1=medium` in front.

These commands are for a plain shell. In an AI agent environment `proto bin` prints JSON lines instead of a
path, and actionlint then runs without shellcheck and reports nothing for the `run:` steps; there,
`stack check` is the way to reproduce the exact run.

### Workflow hygiene

Every workflow file directly under `.github/workflows` (composite actions and subdirectories are not workflows)
declares three keys. `timeout-minutes` is declared in every job that runs on a runner; a job with `uses:` is a call
and is left out, because GitHub does not accept the key there. `permissions` and `concurrency` are declared at the
top level or in every job. A workflow whose only trigger is `workflow_call` needs no `concurrency`: its caller sets
the group. Only the presence of a key is checked, not its value, and a key with no value does not count.

The rule reads the workflow files on disk, tracked or not, inside git or not, so an untracked workflow is checked
locally but not in CI.

There is one finding per file, listing what is missing:

```text
workflow-hygiene: .github/workflows/ci.yml — missing timeout-minutes (test, lint); permissions (top level, or in lint); concurrency (top level, or in test, lint)
```

A file that does not parse, or whose top level is not a mapping, is one finding too: `missing` is replaced by
`cannot read: <reason>`. An exception does not hold the finding. When a key is not needed, its value is the
decision: `permissions: {}`, a timeout sized for a long job, or a `concurrency` group with
`${{ github.run_id }}` in it for a workflow that needs parallel runs.

## Deploy and readiness

### Environment branch

The `deploy` group syncs `scripts/ci/deploy-env.sh`. The contract it keeps: the branch `env/production` or
`env/staging` points at the commit that is deployed to that environment, and the floating tag of each image points
at the image of that commit. The script moves the tags first (`docker buildx imagetools create`) and pushes the
branch after that, so whatever deploys on the push (Dokploy or another listener of the branch) pulls the new image.

| Env             | Required | Value                                                                                                                 |
| --------------- | -------- | --------------------------------------------------------------------------------------------------------------------- |
| `ENVIRONMENT`   | yes      | `production` or `staging`                                                                                             |
| `SHA`           | yes      | the full 40-character commit sha                                                                                      |
| `IMAGES`        | yes      | `<repository>:<floating tag>` entries on one line, separated by spaces; a registry with a port is refused with code 2 |
| `SOURCE_TAG`    | no       | the immutable tag to promote; default `SHA`                                                                           |
| `REMOTE`        | no       | the git remote; default `origin`                                                                                      |
| `PUSH_FLAGS`    | no       | extra flags of `git push`, such as `--no-verify`                                                                      |
| `GITHUB_OUTPUT` | no       | set by GitHub Actions; the script appends `action=<value>` to the file it names                                       |

`action` says what happened:

- `deployed` — the tags were moved and the branch was created or moved forward to `SHA`;
- `already-deployed` — the branch is at `SHA` already: the tags are pointed at its image again and nothing is pushed;
- `superseded` — the branch holds a newer commit (a re-run of an older run): nothing is moved.

Exit codes: `0` — `deployed`, `already-deployed` or `superseded`; `1` — the history of the branch diverged from
`SHA`, or the remote cannot be read; `2` — bad inputs. A failed promote, fetch or push ends the run with the non-zero
code of `docker` or `git`.

The job needs the history (`fetch-depth: 0`), the permission to push the branch, a `docker` login to the registry,
and images already tagged with `SOURCE_TAG`.

Runs that deploy one environment must be serialised, one at a time (`concurrency` with the group
`deploy-<environment>` and `cancel-in-progress: false`): the script is not atomic. When a newer run finishes after an
older run has read the branch and before it moves the tags, the older run points the tags back at its own image: the
branch names the newer commit, the tags the older image.

| What you see                                                        | What is left                                                                                                 | What to do                                                                                                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `its history diverged`, exit 1, in a clone without history          | nothing moved                                                                                                | set `fetch-depth: 0` and run again; check this before you touch the branch                                                             |
| `its history diverged`, exit 1, with the full history               | nothing moved                                                                                                | move the branch by hand, on purpose: the canon ships no rollback workflow, whatever the error message says                             |
| `docker` fails on the second or a later image                       | the tags of the images before it moved; the rest and the branch did not                                      | re-run the same commit                                                                                                                 |
| `git push` is rejected                                              | every tag moved, the branch did not                                                                          | remove the cause and re-run the same commit; if a newer commit has reached the branch by then, re-run that one                         |
| race: the older run had a push to make, and it fails, push rejected | the branch names the newer commit, the tags the older image                                                  | re-run the newer commit; a re-run of the older one ends `superseded` and moves nothing                                                 |
| race: the older run was `already-deployed`, and it ends green       | the same, and nothing shows it                                                                               | re-run the newer commit                                                                                                                |
| green run, `IMAGES` with a line break or of spaces only             | the branch moved; no image after the first line was promoted, and none at all when the first line names none | put `IMAGES` on one line and re-run the same commit; a value written in the workflow itself takes a new commit, with images of its own |

`sync` does not set the executable bit, so call the script through `bash`. A whole workflow; the images tagged with
the commit are pushed before it, for example by a job that this one `needs`:

```yaml
name: deploy
on: workflow_dispatch
permissions: { contents: write, packages: write }
jobs:
  deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    concurrency: { group: deploy-staging, cancel-in-progress: false }
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: docker/login-action@v4
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - id: deploy
        run: bash scripts/ci/deploy-env.sh
        env:
          ENVIRONMENT: staging
          SHA: ${{ github.sha }}
          IMAGES: ghcr.io/acme/api:staging ghcr.io/acme/web:staging
```

A push made with `GITHUB_TOKEN` starts no Actions workflow. When a workflow or a check has to run on
`env/<environment>`, give `actions/checkout` a GitHub App installation token in its `token` input.

### Readiness key

The `healthcheck` group syncs `scripts/healthcheck.mjs`. The contract it keeps: a service is ready while the key
`sg:service:healthy:<name>` is in Redis. The service itself writes it, with the value `1` and an expiry of 15
seconds, again every 5 seconds; the canon ships no code for that side. The script only asks whether the key exists.

`<name>` is the argument of the script, and the writer and the compose file have to agree on it. It goes into the key
as it is, so it can be a compound one, such as `plugin:<plugin>:<service>`.

| Env              | Default     | Value                                              |
| ---------------- | ----------- | -------------------------------------------------- |
| `REDIS_URL`      | —           | a Redis URL, used instead when set and not empty   |
| `REDIS_HOST`     | `localhost` | the host                                           |
| `REDIS_PORT`     | `6379`      | the port                                           |
| `REDIS_USERNAME` | —           | the user                                           |
| `REDIS_PASSWORD` | —           | the password, sent only together with the username |
| `REDIS_DB`       | `0`         | the database number                                |

With `REDIS_URL` set, the other variables are ignored. The rule about the password is a rule of those variables: a
bare `REDIS_PASSWORD` would be `AUTH` as the user `default`, and where that user is disabled it fails the whole
connection. So a Redis that has only `requirepass` needs `REDIS_USERNAME=default` next to the password, or
`REDIS_URL`. A URL is passed to `ioredis` as it is, so a password in it without a username is sent as `default`.

The output never holds the address, the user or the password, because Docker keeps it in the health log of the
container. The script prints its own lines only and drops whatever `ioredis` or the runtime would write, a `DEBUG`
trace included. A check that could not ask Redis prints `healthcheck error: <reason>`. The reason is the code of the
system error (`ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT`, `ENOENT`), the first word of an error reply of Redis
(`WRONGPASS`, `NOAUTH`, `NOPERM`, `ERR`), or `connection failed` when there is neither.

When Redis refuses `SELECT`, for a database number it does not have, `ioredis` goes on with database 0. The check
prints `healthcheck warning: SELECT refused (ERR), database 0 was asked`, and the exit code is that of database 0.

Percent-encode the user and the password in `REDIS_URL`: a URL that does not parse ends with
`healthcheck error: REDIS_URL is not a valid URL`, and one that still parses may point somewhere else.

The key belongs to the name and not to the container: after a redeploy the key of the old container answers for up to
15 seconds, and replicas of one name answer for each other. So this check alone is no proof of a deploy.

`ioredis` is a dependency of your repository: the group adds none. The script is written for `ioredis` 6; with an
older one the output stays as clean, but the reason may be another code. It has to resolve from the directory of the file
in the image, that is from `node_modules` in `scripts/` or above it. The script imports nothing else of the
repository, so copying this one file is enough. With the `knip` group add `scripts/healthcheck.mjs` to `entry` of
your own knip config: otherwise `knip` reports the file and `ioredis` as unused.

`sync` does not set the executable bit, so call the script through `node` or `bun`. Paths are relative to `WORKDIR`:

```dockerfile
# Node image
COPY scripts/healthcheck.mjs scripts/
HEALTHCHECK --interval=10s --timeout=5s --retries=3 CMD ["node", "scripts/healthcheck.mjs", "api"]
```

```dockerfile
# Bun image
COPY scripts/healthcheck.mjs scripts/
HEALTHCHECK --interval=10s --timeout=5s --retries=3 CMD ["bun", "scripts/healthcheck.mjs", "api"]
```

Keep the `--timeout` (`timeout` in a compose file): the script sets no deadline on a reply, so against a Redis that
accepted the connection and stays silent it does not end by itself.

Exit codes: `0` — the key exists; `1` — it does not, or Redis could not be asked (then the reason is on stderr); `2` —
no service name.

## CI

`alxwlw/stack/.github/actions/setup@v1` installs the toolchain pinned in `.prototools` (via
`moonrepo/setup-toolchain`) and runs `pnpm install --frozen-lockfile` unless `install: false`.

The proto version comes from the `proto = "x.y.z"` line of the repository-root `.prototools`, which
`setup-toolchain` does not read by itself. Only an exact version counts (`0.65.0`, `1.0.0-rc.1`): any other
value (`0.65`, `latest`) gets a warning in the log, and the version is then picked as without the line.
Without the line `setup-toolchain` picks it: the `proto.version` of a moon toolchain config if there is one,
the latest release otherwise.

`git-identity: 'true'` is for a job that makes commits, in its tests for instance: git gets the user name
`ci`, the email `ci@example.invalid` and `main` as the default branch. The default is `'false'`.

```yaml
- uses: alxwlw/stack/.github/actions/setup@v1
  with:
    git-identity: 'true'
```

It lasts for the job. The action writes a file in the runner's temp directory, and the later steps find it
through `GIT_CONFIG_GLOBAL`, which needs git 2.32 or newer. `~/.gitconfig` is never written: on a
self-hosted runner all repositories share it. The file starts as a copy of the previous global config, taken
when the step runs and readable by its owner only; the three settings above replace the ones in it, and a
repository's own settings still override them. A relative `include.path` of the previous config does not work
in the copy.

In a later step `git config --global` writes to the job's file, and a test that writes a `.gitconfig` into its
own temporary `HOME` does not see it until it unsets `GIT_CONFIG_GLOBAL`.

Run a checkout with `submodules` before the action. After it, such a checkout writes its token to the job's file
and leaves it there. A later `git fetch` in a checkout that keeps its own credentials (the default of
`actions/checkout`) then fails with `Duplicate header: "Authorization"`.

For a private npm registry, pass its host and, optionally, the **name** of the job's env var that
holds the token. The action writes a reference (`${NODE_AUTH_TOKEN}`), never the value, to a user-level
npmrc of the job — pnpm >= 11.15 ignores env-var credentials in a committed project `.npmrc`. That file
lives in the runner's temp directory and the later steps of the job find it through `NPM_CONFIG_USERCONFIG`:
it holds the previous user-level config (`~/.npmrc`) minus the auth lines of this registry, plus this job's
line. The shared `~/.npmrc` is never written: on a self-hosted runner it outlives the job, and a line for the
same registry from another job would win, since pnpm takes the last line of a key. pnpm, npm and bun read
the job's file instead of `~/.npmrc`, so a later step that adds npm config writes it to the file that
`NPM_CONFIG_USERCONFIG` names, not to `~/.npmrc`.

```yaml
jobs:
  ci:
    runs-on: ubuntu-latest
    env:
      NODE_AUTH_TOKEN: ${{ secrets.NPM_READ_TOKEN }}
    steps:
      - uses: actions/checkout@v5
      - uses: alxwlw/stack/.github/actions/setup@v1
        with:
          registry: npm.pkg.github.com
          registry-token-var: NODE_AUTH_TOKEN
```

`registry-token-var` may be left out — with `registry` set, the action points the job's npmrc at the env
var `STACK_REGISTRY_TOKEN` (pnpm reads it), so the job only declares that variable; `registry-token-var` without
`registry` fails the step.

With `registry-scope: '@acme'` (it needs `registry`) the job's npmrc also gets
`@acme:registry=https://<registry>/`, in place of the lines of that key in the previous config. `bunx` does not
read the `.npmrc` of the repository: without this line in the job's npmrc it looks for `@acme` packages on
npm, where anyone may take the name. The wait of `sync-pr` for a version asks the registry that the job's
npmrc names, with its token.

The project `.npmrc` must still map the scope to the registry (e.g.
`@acme:registry=https://npm.pkg.github.com`) for an install on a developer's machine; the action writes only the
npmrc of the job.

The reusable workflows `check.yml`, `gates.yml`, `sync.yml`, `renovate.yml` and `renovate-post-sync.yml` pass this through: each takes an
optional `registry` input (host without scheme, default empty) and an optional `registry-token`
secret. With `registry` empty no npmrc is written. `check.yml`, `sync.yml` and `renovate-post-sync.yml` also take an
optional `registry-scope` (with `registry`), which they hand to the setup action. The canon files
synced into a consumer (all but the check workflow of the `infra` profile) wire them to the repository
variable `STACK_REGISTRY` and the secret `STACK_REGISTRY_TOKEN`, so a repo opts in by setting those two (for `acme/app`: variable
`STACK_REGISTRY=npm.pkg.github.com`, secret `STACK_REGISTRY_TOKEN`). No canon file calls `gates.yml`: your own caller passes
`registry` and `registry-token` itself. `check.yml`, `gates.yml`, `sync.yml` and `renovate-post-sync.yml` call
the action with `registry` (all but `gates.yml` with `registry-scope` too) and set
`STACK_REGISTRY_TOKEN` in the job env from the `registry-token` secret. `renovate.yml` also gives Renovate an npm host rule for that host and token.

The five canon workflow files that `stack sync` writes into a consumer (two check variants, the sync, the
renovate and, with its group, the post-sync workflow) declare `permissions: contents: read`; for the sync one that is a ceiling kept in reserve. The permissions of
a caller are the ceiling of the workflow it calls, so the reusable workflows ask for no more: `check.yml`,
`gates.yml`, `renovate.yml` and `renovate-post-sync.yml` ask for `contents: read`, `sync.yml` for nothing (its tokens are GitHub App tokens). A workflow of
your own that calls them with its own `permissions` must give at least that; otherwise GitHub does not start it
at all (`Error calling workflow …`). Each canon file also declares a `concurrency` group. The group of your own
caller must differ from the group of the job it calls, `stack-sync-<version>` in `sync.yml`,
`renovate-<repository>` in `renovate.yml` and `renovate-post-sync-<ref>` in `renovate-post-sync.yml`: the same group is a deadlock. The canon files put `github.run_id` into
the group of a workflow that queues in the called job, which keeps the two apart.

The action also exports `ACTIONLINT_BIN`, `SHELLCHECK_BIN`, `GITLEAKS_BIN` and `HADOLINT_BIN` — the real binaries
behind the proto shims, which race each other when run in parallel — only for those four tools, and only when the
repository-root `.prototools` pins them. It does not export `UV_BIN`: in CI `proto bin uv` passes the trust check.

With the `guardrails` group, `stack check` takes the binaries from these variables and compares their version with the pin.

### Another canon

`check.yml`, `sync.yml` and `renovate-post-sync.yml` serve any canon package built on the engine. These inputs
name it, and their defaults are
the values of `@alxwlw/stack`. How to create and release such a canon: [Your own canon](docs/canon-author.md).

| Input            | Workflow                                          | Default         | What it is                                                                                                                                                        |
| ---------------- | ------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package`        | `check.yml`, `sync.yml`                           | `@alxwlw/stack` | the canon package `bunx` runs: `check` in a repository without pnpm, `sync-pr` in the sync                                                                        |
| `command`        | `check.yml`, `renovate-post-sync.yml`             | `stack`         | the command of the canon: run by `pnpm exec` in a repository with a pnpm workspace (`check.yml`); names the `<command>:post-sync` hook (`renovate-post-sync.yml`) |
| `config`         | `check.yml`                                       | `.stack.jsonc`  | the config file of the canon; its groups decide whether the history is fetched                                                                                    |
| `registry-scope` | `check.yml`, `sync.yml`, `renovate-post-sync.yml` | empty           | the scope of the canon package when it lives in the private registry; needed together with `registry`                                                             |

For a canon published as `@acme/canon` with the command `acme` in GitHub Packages:

```yaml
jobs:
  check:
    uses: alxwlw/stack/.github/workflows/check.yml@v1
    with:
      package: '@acme/canon'
      command: acme
      config: .acme.jsonc
      registry: npm.pkg.github.com
      registry-scope: '@acme'
    secrets:
      registry-token: ${{ secrets.ACME_REGISTRY_TOKEN }}
```

The sync workflow of that canon, a file the rollout dispatches, is named after the command, `<command>-sync.yml`:

```yaml
on:
  workflow_dispatch:
    inputs:
      version:
        required: true
        type: string
permissions:
  contents: read
jobs:
  sync:
    uses: alxwlw/stack/.github/workflows/sync.yml@v1
    with:
      package: '@acme/canon'
      version: ${{ inputs.version }}
      registry: npm.pkg.github.com
      registry-scope: '@acme'
    secrets:
      app-id: ${{ secrets.ACME_BOT_APP_ID }}
      app-private-key: ${{ secrets.ACME_BOT_PRIVATE_KEY }}
      registry-token: ${{ secrets.ACME_REGISTRY_TOKEN }}
```

### Service containers

`alxwlw/stack/.github/actions/sidecar@v1` starts a container next to a job (Postgres, Redis, MinIO), waits until it
is ready and removes it at the end of the job, a failed or cancelled one included. A job that does not run in
`container:` reaches a `services:` container through a port published on the machine of Docker; a runner that itself
runs in a container does not see that port. The action needs the `docker` CLI and works in two set-ups: a runner in a
container, with the Docker that runs that container (its socket mounted into the runner), and a runner on the machine,
with the Docker of that machine. Any other daemon, a `dind` of any kind or a remote host, is not supported: it does not
know the runner, so the port is published where the job may not see it.

A whole job:

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - id: pg
        uses: alxwlw/stack/.github/actions/sidecar@v1
        with:
          image: postgres:18-alpine
          port: '5432'
          env: |
            POSTGRES_PASSWORD=test-only
          options: --tmpfs /var/lib/postgresql:rw,size=1g
          args: -c fsync=off
          health-cmd: pg_isready -h 127.0.0.1 -U postgres
      - run: psql "$DATABASE_URL" -c 'select 1'
        env:
          DATABASE_URL: postgres://postgres:test-only@${{ steps.pg.outputs.host }}:${{ steps.pg.outputs.port }}/postgres
```

| Input        | Default  | Meaning                                                                             |
| ------------ | -------- | ----------------------------------------------------------------------------------- |
| `image`      | required | the image of the container                                                          |
| `port`       | required | the port inside the container                                                       |
| `env`        | empty    | the variables of the container, one `NAME=value` per line                           |
| `options`    | empty    | flags of `docker run`                                                               |
| `args`       | empty    | the command of the container                                                        |
| `health-cmd` | empty    | a command run by `sh -c` inside the container; ready when it exits `0`              |
| `health-url` | empty    | a path, starting with `/`, asked with HTTP GET on `port`; ready on a `2xx` answer   |
| `timeout`    | `60`     | seconds to become ready, counted once `docker run` has returned: a pull is not part |

Pass exactly one of `health-cmd` and `health-url`. A redirect is not a `2xx` answer. `health-cmd` needs `sh` in the
image; for an image without it use `health-url`. A probe is repeated half a second after the one before
and is cut off after 5 seconds: the last probe then reads `ETIMEDOUT` (`health-cmd`) or `TimeoutError` (`health-url`),
and the cure is a shorter check, not a higher `timeout`.

`options` and `args` are split into words much as `sh` does it, with quotes and backslashes, but nothing is expanded:
`$HOME` and `*` stay as they are written, and `#` starts no comment, so a commented line in `options` reaches `docker`
as words. A value in `env` is taken verbatim, quotes, `=` and `$` included; only the
indentation of a line, empty lines and a carriage return at its end are dropped. `--name`, `--network` (`--net`) and
`--rm` in `options` are refused: the action sets the name and the network itself, and with `--rm` the log of a
container that stopped on its own would be gone before the action printed it.

In these two set-ups the outputs depend on where the runner runs:

| The runner runs                                                      | `host`                                            | `port`                                 |
| -------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------- |
| in a container that this Docker runs, on a network of its own        | the name of the sidecar, which joins that network | the `port` input                       |
| on the machine of this Docker, or in its container on `host` network | `127.0.0.1`: the port is published there only     | the port that Docker picked for `port` |

The steps of the job reach the sidecar at `host` and `port`. Another sidecar reaches it there only when the runner is
in a container on a network of its own: on the machine, `127.0.0.1` inside a container is that container itself.

For Postgres, keep `-h 127.0.0.1` in `pg_isready`: the image first starts a temporary server that listens on the
Unix socket only, to run its initialisation, and a probe without `-h` reports ready while that server is up. The
`tmpfs` path in the example is that of Postgres 18; for an older version mount `/var/lib/postgresql/data`.

Do not pass a production secret in `env`. The value is in the process list of the runner while `docker run`
runs and in `docker inspect` of the container afterwards, so everyone with access to that Docker can read it. The log
of a container that failed to start and the output of the last probe are printed into the log of the step. The runner
itself also prints every input under `with:`, `env` included, into that log, and masks only registered secrets.

| What you see                                                                                                     | What is left                                                                                 | What to do                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `the container stopped before it was ready, exit code <N>`                                                       | nothing: the container and its anonymous volumes are removed                                 | read the log of the container above the error                                                                                                                                                |
| `the container is not ready after <N> s; last probe: …`                                                          | nothing                                                                                      | read the last probe (exit code and output, HTTP status or error code) and the log; fix the check or raise `timeout`; with `health-url`, `ECONNREFUSED` also comes from an unsupported daemon |
| `the runner is on the bridge network, where container names do not resolve: …`                                   | nothing was started                                                                          | give the container of the runner a network of its own (`docker network create`)                                                                                                              |
| `docker run failed with code <N>`                                                                                | nothing; a `No such container` line in place of the log is expected when docker created none | read what docker printed above: a failed pull and an unknown flag in `options` end with `125`                                                                                                |
| the same with code `1`, and a warning that the container is `not removed`                                        | nothing, when docker could not be reached at all                                             | check the Docker socket of the runner and the address its CLI uses                                                                                                                           |
| `docker did not answer: <code>` (no answer in 30 seconds)                                                        | nothing was started                                                                          | check the Docker daemon and that address                                                                                                                                                     |
| `there is no docker on the runner`                                                                               | nothing was started                                                                          | install the CLI in the image of the runner, or of the `container:` of a job that runs in one                                                                                                 |
| a warning `container <name> not removed: …` in the `Post` step; the job is not turned red by it                  | the container                                                                                | remove the cause, then `docker rm --force --volumes <name>`                                                                                                                                  |
| a green sidecar step with `health-cmd`, then the next step finds the connection refused, reset or closed at once | the container, until `Post` removes it at the end of the job                                 | check in turn: `pg_isready` has `-h 127.0.0.1`; `port` is the one the service listens on, which `health-cmd` does not check; the daemon is a supported one                                   |
| the job was cancelled while the container was starting, and `Post` says `has not shown up`                       | `Post` looks for it for 10 seconds; a container that docker creates later stays              | `docker rm --force --volumes <name>`, the name is in the log of `Post`                                                                                                                       |
| the runner was killed outright, so `Post` never ran                                                              | the container, still running                                                                 | `docker ps --all --filter label=stack.sidecar=<repository>/<run id>/<job id>`, then `docker rm --force --volumes <name>`                                                                     |

The label `stack.sidecar=<repository>/<run id>/<job id>` is the same for every leg of a matrix. Without a value the
filter also lists the containers of the jobs that are still running on this Docker.

### Gates

One reusable workflow, `alxwlw/stack/.github/workflows/gates.yml@v1`, runs the `lint`, `format`, `typecheck` and
`test` tasks of a repository through moon. The task names are the contract. Call it from a workflow of your own,
for example `.github/workflows/gates.yml` in a repository that has no `format` task:

```yaml
name: gates
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
jobs:
  gates:
    uses: alxwlw/stack/.github/workflows/gates.yml@v1
    with:
      absent: format
```

A draft pull request is not checked, so `ready_for_review` has to be in `types`: without it, a pull request that
leaves draft gets no run.

| Input             | Default | Meaning                                                                                                         |
| ----------------- | ------- | --------------------------------------------------------------------------------------------------------------- |
| `absent`          | empty   | the tasks of the four that the repository does not run in CI, separated by spaces or new lines                  |
| `elsewhere`       | empty   | the tasks that exist but run in another job of the caller, separated the same way                               |
| `install`         | `true`  | run `pnpm install --frozen-lockfile`; `false` for a repository without a root `package.json`                    |
| `concurrency`     | `1`     | how many tasks moon runs at once, a whole number from 1                                                         |
| `timeout-minutes` | `30`    | the time limit of the job                                                                                       |
| `registry`        | empty   | the host of a private npm registry without the scheme; pass the secret `registry-token` with it (see [CI](#ci)) |

The repository needs `moon` and `bun` pinned in `.prototools` (and `pnpm` with its lockfile unless
`install: false`), and a moon workspace configured in `.moon/`. Keep `concurrency` at 1 unless you know that your runner can take
more: on a self-hosted runner, proto gets in its own way when tasks run in parallel.

The job is red when a task that neither `absent` nor `elsewhere` names would not run:

- no project has it. A task with `command: noop` and no `script` or `deps` counts as no task;
- it has `runInCI: false` or `skip` in every project, so CI never runs it. It counts as absent;
- it has `internal: true` in every project, which hides it from the command line. It counts as absent too;
- its `options.os` leaves out the system of the runner in every project. It counts as absent too.

A stale input is red as well: `absent` with a task that CI would run, `elsewhere` with a task that no project
has, an unknown name, or one name in both inputs. So is a run that has nothing left to do. The check asks for one
project with the task, so it does not catch a single project that lost its `test`.

After the run the workflow reads the report of moon. The job is red when moon skipped one of `lint`, `format`,
`typecheck` or `test` in every project that was to run it (`checks`). A skipped dependency is not
reported, so a task made of `deps` only stays green when moon skipped all of them. A failure that `allowFailure`
forgives is red for any task that ran, dependencies included; `expectFailure` is allowed. The report is read from
`.moon/cache`, so the `.config/moon` layout is not supported: the run is red.

The checkout has one commit. Moon therefore runs the tasks in all projects, not only in the affected ones. A test
that reads the git history does not get it here.

Nor does the workflow set a git name: it has no `git-identity` input. Tests that make commits and take the name from
the global git config run in a job of your own, with the setup action and [`git-identity: 'true'`](#ci), and `test`
goes into `elsewhere`.

### Variables and secrets

What the canon workflow files and the reusable workflows read from the settings of a consumer, at the repository or the
organization level. None of the variables is required.

| Name                                          | Kind     | Read for                                                                                                                                                 | Without it                                                                |
| --------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `RUNNER_LABEL`                                | variable | the `runs-on` label (one label) of the check, gates, sync, Renovate, registry publish and rollout jobs and the `compute` job of post-sync                | `ubuntu-latest`                                                           |
| `STACK_REGISTRY`                              | variable | the host of a private npm registry, in the check, sync, Renovate and post-sync workflows                                                                 | no registry is set up                                                     |
| `STACK_SYNC_BASE`                             | variable | the base branch of the sync PR                                                                                                                           | the default branch                                                        |
| `STACK_REGISTRY_TOKEN`                        | secret   | the read token of that registry                                                                                                                          | needed only with `STACK_REGISTRY`                                         |
| `STACK_BOT_APP_ID`, `STACK_BOT_PRIVATE_KEY`   | secrets  | the ID and the private key of the GitHub App that opens the sync PR (see [Rollout to consumers](#rollout-to-consumers))                                  | the sync run fails                                                        |
| `RENOVATE_APP_ID`, `RENOVATE_APP_PRIVATE_KEY` | secrets  | the ID and the private key of the GitHub App Renovate runs under and the post-sync commit is pushed with (see [Dependency updates](#dependency-updates)) | the Renovate run fails, and so does a post-sync run with a change to push |

`RUNNER_LABEL` is read by the reusable workflows themselves, so a workflow of your own that calls them gets it too; the
other names are read by the canon files, which pass the values on. The check workflow of the `infra` profile passes no registry.

### History in pull requests

With the `repo-rules` or the `guardrails` group in `.stack.jsonc`, the reusable `check.yml` fetches the
history of the base branch itself in a `pull_request` job (`git fetch --filter=blob:none --unshallow`):
commits and trees at once, file contents on demand. The `repo-rules` group reads it for its `diff`, the
`guardrails` group for the commits that gitleaks scans. The step needs the credentials that `actions/checkout`
leaves in place by default, for the fetch and for the later on-demand downloads. Without either group, and on
other events, the checkout stays as it was and nothing is fetched. If the base branch cannot be fetched, the job fails at
that step. A workflow that calls `stack check` itself, without `check.yml`, provides the history itself:
`fetch-depth: 0`, or `--base <ref>` naming a ref that exists in the clone.

### Secret scanning

The reusable `alxwlw/stack/.github/workflows/check.yml@v1` accepts `gitleaks: true`: it scans the whole
history (`fetch-depth: 0`) with the config chain `.gitleaks.toml` (seeded by `stack sync`) → `.gitleaks.canon.toml` → gitleaks'
default. It is off by default: a history that was never cleaned would turn the check red on the day of
the bump.

The canon `stack-check` workflow file is synced verbatim, so any other `with:` entry in it is drift.
Enable the input from your own workflow that calls `check.yml`, or run a separate job: `actions/checkout`
with `fetch-depth: 0` → `alxwlw/stack/.github/actions/setup@v1` with `install: false` →
`gitleaks git --redact --no-banner .`.

The input `gitleaks: true` scans the whole history, beyond what the `guardrails` group scans (the files and
the commits of the pull request). With both on, the commits of a pull request are scanned twice: that is a
double scan, not a conflict.

## Releases

All five packages share one semver version, tagged `vX.Y.Z`. What changed is in each package's
`CHANGELOG.md`, from the first release after 1.22.0. Publishing runs through npm's trusted
publishing (OIDC from GitHub Actions — no long-lived npm token in CI), and a floating `v1` tag tracks
the latest `v1.x.y` for consumers pinning a major:

```jsonc
// package.json
{
	"devDependencies": {
		"@alxwlw/stack": "^1.0.0",
	},
}
```

Step by step: [docs/release.md](docs/release.md).

### Keeping the canon current

Renovate runs on this repo too (`.github/workflows/renovate-self.yml`, every day at 06:00 UTC, needs the same App
secrets). Unlike a consumer it does not extend the canon preset — moving the
canon's pins is its job. One version lives in several places here: the canon
(`packages/stack/canon/files/prototools`, `canon/catalogs.json`) and this repo's own toolchain
(`.prototools`, `pnpm-workspace.yaml`, `package.json#packageManager`). Renovate moves each dependency in both
places at once, because the dogfood tests fail when the root and the canon disagree: minor and patch bumps land in the `canon pins` PR, major bumps in their own `major-canon-pins` PR.
A `canon pins` PR in which every update is a patch or a minor `devDependencies` bump is merged by Renovate itself (this repo extends the automerge preset);
merge any other one at a time by hand. Renovate rebases the remaining ones on its next run or on a manual
`workflow_dispatch`. Merging changes nothing for consumers until a release: tag it, and the rollout
below carries the new pins out.

Vulnerabilities come from osv.dev here too (`osvVulnerabilityAlerts`). The canon preset switches the canon's catalogs off
in consumers, so a fix for a pinned version starts in this repo: Renovate opens a `[SECURITY]` PR per package, outside
the `canon pins` group and without the release-age wait, and a patch fix is merged like any other patch. Consumers get
it with the next release. Renovate checks npm and PyPI versions this way, not the tools taken from GitHub releases
(actionlint, shellcheck, gitleaks, hadolint).

### Rollout to consumers

A release pushes itself out. When `publish` succeeds, the canon dispatches its sync workflow, `<command>-sync.yml` (`stack-sync` here), in every
repository where the App is installed and the sync workflow is active; that workflow runs `stack sync-pr` for the new version
(`bunx @alxwlw/stack@<version> sync-pr`; `sync.yml` takes the package from its `package` input) and, if anything
changed, opens a PR on branch `<command>/v<version>`, named after the command of the canon: `stack/v<version>` here.
Re-dispatching the same version force-updates that branch and reuses the open PR instead of opening a second one. After a rollout the consumer is left with at most one sync-PR on its base,
and re-dispatching an old version does not close the PR of a newer one.

`sync.yml` keeps only the App token, the checkout, the setup action and the call; everything after that is the canon's
`sync-pr`. It does not wait for the registry: `publish` turns green only when every package is listed
there and its tarball is served. The call needs a version that has the command (of `@alxwlw/stack`: 1.11.0 or later):
re-dispatching an older version fails with a usage error (exit code 2).

The work is done by the [`alxwlw-stack-bot`](https://github.com/apps/alxwlw-stack-bot) GitHub App,
which a consumer installs on its own repositories. It asks for exactly what opening that PR and closing the ones it replaces takes —
**actions**, **contents**, **pull requests**, **workflows** (write) and metadata (read) — and nothing
else. Tokens are minted per installation and expire within the hour, so the canon never holds a
long-lived credential for a consumer.

A repository becomes a consumer when the App is installed on it and the first sync has put the sync workflow
on its default branch: the dispatch target is itself a canon file, so the first adoption is a PR you open
yourself with `stack init` and `stack sync`. The canon reads the consumers from the installations of the App
(not archived, not disabled, workflow active) and dispatches on each default branch; a suspended installation
is skipped.

A consumer picks the base of its sync with one repository variable: `STACK_SYNC_BASE` opens the PR against
that branch instead of the default one (for a repo whose default branch only takes merges from another).
`STACK_SYNC_INSTALL` is no longer read: the repository decides itself — a root `package.json` means the
registry wait, `proto install`, `pnpm install` and `pnpm dedupe`. A consumer's copy of that workflow made before 1.12.0 still passes
the variable as the `install` input on its first sync (`false` becomes `--no-install`), and that sync PR
replaces the copy. All the variables and secrets of a consumer: [Variables and secrets](#variables-and-secrets).

A consumer can add a repo-owned finishing step: a `<command>:post-sync` script (`stack:post-sync` here) in the root
`package.json` (on Renovate branches the group `renovate-post-sync` runs it, see
[Post-sync on Renovate branches](#post-sync-on-renovate-branches)). A repo with a `package.json` gets, in this order, `proto install` (the pins the sync
just raised must be installed first), `pnpm install` and `pnpm dedupe` (unless `--no-install`) and then
`pnpm run stack:post-sync` if the script exists, so regenerated files land in the same sync PR. The lockfile of
the PR is therefore deduplicated before the hook runs: a hook that only ran `pnpm dedupe` is no longer needed,
and one that changes manifests and reinstalls still has to dedupe after its own install. `pnpm dedupe` is a full
install, so the root lifecycle scripts (`preinstall`, `install`, `postinstall`, `prepare`) run a second time. Only
after the hook does the command look for changed files. The script gets `VERSION` (the stack version,
without `v`) in its environment. The hook runs with or without `--no-install`, so it decides itself
whether it needs dependencies. A failing `proto install`, install, dedupe or hook, or an unreadable
`package.json`, fails the job: no commit and no PR, rather than a PR without the finishing. Without
the script the command only runs `proto install`, the install and the dedupe; without a `package.json` it does
nothing of that.

## Docs

The pages of [alxwlw.com/docs/stack](https://alxwlw.com/docs/stack) are built from this README and the other documents
that `push.paths` of [`site-docs.yml`](.github/workflows/site-docs.yml) lists. A push to `main` that changes one of
them rebuilds the site. A pull request that can change the pages (it changes a Markdown file or an image, or deletes
a file) first builds the site with its documents, and a broken link fails the check.

## License

MIT — see each package's own `LICENSE`. `@alxwlw/oxlint-config` additionally ships a `NOTICE` for one
rule ported from a private original that is no longer kept in lockstep with it.

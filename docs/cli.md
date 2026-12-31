# Commands and the config file

A canon is a set of config files and pinned versions that several repositories share. The engine,
`@alxwlw/stack-engine`, turns it into a command. This document describes that command on the example of the author's
canon: the command is `stack` and the config file of a repository is .stack.jsonc. A canon made by `stack-engine create`
has a command and a config file of its own name: read `stack` and .stack.jsonc as yours. See [Your own
canon](canon-author.md). Names that are the same for every canon keep `STACK` or `stack`, such as the variables
`STACK_APP_SLUG` and `STACK_REGISTRY_TOKEN`: read those as they are. The words used here are defined in the
[glossary](../GLOSSARY.md).

The engine holds the mechanisms and no values. Profiles, groups, files, versions, rule parameters and the list of rules
that are on all come from the canon package, the package that carries the canon and that a repository depends on.

## Commands

| Command          | What it does                                                | Details                                         |
| ---------------- | ----------------------------------------------------------- | ----------------------------------------------- |
| `init`           | creates the config file for a profile                       | [The config file](#the-config-file)             |
| `sync`           | writes what the canon owns into the repository              | [Files and seeds](#files-and-seeds)             |
| `check`          | reports what has drifted from the canon; writes nothing     | [Check](#check)                                 |
| `sync-pr`        | syncs, commits, pushes and opens a pull request             | [Sync pull request](#sync-pull-request)         |
| `peers-baseline` | writes the baseline of the `peers` group                    | [`stack peers-baseline`](#stack-peers-baseline) |
| `repo-rules`     | runs the repo-rules that come with the engine, on their own | [`stack repo-rules`](#stack-repo-rules)         |

The command runs on [Bun](https://bun.sh), which has to be on `PATH`. The entry that a package manager puts into
`node_modules/.bin` runs a node script that starts Bun, so running it from there, or through `pnpm exec` or `npx`, takes
both node and Bun:

- without Bun it prints one line, `stack needs Bun on PATH, and it is not there. Install it:
  https://bun.sh/docs/installation`, and exits with code `2`; a `bun` that is found and cannot be started gives
  `stack could not start Bun: <code>` and the same exit code;
- without node the script does not start: the shell or `env` says that `node` is not found, and the exit code is `127`.

`bunx` needs only Bun when `PATH` has no `node`: it then runs the script with Bun. When `PATH` has a `node`, `bunx` starts
the script with it, so a `node` that fails, such as a version manager's shim with no version to resolve, fails the
command before Bun is reached. `stack-engine` starts the same way.

### Options and exit codes

- `stack --help` lists the commands, `stack <command> --help` describes one of them, and `stack --version` prints the
  versions of the canon and the engine. Help and version read neither the repository nor its config file.
- Every command except `repo-rules` accepts `--repo <path>`, to work on a repository other than the current directory.
- Argument parsing is strict: an unknown flag, and a flag that belongs to another command, are errors.
- Exit code `2` means a usage or configuration error. Among them: no command, an unknown command, such a flag, an unknown
  `--profile`, no config file yet, an unknown key or a malformed exception in it, and an unknown group.
- A defect of the canon package (in its settings, manifest or catalogs) is not such an error: every command but
  `repo-rules`, which does not read the canon, then ends with a stack trace and code `1`, `--help` and `--version`
  included.
- A command ends with `0` on success. Which commands can also end with `1`, and what it means, is said below.

### `stack init`

```bash
npx stack init --profile <profile> --with <group> --with <group>
```

`npx stack` runs the command of a canon package that the repository has installed, so add that package to the repository
first: `pnpm add -D --save-catalog-name=dev <canon package>`, with `-w` in the root of a pnpm workspace. The flag puts
the version into the `dev` catalog: with a plain range, a `pnpm-workspace.yaml` and the rule `inline-version`, the first
check is red, and `sync` does not fix it. Without the package `npx` downloads the unrelated npm package `stack`. A
repository without `package.json` installs nothing and runs the command through `bunx`, see [Repositories without
`package.json`](canon-author.md#repositories-without-packagejson).

`--profile` is required, and its values come from the canon: `stack init --help` lists them. `--with` switches on an
optional group; repeat it for more. `init` is the only command that creates the config file, and it refuses when the
file is already there.

### `stack sync`

```bash
npx stack sync
```

`sync` seeds or updates every file of the canon that applies to the chosen profile and groups, pins the versions of the
canon's dependencies that the repository refers to into the catalogs of `pnpm-workspace.yaml`, and applies the fixes of
the rules that the canon has on. Running it again with nothing changed touches nothing.

What an [exception](#exceptions) holds is left as it is: `sync` prints it as `allowed (<reason>): …` and moves on. `check`
reports the same item as allowed, so `sync` never turns a held item into a stale exception. `sync` exits with `0` even
when something is left to fix by hand: `check` reports that.

### `stack check`

```bash
npx stack check
```

Wire it into CI to fail the build on drift instead of finding out later. The workflow for that is
[`check.yml`](workflows.md#check). See [Check](#check) for what it reports.

### `stack peers-baseline`

`stack peers-baseline [--init | --allow-grow]` writes the baseline of the `peers` group (see
[Peer dependencies](rules.md#peer-dependencies)):

- `--init` records every current peer issue in a new file;
- with no flag it only drops the entries whose issue is gone, and writes nothing when there are new issues;
- `--allow-grow` also records new ones.

Exit codes:

- `0`: the file is written;
- `1`: the peer issues could not be read (no `pnpm-lock.yaml`, pnpm missing or failing), or there are new issues and no
  `--allow-grow`;
- `2`: a usage or configuration error. The `peers` group is off, the file is missing, the file is already there with
  `--init`, or it does not parse (it is never overwritten then). `--init` and `--allow-grow` do not go together.

### `stack repo-rules`

`stack repo-rules <arguments>` runs [`@alxwlw/repo-rules`](../packages/repo-rules/README.md): everything after
`repo-rules` goes to it unchanged, so a repository does not declare that package in its manifests to use it. The rules
are the version that the engine depends on, even when the repository has another copy of its own.

`repo-rules` has to be the first argument. The directory is set by its own `-C <dir>`, and the `--repo` flag does not
apply to it. Examples: `stack repo-rules baseline --init`, `stack repo-rules baseline --allow-grow`. The exit codes are
those of repo-rules: `0`, `1`, `2`. The rules as a part of `check` are described in [Repo rules](rules.md#repo-rules).

## The config file

The config file lies in the root of a repository. It is JSON with comments, and trailing commas are allowed. `stack init`
writes it:

```jsonc
// .stack.jsonc
{
	"$schema": "./node_modules/<canon package>/schema.json",
	"profile": "<profile>",
	"with": [],
	"exceptions": [],
}
```

| Key          | Required | What it is                                                              |
| ------------ | -------- | ----------------------------------------------------------------------- |
| `$schema`    | no       | the JSON schema of the file, for editors                                |
| `profile`    | yes      | the kind of the repository: it decides which files of the canon it gets |
| `with`       | no       | optional groups on top of the profile                                   |
| `exceptions` | no       | where the repository differs on purpose, see [Exceptions](#exceptions)  |

A group can add files, a catalog to take packages from, or an extra check of `stack check`. The extra checks that the
engine has are [`peers`](rules.md#peer-dependencies), [`repo-rules`](rules.md#repo-rules) and
[`guardrails`](rules.md#guardrails); a canon says which of them it offers. A group whose files do not apply to the profile
is accepted and adds no files; a catalog or a check of the same name still applies. A group that the canon has deprecated
is still accepted and does nothing, so that an older config file keeps parsing.

Any other key, an unknown profile or an unknown group is a configuration error.

## Files and seeds

The canon lists its files in its manifest, each with the profiles it applies to and, for some, a group. A file is one of
three kinds:

| Kind     | In the manifest                  | Who owns the content                                | What counts as drift         |
| -------- | -------------------------------- | --------------------------------------------------- | ---------------------------- |
| verbatim | no `strategy`, or `verbatim`     | the canon, forever                                  | missing or different         |
| seed     | `"strategy": "create-if-absent"` | the repository, after the first `sync`              | only a missing file          |
| block    | `"strategy": "block"`            | the canon inside its markers, the repository around | no block, or a different one |

The findings are `file-missing` and `file-drift`, for a seed only `file-missing`; `canon-block` is the block's alone. A
seed's `satisfiedBy` lists other legitimate names of its config: if one exists, `sync` writes no second config. A block
is in `dest` or a `satisfiedBy` path, all `.md`: `sync` updates each file holding it, else adds it to the first readable
as UTF-8, or creates `dest` if no path exists. Broken markers, or existing paths none readable as UTF-8, are
`canon-block`: `sync` leaves such files, adds no block ([more](canon-author.md#instructions-for-agents)).

`sync` creates files without the executable bit: call a script of the canon through its interpreter, such as `node`.

### A seed keeps extending the canon

A seed is the repository's file, but it can stay under one check: it has to keep extending the canon. With the rule
`canon-not-extended`, the canon names such seeds, and `check` reports a present one that does not pull the canon in.
There are three kinds of seeds:

| Kind            | What the file has to keep                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gitleaks`      | an `[extend]` table whose `path` is the canon ruleset file next to it (below), and no `useDefault = true` there: gitleaks refuses a config with both |
| `json-extends`  | an `extends` entry inside the preset package that the canon names                                                                                    |
| `module-import` | a static import or re-export of the preset package itself: not a subpath, not `import type`                                                          |

The rule takes one parameter, `seeds`: a non-empty map from the path of a seed (the `dest` of a file of the manifest, or
one of its `satisfiedBy` names) to what that file has to keep:

- `kind`: one of the three above;
- `package`: the preset package, for `json-extends` and `module-import`;
- `message`: the text of the finding, for the same two kinds. A `gitleaks` entry has `kind` alone.

```json
{
	"rules": {
		"canon-not-extended": {
			"seeds": {
				".gitleaks.toml": { "kind": "gitleaks" },
				"tsconfig.options.json": {
					"kind": "json-extends",
					"package": "@acme/tsconfig",
					"message": "extends nothing from @acme/tsconfig"
				}
			}
		}
	}
}
```

The name of the ruleset file is fixed by the engine:

```toml
[extend]
path = ".gitleaks.canon.toml"
```

For `module-import` the check sees the import, not whether the preset gets into `extends`.

- Each name that the canon lists in `seeds` is read when that file is present. When the canon lists a seed and its other
  names there, and the repository has several of them, each has to keep the link. A name that `seeds` does not list is not
  read.
- Only the file itself is read: a seed that extends a file of the repository's own, which in turn extends the canon, is
  reported too.
- A seed that does not parse, and a directory in its place, are reported.
- oxlint refuses a directory that holds both `.oxlintrc.json` and `oxlint.config.{ts,mts}`. A repository that writes
  `oxlint.config.{ts,mts}` therefore deletes the seeded `.oxlintrc.json`. When the seed names the other file in
  `satisfiedBy`, that brings no `file-missing`, and an exception on `.oxlintrc.json` turns into `stale-exception`: remove
  it in the same change.
- A missing file is not this finding (a seed that is absent under all its names is `file-missing`), and a profile whose
  canon has no such seed is not checked.
- `sync` does not fix `canon-not-extended`: restore the link by hand, or hold the file with an exception whose `file` is
  the finding's target.

## Catalogs

The canon keeps pinned versions of dependencies in catalogs, and `sync` copies them into `pnpm-workspace.yaml`. A
repository gets the `dev` catalog of the canon and the catalogs of the groups in `with`. A repository without
`pnpm-workspace.yaml` gets no catalog findings.

### Needed and unused entries

An entry of the canon's catalogs is **needed** when something takes it as `catalog:<catalog>`:

- `dependencies`, `devDependencies`, `peerDependencies` or `optionalDependencies` of a `package.json`;
- a value in `overrides` of `pnpm-workspace.yaml` or in `pnpm.overrides` of the root `package.json` (keys such as
  `parent>package` and `package@version` count).

`catalog:` and `catalog:default` name the same catalog. An inline version takes nothing. A `package.json` under
`node_modules`, `dist`, `build`, `.worktrees`, `.moon/cache` or a hidden directory is not read, so a reference there does
not count. When the canon has the rule `catalog-source` on, references are counted as the same run leaves them, after
that rule has moved those it can.

`sync` writes a needed entry (`catalog-missing`, `catalog-drift`) and deletes one that nothing takes, at any version
(`catalog-unused`): the comment right above it goes with it, and so does a catalog that is left empty.

Left alone:

- entries the canon does not know;
- every unused entry while some `package.json` does not parse, because what it refers to is unknown;
- an unused entry that is not a one-line version, whose value is a YAML alias, or that has an anchor on its value, on its
  key or on anything above it (the key or the map of its catalog or of `catalogs`).

A catalog that is itself a YAML alias (`dev: *base`, or `catalogs: *all`) is read through it, but `sync` does not write
into a map that lives elsewhere in the file: a needed entry that is missing there or has another version is reported
without a fix, and an unused one is not reported. Change the version where the map is, or hold the finding.

To take one more package of the canon, write the reference into `package.json`, for example `"some-lib":
"catalog:<group>"` in a repository with that group, run `stack sync`, which adds the entry, then `pnpm install`.

### Inline versions

With the rule `inline-version`, a package of the canon that `dependencies` or `devDependencies` declare with a version of
their own is reported, and the finding names the catalog to use. `sync` does not move it. `workspace:` references are
not reported.

### A package from another catalog

The rule `catalog-source` reports a canon package that the repository takes from a catalog other than the one the canon
keeps it in. It reads four places:

- a reference in `dependencies`, `devDependencies`, `peerDependencies` or `optionalDependencies` of a `package.json`
  (`catalog:`, `catalog:default` and `catalog:<name>` all name a catalog, and spaces around the name do not count) that
  points at a catalog the canon does not keep the package in;
- an entry for the same package in such a catalog of `pnpm-workspace.yaml` (the `catalog` key is the catalog `default`);
- the `overrides` of `pnpm-workspace.yaml`;
- the `pnpm.overrides` of the root `package.json`.

A catalog group that the repository did not enable is not part of the canon, so its packages are not checked.

`sync` moves such a package to the canon's catalog: every `package.json` reference to it from that other catalog
becomes `catalog:<the canon's catalog>`, its entry in the other catalog is deleted, and the canon's entry is written at
the canon's version, all in one run. The references and the entry move together or not at all; an entry that nothing
refers to is only deleted. The version can go down as well as up, and a range in the entry gives way to the canon's exact
version, for `peerDependencies` too.

The package moves when all of this is true, and is only reported otherwise:

- the entry is a version, or a `^` or `~` range, of the canon's major (for `0.x`, of the canon's minor too). Another
  major, `^18 || ^19`, `>=5 <8`, `latest` and an `npm:` alias stay: a new major is the repository's decision;
- no `overrides` entry takes the package from that catalog, neither as `catalog:<name>` nor as `$<package>` through the
  root `package.json`: it sets the version for the whole graph;
- the other catalog has one entry for the package that `sync` can delete: a one-line version with no YAML anchor or alias
  on it or above it, as for an unused entry;
- the canon keeps the package in one catalog only, and `sync` can write there: that catalog is not a YAML alias, and no
  exception holds the canon's own entry (one without `rule`, with `catalog-drift`, or, while the entry is absent, with
  `catalog-missing`);
- every `package.json` parses.

A nested `pnpm-workspace.yaml` (a sample, a template) is not edited: `sync` rewrites the references in its
`package.json` files together with the root's, but changes catalogs in the root workspace file only. Give the nested file
its catalog entry by hand or from the `stack:post-sync` script of a [sync pull request](#sync-pull-request), otherwise
`pnpm install` there fails with `No catalog entry … was found`.

To move the rest by hand, point the references at the canon's catalog (those in `overrides` too), delete the old entry
and run `stack sync`. To keep a package in its own catalog, hold it with an exception (see [Exceptions](#exceptions)). An
inline version is never moved.

`overrides` are only reported. An `overrides` entry keyed by the name of a canon package is not reported when its value
is:

- `catalog:<the canon's catalog of that package>` (a reference to another catalog is reported);
- the version the canon pins;
- `workspace:…`;
- `$<same name>`, while the root `package.json` takes that package in one of those ways: like pnpm, the rule looks the
  name up in `optionalDependencies`, then `dependencies`, then `devDependencies`.

Anything else, such as `catalog:`, another catalog, a range, `-` or `$<other name>`, is reported. Prefer the `catalog:`
form: a literal version has to be raised by hand with every canon release that moves the package, because `sync` does not
touch `overrides`. Keys such as `parent>package` and `package@version` are not reported.

## Copies of pins

The canon's `.prototools` pins the versions of the tools. The same version written somewhere else is a copy, and copies
go stale. Three rules keep them in step, each on only when the canon lists it: `toolchain-pin`, `action-input-pin` and
`package-manager`.

### Versions in Dockerfiles and workflows

With `toolchain-pin`, `sync` rewrites copies of the versions of node, bun, pnpm and proto:

- in a Dockerfile (a file named Dockerfile, `Dockerfile.<suffix>` or `<name>.Dockerfile`, but not a `.dockerignore`
  file, anywhere in the tree outside `node_modules`, `dist`, `build` and hidden directories): the tag of a `node` or
  `oven/bun` image in `FROM`, and a `pnpm@<version>` literal;
- in the workflows and composite actions of the `.github` directory: the `proto-version`, `node-version` and
  `bun-version` inputs directly under a `with`.

A comment line of a Dockerfile is not read, and neither is a file that the canon writes.

A copy is compared at its own precision and keeps it, together with the tag suffix: with the pins `26.13.1` and `1.4.4`,
`node:26.11.1-alpine` becomes `node:26.13.1-alpine`, `node:24-slim` becomes `node:26-slim`, and `oven/bun:1.4-alpine` is
left alone. Only a pin of the form N.N.N is compared. `check` reports one `toolchain-pin` finding per file, and `sync`
rewrites every copy in that file, leaving comments, quotes and line endings as they were, with two exceptions:

- an unquoted two-number value that YAML would read as another number gets quotes (`'26.10'`);
- the integrity hash after a `pnpm@<version>` that changes is dropped.

The copies follow the `.prototools` the repository has after `sync`: the canon's pins, or the repository's own pins when
an exception holds `.prototools`.

Not a pin copy, and never touched: a tag without a version (`node:lts`) or built from a variable
(`node:${NODE_VERSION}`), an image pinned by digest, an image under a registry or another namespace, an image named in
`COPY --from`, a version range (`26.x`), a list of versions or an expression (`${{ … }}`), `node-version-file` and a
matrix entry. `latest` is not a copy either, unless the canon turns the `latest` parameter on. Even then it is a copy
only for a tool with a pin of the form N.N.N.

An exception whose `file` is the path of the Dockerfile or workflow holds its finding, and `sync` then leaves that file
alone. An exception on `.prototools` without `rule` holds the file whatever the finding; a narrowed one holds it only
with the code that fits the file's state: `file-drift` for a file the repository has and `file-missing` for one it lacks.
Any other code, or the other state's code, does not hold it, and the copies keep following the canon's pins.

The rewrite can change a major version inside an image, `node:24-slim` to `node:26-slim` for instance, and `sync` asks no
registry whether the new tag exists. A check that does not build the image shows neither: build the image from the branch
before merging, or hold the file with an [exception](#exceptions).

### More places: `sites`

The canon can extend the rule with `toolchain-pin` parameters in its settings: `latest`, `sites` and `images`. With `{}`
only the places above are read. A `sites` entry is one of three kinds, and has a `tool` that names the pin the copy
follows:

- `package-literal` (`package`): `<package>@<version>` in a Dockerfile, with the same borders as `pnpm@<version>`;
  `@scope/name-extra@1.0.0` and `@scope/name@1.2.3.4` are not copies.
- `action-input` (`action`, `input`): the `input` key directly under the `with` of a step whose `uses` names the `action`
  before its first `@`, whatever follows it; the same input of another action is not a copy.
- `installer` (`url`): in the value of a `run` key, the version after `--` that follows the `url` on a line, up to the
  first `&&`, `||` or `;`; a longer address that starts with the `url` is another address, and a line that starts with
  `#` is not read.

A place that a built-in one already reads (`pnpm@` as a `package-literal`, `bun-version` as an `action-input`) is
corrected once. With `latest` on, `latest` in these places is a copy too. For example:

```json
{
	"rules": {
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
}
```

Here `tool-a` and `tool-b` are pins of the canon's `.prototools`.

### Image tags that follow a catalog: `images`

An `images` entry (`image`, `tagPrefix`, `catalog`, `package`) makes the tag of an image in a Dockerfile `FROM` follow a
catalog entry instead of a pin: `<image>:<tagPrefix><version>` with an optional `-<suffix>`.

- `image` matches the whole name, and `tagPrefix` (default none) is the text before the version.
- The version is one to three numbers, written at the tag's own precision (`v1.65` becomes `v1.66`), and the suffix
  stays. The catalog entry has to be of the form N.N.N.
- A tag without the prefix, `latest`, a tag built from a variable, an image pinned by digest (with or without a tag), an
  image under another registry and an image in `COPY --from` are not copies.
- The version is the canon's, so the tag follows it in a repository that does not have the catalog entry too.
- An `images` entry whose group is not `dev` is compared only in repositories whose `with` switches that group on.

For example, with `dev` holding `@scope/e2e` at `1.66.1`:

```json
{
	"rules": {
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
}
```

`FROM registry.example/e2e:v1.65.2-slim` then becomes `FROM registry.example/e2e:v1.66.1-slim`, and the finding ends
with `the tag of registry.example/e2e follows @scope/e2e of catalog dev`.

When an exception `{ catalog, name }` holds the entry, the repository keeps its own version and the tag is not compared.
A narrowed exception holds the entry only with the code that fits its state: `catalog-drift` for a needed entry the
repository has, `catalog-unused` for one it has and nothing takes, `catalog-missing` for one it lacks (an entry with an
empty value counts as lacking). When the workspace file does not parse, or a `package.json` does not and no reference is
found in the others, the state is unknown: every code that may still fit holds the image tag, and `check` reports the
exception itself as stale, next to the `unreadable-file` finding.

### Errors of the parameters

A `sites` entry names a tool, and that tool must be a pin of the canon's `.prototools`; an `images` entry follows a
package of a catalog group of the canon, and that group must hold the package. A tool without a pin or an image without a
catalog entry is an error of the canon package, raised when the canon is read, and so is a repeat inside a list: two
`sites` entries for one place (the same `package`, the same `url`, or the same `action` and `input`, whatever the
`tool`) or two `images` entries for one `image`.

### Action inputs: `action-input-pin`

The `action-input-pin` rule keeps an input of a named action's step on a version that the canon's settings name. It is meant
for a tool that has no pin in `.prototools` (a version of such a tool moves through the settings, and a dependency bot can
move it there). Its one parameter is `pins`, a non-empty list of objects with `tool` (the name in the finding), `action`,
`input`, `prefix` (the text before the version, default none) and `version` (exactly N.N.N):

```json
{
	"rules": {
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
}
```

The input of the step (also one whose `uses` is a YAML alias) that names the `action` before its first `@` must equal
`<prefix><version>`: with the entry above, `v1.10.0`, `stable` and `nightly` become `v1.10.1`. `check` reports one
finding per workflow or composite action file for the values `sync` can replace, and `sync` rewrites each of them in
place, leaving quotes, comments and line endings alone.

These are left to you: a step without the input, an input without a value (`version:`), an expression (`${{ … }}`), a
block scalar, and a value or a `with` that has a YAML anchor or is taken by an alias (a plain value under an anchor is
reported with its text). A separate finding of the file asks for a hand edit, and `sync` does not touch them. An anchor
on the whole step changes nothing. The rule does not read a file that the canon writes.

Two entries for one `action` and `input` are an error of the canon package. So is, when `toolchain-pin` is on too, an
entry for an input that it already reads (a built-in input such as `bun-version`, or a `sites` entry with the same
`action` and `input`), because both rules would edit one place.

An exception whose `file` is the workflow holds every finding of the rule in it, and an exception narrowed to this rule
(see [Exceptions](#exceptions)) holds them without freezing the `toolchain-pin` copies of the same file.

### `packageManager`

With the rule `package-manager`, `sync` keeps `packageManager` of the root `package.json` on the canon's pnpm pin whenever
that field names pnpm (a `+sha512…` suffix on the same version is fine). Otherwise pnpm switches itself to the version in
the field, and the `.prototools` pin silently stops applying.

An exception on `.prototools` holds this field back too. An exception narrowed to the drift of `.prototools` does not
hold the `package-manager` finding, so `sync` still moves the field to the canon's pnpm; leave `rule` out to hold both.

## Check

`check` never writes anything. It prints what has drifted and what to fix by hand, and a hint under the list counts how
many of the findings `stack sync` fixes.

| Exit code | Meaning                                                                                    |
| --------- | ------------------------------------------------------------------------------------------ |
| `0`       | nothing has drifted                                                                        |
| `1`       | it found something: drift that `stack sync` fixes, or a report-only finding to fix by hand |
| `2`       | a usage or configuration error, see [Options and exit codes](#options-and-exit-codes)      |

`stack check --base <ref>` hands the ref to the diff part of the [`repo-rules` group](rules.md#repo-rules) and to the scan
of the [commits of a pull request](rules.md#commits-of-a-pull-request) of the `guardrails` group. It has no effect without
either group.

### Findings

A finding starts with its code. Drift of files and catalogs is always checked. Every other rule is on only when the canon
lists it in its settings: a canon that does not list a rule gets none of its findings. The rule groups add findings of
their own, described in [Peer dependencies](rules.md#peer-dependencies), [Repo rules](rules.md#repo-rules)
and [Guardrails](rules.md#guardrails).

The settings of a canon are the file `packages/canon/canon/settings.json` of its repository (see
[Canon settings](../GLOSSARY.md#what-the-canon-holds)). Its key `rules` maps the name of each rule that is on to the
parameters of the rule, `{}` for a rule that takes none, and its key `groups` lists the [rule groups](rules.md) that the
canon offers: `"groups": ["guardrails"]`. After a change run `pnpm exec stack-engine schema` there, which rewrites the
schema of the config file; a repository gets the change with the next release of the canon. A rule is named like the
code of its findings.

| Code                                                 | `sync` fixes it                                | Described in                                                |
| ---------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------- |
| `file-missing`, `file-drift`                         | yes                                            | [Files and seeds](#files-and-seeds)                         |
| `canon-block`                                        | no                                             | [Files and seeds](#files-and-seeds)                         |
| `canon-not-extended`                                 | no                                             | [A seed keeps extending](#a-seed-keeps-extending-the-canon) |
| `catalog-missing`, `catalog-drift`, `catalog-unused` | yes, but not in a catalog that is a YAML alias | [Catalogs](#catalogs)                                       |
| `inline-version`                                     | no                                             | [Inline versions](#inline-versions)                         |
| `catalog-source`                                     | some, never `overrides`                        | [Another catalog](#a-package-from-another-catalog)          |
| `toolchain-pin`                                      | yes                                            | [Copies of pins](#copies-of-pins)                           |
| `action-input-pin`                                   | the values it can replace                      | [Action inputs](#action-inputs-action-input-pin)            |
| `package-manager`                                    | yes                                            | [`packageManager`](#packagemanager)                         |
| `release-age`                                        | only an absent key or an empty value           | [Release age](#release-age)                                 |
| `release-age-exclude`                                | yes                                            | [Release age](#release-age)                                 |
| `engines-node`                                       | no                                             | [`engines.node`](#enginesnode)                              |
| `renovate-preset`                                    | only former preset addresses                   | [Dependency bot](#dependency-bot)                           |
| `dependabot-config`                                  | no                                             | [Dependency bot](#dependency-bot)                           |
| `moon-toolchain-version`, `moon-v1-toolchain`        | no                                             | [moon](#moon)                                               |
| `moon-default-branch`                                | yes, unless `vcs` is not a map                 | [moon](#moon)                                               |

Two findings do not depend on the canon: `unreadable-file` for a file that `check` has to read and cannot parse, and
`stale-exception`.

### Release age

The rule `release-age` requires `minimumReleaseAge` in `pnpm-workspace.yaml` to be set, and at least the number of
minutes the canon names in its parameter `minutes`. A repository without `pnpm-workspace.yaml` is not checked.

```json
{ "rules": { "release-age": { "minutes": 1440 } } }
```

- When the key is absent or has no value (`minimumReleaseAge:` or `~`), `sync` writes it after the last entry of the file
  (an exclude list created in the same run follows it), or fills the empty value in place and keeps its comment.
- A value below `minutes`, `0` included, and a value that is not a whole number of minutes (`-5`, `1440.5`, `abc`,
  `true`, a list) are reported with no change: raise or fix it by hand.
- A quoted `'1440'`, a hexadecimal `0x5A0` and a reference to an anchor are read as pnpm reads them.

An explicit key turns the strict mode of pnpm on by default (`minimumReleaseAgeStrict: false` overrides it): a version
younger than the age that is not in `minimumReleaseAgeExclude` is not installed. An exception
`{ "file": "pnpm-workspace.yaml", "rule": "release-age", "reason": "…" }` holds both the finding and the write; one
without `rule` holds them too, with every other finding addressed to that file.

#### Own packages and the exclude list

Own packages are those that reach a repository with the canon and match the patterns of the canon's settings: entries of
its `dev` catalog and dependencies of the canon package, which reach a repository transitively. With the rule
`release-age-exclude`, `sync` keeps `minimumReleaseAgeExclude` covering the version of every own package, so that a
rollout on the day of publication is not rejected by `pnpm install`. It does so when `pnpm-workspace.yaml` sets
`minimumReleaseAge` above zero, or when the rule `release-age` writes the key in the same run.

- A version counts as covered by a bare name, by `@acme/*` when the canon's own-package patterns have the scope
  `@acme/`, or by `<name>@<v1> || <v2>` containing it.
- Otherwise `sync` rewrites the package's own entry to the versions of the package that `pnpm-lock.yaml` still holds plus
  the new one (`<name>@<locked> || <version>`), or, when the package has no entry, adds such an entry (creating the list
  if absent). The locked version has to stay: pnpm checks the old lock file against the age before it updates it, and
  refuses it when the previous release is younger than the age. Versions that are in neither place are dropped, so the
  entry does not grow from release to release.
- An entry that already covers the version is left as it is, whatever else it lists. Other entries, their order and
  comments are left alone.

A `catalog: dev` + `name` exception on the package holds this too, for a transitive package as well. Hold the entry with
that exception to keep other versions of an own package excluded by hand; the same exception holds the package's `dev`
catalog entry, so its version then moves by hand as well.

### `engines.node`

With the rule `engines-node`, a range in `engines.node` of the root `package.json` that the canon's node pin does not
satisfy is reported: proto would rewrite `.prototools` from `engines`.

### Dependency bot

These two rules make Renovate the only dependency bot.

With `renovate-preset`, `check` fails when there is no Renovate config, or when the config (the first one found, in
Renovate's own lookup order; `package.json` is not read) does not have in `extends` exactly the preset the canon names
in the parameter `preset`, tag included. A canon
should name its preset with a release tag: without one the bot would read an unreleased preset.

A canon that has moved its presets lists the former addresses in the parameter `moved` of the rule: `check` reports the
ones still written in the Renovate config, and `sync` replaces them in place, keeping the comments, layout and quotes of
the file. An address written with escapes, or with another tag, is not recognized. For a config that the canon writes
whole, and for how to move presets, see [Moving your Renovate presets](canon-author.md#moving-your-renovate-presets).

With `dependabot-config`, `check` fails when the repository has a Dependabot config (the file dependabot with the
extension `.yml` or `.yaml` in the `.github` directory).

Neither can be held back by an exception.

### moon

With `moon-toolchain-version`, `check` reports a `version` string set in moon's toolchain config (in the `.moon`
directory) for any tool the canon pins (`node: { version: '…' }`), even when it equals the `.prototools` pin:
`.prototools` owns the version, so leave it unset (`node: {}`). `sync` does not fix it; an exception whose `file` is the
path before the colon in the finding's target holds it.

With `moon-v1-toolchain`, `check` reports that the toolchain config still sits under its moon 1 file name (singular
`toolchain`, extension yml, in the `.moon` directory). moon 2 reads only the plural name, so nothing in the file applies,
not its pins either. `sync` does not delete it: move the settings moon 2 still needs to the config it reads, under their
moon 2 keys (moon's 2.0 migration guide lists the renames), and delete the file. An exception whose `file` is the
finding's target holds it.

With `moon-default-branch`, `check` fails when moon's YAML workspace config (a workspace file with the extension yml or
yaml in the `.moon` directory; yml is taken first) has no `vcs.defaultBranch`, or an empty one. Other formats moon
accepts (json, jsonc, toml, pkl, hcl) are not checked. Without the setting moon takes `master` as the base: a pull
request check passes because moon gets the base from the event, and then CI on the push to the default branch dies with
`fatal: ambiguous argument 'master'`.

The rule takes two parameters, both required:

- `branch`: the default branch that `sync` writes, a name without whitespace;
- `reason`: why it is that branch. The finding shows it when `vcs` is not a map and the branch has to be set by hand.

`sync` writes the branch that the canon names when the value is missing, empty or not a string, and leaves any other
non-empty string alone. It never creates the file: the list of projects is the repository's own. A `vcs` that is not a map
is only reported. An exception whose `file` is the path of the config found holds it.

## Sync pull request

`stack sync-pr [--base <branch>] [--no-install]` does the whole consumer side of a release in one command. It is meant for
the sync workflow (see [Sync and rollout](workflows.md#sync-and-rollout)): it commits the whole working tree and
force-pushes. `GH_TOKEN` and `STACK_APP_SLUG`, the slug of the GitHub App, come from the environment. The version it
applies is that of the canon package.

The steps:

1. `stack sync`.
2. Only in a repository with a root `package.json`:
   - wait until every [own package](#own-packages-and-the-exclude-list) is listed in the registry and its tarball answers,
     12 attempts 10 seconds apart (skipped with `--no-install`);
   - `proto install`: the pins that the sync has just raised must be installed first;
   - `pnpm install --no-frozen-lockfile` and `pnpm dedupe` (both skipped with `--no-install`);
   - `pnpm run stack:post-sync`, if the root `package.json` has that script, with `VERSION` in its environment, so that
     regenerated files land in the same pull request (see [The post-sync hook](workflows.md#the-post-sync-hook));
   - with the `peers` group, drop the fixed entries of the peers baseline.
3. With the `repo-rules` group, in any repository and with `--no-install` too, lower the fixed entries of the repo-rules
   baseline.
4. Commit the changed files as the bot of the GitHub App on the branch `stack/v<version>`, force-push, and open a pull
   request into `--base` (the default branch of the repository by default), or reuse the open one.
5. Close the open sync pull requests of the bot for older versions on the same base, with a comment that links the new
   one, and delete their branches unless another open pull request still uses one.

To apply a release by hand, without the bot, lower the baselines yourself after `stack sync` and `pnpm install`: with the
`peers` group run [`stack peers-baseline`](#stack-peers-baseline), with the `repo-rules` group
`stack repo-rules baseline --drop-fixed` (see [`stack repo-rules`](#stack-repo-rules)). Both only take out what is fixed.

`pnpm dedupe` collapses whatever was already duplicated on the base branch, as far as the version ranges allow, so the
lockfile of the pull request can also change packages that the canon does not touch.

When there is nothing to commit, step 4 is skipped, and the older pull requests are closed the same way, with a comment
that says the canon is already on the base. The title, the body and the comments are texts of the canon.

The bot's git commands run without the repository's git hooks (`core.hooksPath` points at `/dev/null`, so neither
`.git/hooks` nor a hooks path set by husky or lefthook runs); the CI of the repository on the pull request checks the
result. Git, the install and the script do not get `GH_TOKEN` in their environment. That does not keep the token from
them: `sync.yml` checks the repository out with the same App token, and `actions/checkout` leaves it for git
(`persist-credentials`, on by default), which is how the push works. So code that the install or the script runs, such
as a lifecycle script of a dependency, can read it and act in the repository with every permission that the [GitHub App
of the bot](workflows.md#the-github-app-of-the-bot) has there.

| Exit code | Meaning                                                 |
| --------- | ------------------------------------------------------- |
| `0`       | the pull request is open, or there is nothing to commit |
| `1`       | a step failed                                           |
| `2`       | a usage or configuration error                          |

A failing `proto install`, install, dedupe or hook, or an unreadable `package.json`, is such a step: there is no commit
and no pull request, rather than a pull request without the finishing.

## Exceptions

An exception records where a repository differs from the canon on purpose. A held item is suppressed in `check` and left
untouched by `sync`. An exception addresses one file or one catalog entry, and `reason` is required:

```jsonc
{
	"exceptions": [
		{ "file": ".editorconfig", "reason": "this repository keeps its own indentation" },
		{
			"catalog": "web",
			"name": "react",
			"reason": "migrating off React 18, tracked in acme/app#123",
		},
	],
}
```

Several exceptions may name the same address, for instance narrowed to different rules.

### What can be held

| Code                                                              | Address of the exception                                                        |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `file-missing`, `file-drift`, `canon-not-extended`, `canon-block` | the file                                                                        |
| `toolchain-pin`, `action-input-pin`                               | the Dockerfile or workflow                                                      |
| `release-age`                                                     | `pnpm-workspace.yaml`                                                           |
| `package-manager`                                                 | `.prototools`                                                                   |
| `moon-toolchain-version`                                          | moon's toolchain config: the path before the colon in the finding's target      |
| `moon-v1-toolchain`, `moon-default-branch`                        | the moon config file                                                            |
| `catalog-missing`, `catalog-drift`, `catalog-unused`              | `catalog` and `name` of the entry                                               |
| `inline-version`                                                  | `name` of the package; the shape needs a `catalog` too, any one                 |
| `release-age-exclude`                                             | `"catalog": "dev"` and `name`                                                   |
| `catalog-source`                                                  | `catalog` (the other catalog) and `name`; for `overrides`, the file they are in |

`engines-node`, `renovate-preset`, `dependabot-config`, `unreadable-file` and `stale-exception` cannot be held: they
always block. The findings of the rule groups have no exception either. For `peers` and `repo-rules` the accepted places
are recorded in their baselines (see [Peer dependencies](rules.md#peer-dependencies) and
[Repo rules](rules.md#repo-rules)); for guardrails see [Guardrails](rules.md#guardrails).

### Catalog entries

A `catalog` + `name` exception without `rule` also covers that package declared with an inline version instead of
`catalog:` in any `package.json`: a package held back from the canon is declared directly, and one reason covers both
symptoms of the same decision. It also keeps an entry that nothing refers to: the `catalog-unused` finding is held, and `sync` does not delete
the entry.

An exception for the rule `catalog-source` names the other catalog (`"default"` stands for `catalog:`, the `catalog` key
and `catalogs.default`): it holds every reference to the package from that catalog and the package's entry in it, but
neither the entry the canon keeps nor an `overrides` entry, which changes the version for the whole graph. `sync` then
leaves the references and the entry where they are and does not add the canon's entry for them. Without `rule`, a
`catalog` + `name` exception also holds the `inline-version` finding of that package:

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

A finding of an `overrides` entry is addressed by its file, so only an exception with `"file": "pnpm-workspace.yaml"` or
`"file": "package.json"` holds it, and it holds the findings of every `overrides` entry in that file, not of one package;
add `"rule": "catalog-source"` to leave the other rules of that file open.

### Narrowing to one rule

The optional key `rule` is the code of a finding, the word before the colon in its line of `check`, for either form of
address. Without `rule` an exception holds every finding at its address; with it, only the findings of that code, so one
workflow file can hold the finding of one rule while the other rules go on checking and fixing it:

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
`file` exception) holds nothing, so the exception turns stale and `check` names the rule in that line. Two exceptions for
one file, one with `rule` and one without, both hold what they cover; the first in the list is the one shown.

### Stale exceptions

`check` prints every finding that an exception holds as `allowed (<reason>): …`, and fails on an exception that no longer
suppresses anything: the canon has moved on, so the exception is deleted, not carried forward silently.

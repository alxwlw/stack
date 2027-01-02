# Your own canon

A canon is a set of config files, CI workflows and pinned versions that a family of repositories shares.
`keepcanon create` writes a repository for your canon. Its `README.md` lists the steps up to the first
consumer. This guide does not repeat them. It explains the choices behind them and covers what comes later.
Everything up to [Connecting repositories](#connecting-repositories) is on the way to the first consumer. Read the
sections after it when you need them.

The examples use the package `@acme/canon`, the command `acme` and the repository `acme/canon`. In file names, `<command>`
stands for your command.

## What you get

- A canon repository of yours. The canon is data in `packages/canon/canon`: files, a manifest, catalogs and settings.
- A command of your own, `acme`, with `init`, `sync` and `check`. The code behind it is the engine,
  `keepcanon`, a dependency of your package.
- A release on a version tag, and a rollout that opens a pull request in every consumer, a repository that takes your
  canon (see the [glossary](../GLOSSARY.md)).

The workflows that do this live in `alxwlw/keepcanon`. Your files call them at `@v1`, a tag that moves with each release of
major 1, so fixes reach you by themselves. It also means you trust that tag: see
[Pinning a commit instead of `@v1`](#pinning-a-commit-instead-of-v1). The commands, the config file and the rules are
described in [Commands and the config file](cli.md), rule groups in [Rule groups](rules.md), workflow inputs in
[Workflows and actions](workflows.md).

## Create the repository

```bash
# a public canon, published to npm
bunx keepcanon create acme-canon --package @acme/canon --command acme --repo acme/canon
# a canon in a private registry, here GitHub Packages
bunx keepcanon create acme-canon --package @acme/canon --command acme --repo acme/canon --registry npm.pkg.github.com
```

The command writes files into a new or empty directory. It installs, commits and sends nothing.

- **Command.** Choose it once. The config file (`.<command>.jsonc`), the workflow files, the branches of the pull requests and
  the names of the secrets (`ACME_…`) come from it. It has at most 24 characters.
- **Public or private.** A public canon goes to npm with provenance, a record of where the package was built. npm
  makes it only for a public repository. A private canon needs `--registry` and a scoped package name; `create` then
  writes `publishConfig.registry`.
- **Scope.** All of `@acme/…` counts as your own: the sync waits for each such dependency of your canon package at the
  exact version written there, or at the version of the canon when the entry is not exact (a range, `workspace:`). For one
  from another repository, write its exact version there or put it into the `dev` catalog, or the sync blocks.
- **Scope of a private canon.** Its registry line in `.npmrc` takes the whole scope. GitHub Packages serves a scope only
  from repositories of the account of that name. `@alxwlw` is refused with `--registry`: a dependency of the engine is on
  npm there.

`schema.json` of your canon package is written by `keepcanon schema` and compared byte for byte in CI: keep it out of
your formatter.

## Try the canon before you publish it

You do not need an npm name, a repository on GitHub or a bot to see what your canon does to a repository. In your
canon, `acme-canon` here, run `proto install` if you use proto, and then `pnpm install`. Put a copy of one of your
repositories next to the canon, a fresh `git clone` for one. You need Node, Bun and pnpm there too. proto picks the
version of a tool by the directory, so what it installed for your canon does not run in the copy: with proto, first give
each of the three a version for the whole machine, the one in the `.prototools` of your canon, with
`proto pin node <version> --to global` and the same for `bun` and `pnpm`. That changes your settings of proto, not the
repository. In the copy, run `proto install node`, `proto install pnpm` and `proto install bun`, in this order: they
install the versions that a file of the copy asks for, in its `.prototools`, `packageManager` or `.nvmrc` for one. Then
run this in the root of the copy:

```bash
node ../acme-canon/packages/canon/src/cli.mjs init --profile node
node ../acme-canon/packages/canon/src/cli.mjs check
```

This runs your canon from its directory: the command starts under Node and hands itself over to Bun. `init` ends with
exit code 0 and writes one file, the config file `.acme.jsonc`. `check` writes nothing. It ends with exit code 1 when
the copy differs from the canon, and prints one line for each difference: a file, or a field such as `packageManager` in
`package.json`. The last line says whether `sync` repairs all of these differences, some of them or none; the others you
repair by hand. Neither `init` nor `check` changes `package.json`.

To read the changes themselves, run `sync` too. Do this in a copy only, because it writes over files:

```bash
node ../acme-canon/packages/canon/src/cli.mjs sync
git status
git diff
```

`git status` lists the new files, and `git diff` shows the changed lines of the others. `sync` installs nothing. Delete
the copy when you are done. To keep it for another try, `git checkout -- .` and `git clean -fd` put it back; they also
delete your own work that is not committed.

This way does not show:

- the install of your package from a registry, with the delay that pnpm puts on fresh versions;
- the workflows on GitHub: the check and the linter on a pull request;
- the pull request that a release opens in a consumer.

## The bot

The pull requests come from a GitHub App of your own. It needs write access to:

| Permission    | What it is used for                              |
| ------------- | ------------------------------------------------ |
| Actions       | the rollout starts `<command>-sync.yml`          |
| Contents      | the sync pushes its branch                       |
| Pull requests | the sync opens the new one and closes older ones |
| Workflows     | the canon ships workflow files                   |

Install the App on the repositories that take your canon. It does not have to be installed on the canon repository: there
the rollout needs only the two [secrets](#secrets) of the bot.

**One account or several.** An App that is not public can be installed only on the account that owns it. If your
repositories live in several organizations, set `public=true` in the link of the README, or make the App public in its
settings later. Then anyone can install it. A rollout still calls only repositories where `<command>-sync.yml` is active.

**Where the key is.** The private key is a secret of the canon repository (for the rollout) and of every consumer
repository (for the sync). Whoever can push a workflow to one of them can read it. With the key they can act as the bot
in every repository it is installed on. Install the bot only where you trust the writers that far. In an organization, an
organization secret can hold the key for many repositories instead of a copy in each; check what your plan allows.

**One bot per canon or a shared one.** Two canons can use one App, but then they share one key, one set of installations
and one rotation. Take one bot per canon unless that is a problem.

## Secrets

| Secret                 | Where                          | What it is                                   |
| ---------------------- | ------------------------------ | -------------------------------------------- |
| `ACME_BOT_APP_ID`      | canon repository and consumers | App ID of the bot                            |
| `ACME_BOT_PRIVATE_KEY` | canon repository and consumers | private key of the bot                       |
| `ACME_REGISTRY_TOKEN`  | consumers of a private canon   | token that reads packages from your registry |
| `ACME_PUBLISH_TOKEN`   | canon, private, not GitHub     | token that publishes to your registry        |

A registry other than GitHub Packages **must** have `ACME_PUBLISH_TOKEN`. Set it before the first tag. Without it the
release sends the GitHub token of the workflow run to that host.

## The first release

**npm.** A release publishes without a token: npm trusts the file name `publish.yml` of your repository. Rename the file
and you set the trust up again. A trust can be added only to a package that exists, so the README publishes a stub by
hand first. Tag the first release within two days: npm drops a trust that no release has used in that time. Every new
package name you add later needs the same steps.

**Private registry.** Nothing to claim. The token of the run or `ACME_PUBLISH_TOKEN` publishes.

A release that failed half way can be run again: versions the registry already has are skipped. The first rollout ends
red with `consumers: 0`: there is no consumer yet. Prereleases (`0.2.0-rc.1`) do not work: npm refuses to publish
one without `--tag`, and the release passes none.

## Connecting repositories

Follow the README. Two points behind its commands:

- For a private canon the scope line goes into the `.npmrc` of the repository and is committed. The token goes into
  `~/.npmrc` of your machine, so that it is not committed.
- `--save-catalog-name=dev` puts the version into the catalog. With a plain range, in a repository with a
  `pnpm-workspace.yaml`, `check` reports `inline-version`, and `sync` does not fix it.

A repository takes part in rollouts when the bot is installed on it and `<command>-sync.yml` is on its default branch. Its
secrets must be set, or the sync run fails.

To regenerate a file after a version change, add a script `acme:post-sync` to the root `package.json` of that
repository. The sync runs it before it commits.

### A delay on fresh versions

pnpm refuses versions that are younger than a delay. `minimumReleaseAge` in `pnpm-workspace.yaml` sets it in minutes, and
pnpm 12, the pnpm of a new canon, has a delay of a day without that setting. Without the setting `pnpm add` of pnpm 12
still takes a young version and writes it into `minimumReleaseAgeExclude` itself. Commit that line: an install from the
lockfile refuses the version without it.

A repository that is still on pnpm 10 and does not set `minimumReleaseAge` gets no line from `pnpm add`. While a release
is less than a day old, first add the three entries that the README of your canon names, and then the canon.

With `minimumReleaseAge` set, `pnpm add` refuses a young version, so a young canon needs the same three entries before
you add it. From then on `acme sync` keeps your own packages (`@acme/…`) in `minimumReleaseAgeExclude`. It does not list
the engine. If the release of the engine your canon uses is younger than the delay you set, either wait, or add these two
entries by hand:

```yaml
minimumReleaseAgeExclude:
  - 'keepcanon'
  - '@alxwlw/repo-rules'
```

## Add a tool of your own

A tool that all your repositories use, such as a linter or a formatter, has four parts in the canon. A catalog is the
list of versions that repositories refer to as `catalog:dev`. The linter of the canon from `create` has all four parts,
so it is the example.

| Part                           | In the linter               | Without it                                         |
| ------------------------------ | --------------------------- | -------------------------------------------------- |
| the tool's config in `files/`  | `files/oxlintrc.json`       | each repository sets its own rules                 |
| a version in the `dev` catalog | `oxlint`                    | each repository takes its own version              |
| a workflow in `files/`         | `files/<command>-lint.yml`  | CI does not run the tool, and neither does `check` |
| a line in `files/agents.md`    | the command before a commit | an agent learns about the tool from a red CI       |

In a canon that `create` wrote, add the parts in this order. `<tool>` stands for the package of your tool.

1. Put the config of the tool into `files/`, and a workflow that runs it. `files/<command>-lint.yml` is a workflow to
   copy: change its name and its last step. A canon created before 1.30.0 does not have it; a new repository from
   `create` in an empty directory does.
2. Add an entry for each new file to the `files` list of `manifest.json`: it says where the file goes in a consumer.
   These are the two entries of the linter:

   ```json
   [
   	{ "src": "files/oxlintrc.json", "dest": ".oxlintrc.json", "appliesTo": ["node"] },
   	{
   		"src": "files/<command>-lint.yml",
   		"dest": ".github/workflows/<command>-lint.yml",
   		"appliesTo": ["node"]
   	}
   ]
   ```

3. Add the tool to the `dev` catalog of `catalogs.json`, at the version you want.
4. In `files/agents.md`, name the command to run before a commit, with its condition, and add the new files to the list
   of canon files.

`check` compares each canon file of a consumer byte for byte. Keep every file of `files/` in the form your formatter
leaves as it is, or exclude their copies in the config of the formatter.

Then run `pnpm exec keepcanon schema` and release the canon, as its README describes for a later release. Each
consumer then does this once, in its sync pull request. `sync` brings a catalog entry only where a `package.json` refers
to it, so the pull request has the new workflow but not the tool. In a repository that does not have the tool yet, that
workflow is red until you do this:

1. Install the tool, set the version of the canon and update the lockfile:

   ```bash
   pnpm add -D --save-catalog-name=dev <tool>
   pnpm exec acme sync
   pnpm install
   ```

   In the root of a pnpm workspace `pnpm add` also takes `-w`.

2. Run the command of the new workflow and fix what it finds.
3. A repository that does not take the tool yet holds its config and its workflow with [exceptions](cli.md#exceptions)
   instead. In the same change delete what `sync` wrote there, or restore your own config: an exception on a file that
   equals the canon is a `stale-exception` finding.

### The linter of a new canon

Since 1.30.0 the canon from `create` ships a linter: `.oxlintrc.json` with the category `correctness` and
`typescript/no-explicit-any` as errors, `oxlint` in the `dev` catalog, and `<command>-lint.yml`, which runs the linter
in each consumer that has `oxlint` installed. So the first rule of the table in [What to write](#what-to-write) is
enforced. The second needs type-aware linting, which that config does not turn on.

The workflow passes `--disable-nested-config`, so a `.oxlintrc.json` in a subdirectory cannot turn a rule off. If the
packages of a monorepo need configs of their own, remove the flag in both places of your canon that name it,
`files/<command>-lint.yml` and `files/agents.md`. An `oxlint-disable` comment still silences a rule, and an
`.eslintignore` file, in the root or in a subdirectory, keeps the files it names from the linter. Both show in the diff
of the pull request.

A canon created earlier has no linter, and `create` does not update what it has written. Add it by [the steps
above](#add-a-tool-of-your-own):

- the files `files/oxlintrc.json` and `files/<command>-lint.yml`, with the two entries shown there;
- `oxlint` in the `dev` catalog of `catalogs.json`;
- in `files/agents.md`, the line on types, the two new files and the linter command with its condition;
- in each consumer, `oxlint` as the `<tool>`, then `pnpm exec oxlint --disable-nested-config`. A repository that does
  not take the linter yet holds `.oxlintrc.json` and `.github/workflows/<command>-lint.yml` with exceptions.

A new repository from `create` in an empty directory shows every file and line named here.

Apart from the linter: since 1.30.0 the canon from `create` also pins `npm`, 11.15.0 or later, in the `.prototools` at
the root of the canon repository, because the `npm trust` command of its README needs that version.

## Instructions for agents

Since 1.29.0. A coding agent learns a canon late: it writes code, and `check` or CI turns red afterwards. An entry of
the manifest with `"strategy": "block"` puts your style and stack into the instruction file of each repository, so that the agent
reads them first. You need both halves. A sentence that no tool checks is only a request, and a rule that the agent has
not read costs a round of fixes.

### The entry and the markers

The canon from `create` has the entry and its text, `files/agents.md`:

```json
{
	"src": "files/agents.md",
	"dest": "AGENTS.md",
	"strategy": "block",
	"satisfiedBy": ["CLAUDE.md"],
	"appliesTo": ["node"]
}
```

A canon created earlier gets them by adding both, after an [update of the engine](#updating-the-engine) to a release
that knows `block`. The next release of the canon then brings the block to the consumers of the profiles in `appliesTo`,
in its rollout pull request. Until then its consumers see no block. The engine update alone adds the code `canon-block`
to the config schema, so run `keepcanon schema` with it.

The text file holds the text alone. `sync` writes it between two markers, named after your command:

```markdown
<!-- BEGIN:acme - written by `acme sync`, edits here are overwritten -->

…the text of files/agents.md…

<!-- END:acme -->
```

A marker is a whole line that starts in the first column. The canon owns what is between the markers, the repository
owns every byte outside them.

- **Which file.** `sync` updates the block in every file of the entry, `dest` and `satisfiedBy`, that holds it. When
  none does, it adds the block at the end of the first that exists and reads as UTF-8, `dest` first. When none of the
  paths exists, it creates `dest` with the block alone. A file with broken markers gets no edit, and while there is one
  `sync` adds the block to no other file.
- **What a repository can move.** The block with its markers, anywhere in the file: `sync` keeps its place.
- **What `sync` restores.** Any change between the markers, and the words after your command in the `BEGIN` line. A
  formatter that rewrites a line of the block turns `check` red, so keep the text in the form your formatter leaves as
  it is.
- **Manifest.** `dest` and `satisfiedBy` end in `.md`, and within a profile no other entry names these paths. The text
  has no marker lines.

| Finding        | When                                                                                        | `sync`             |
| -------------- | ------------------------------------------------------------------------------------------- | ------------------ |
| `file-missing` | none of the paths exists                                                                    | creates `dest`     |
| `file-drift`   | a file of the entry reads as UTF-8 and none has a marker, or a block differs from the canon | writes the block   |
| `canon-block`  | the markers of a file are broken, or paths exist and none of them reads as UTF-8            | leaves it to a fix |

A repository declines the block with an [exception](cli.md#exceptions) on each file that a finding names. Before the
first `sync` brings the block, that is enough. Once the block is in a file, delete it with its markers and add the
exception in one change: next to a fresh block the exception alone is a `stale-exception` finding. Name the file that
`check` reports after the deletion: it is `dest` when that file exists, whichever file held the block.

```jsonc
// .acme.jsonc
"exceptions": [{ "file": "AGENTS.md", "reason": "this repository writes its own instructions" }]
```

Without `rule` it holds all findings of the file, a missing one too.

### What to write

Write statements that a tool can check, and name the rule to yourself before you write the sentence:

| Statement                                               | The rule that catches the deviation |
| ------------------------------------------------------- | ----------------------------------- |
| Do not write `any`                                      | `typescript/no-explicit-any`        |
| Await every promise                                     | `typescript/no-floating-promises`   |
| A package that the canon pins is declared `catalog:dev` | `inline-version`                    |

The first two are rules of oxlint. They catch something only where your canon ships a linter config and the repository
runs the linter in CI, see [The linter of a new canon](#the-linter-of-a-new-canon). The third is a rule of `check`, on
when `rules` in `settings.json` lists it.

- A statement holds in every repository that gets the block. One that does not is written with its condition
  ("where the repository has a formatter, run it") or left out.
- Keep it to 30 lines: every session of an agent in every repository reads them.
- The process of the team (plans, branches, reviews) and the peculiarities of one repository do not belong here. The
  latter go into the rest of its own file.
- The block of `create` names `pnpm exec`, so it applies to `node`. A profile
  [without `package.json`](#repositories-without-packagejson) needs an entry and a text of its own.

### Which agent reads which file

Checked against the documentation of each agent on 2026-12-30:

| Agent          | What it reads in a repository                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| Claude Code    | CLAUDE.md; by default AGENTS.md only without a CLAUDE.md ([memory](https://code.claude.com/docs/en/memory))     |
| Codex          | AGENTS.override.md, else AGENTS.md, one file per directory; other names only as configured ([AGENTS.md][codex]) |
| opencode       | AGENTS.md; CLAUDE.md in a directory that has no AGENTS.md ([rules](https://opencode.ai/docs/rules/))            |
| GitHub Copilot | AGENTS.md, or one CLAUDE.md in the root ([instructions][copilot-repo]), in some features ([support][copilot])   |

[codex]: https://learn.chatgpt.com/docs/agent-configuration/agents-md
[copilot]: https://docs.github.com/en/copilot/reference/custom-instructions-support
[copilot-repo]: https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions

For Copilot it depends on the feature and the editor: Copilot Chat on github.com reads neither file, and Copilot Chat in
VS Code reads AGENTS.md only.

Three traps:

- **Claude Code does not read AGENTS.md when there is a CLAUDE.md** in the working directory or above it (a CLAUDE.md in
  a project's .claude directory and CLAUDE.local.md count too). A CLAUDE.md next to AGENTS.md pulls it in with the line
  `@AGENTS.md`. Where a CLAUDE.md lies above your repositories, say in a directory that holds all your clones, name
  CLAUDE.md in `dest` and AGENTS.md in `satisfiedBy`. A repository that has only AGENTS.md still gets the block there,
  so it needs a CLAUDE.md with that line. The price of that `dest`: a repository with both files and no block yet gets
  it in CLAUDE.md, which Codex and opencode do not read there.
- **Codex reads AGENTS.override.md instead of the AGENTS.md beside it.** A repository with that file does not show Codex
  the block of its AGENTS.md.
- **Codex stops at 32 KiB** of instructions by default, all its files together. In a large file move the block up, so
  that it lies within that.

Claude Code takes HTML comments, and so the markers, out of a CLAUDE.md before the agent sees it. Say in the text itself
whatever the agent has to know about the section, such as that `sync` overwrites it.

## Rollouts

The `rollout` workflow starts `<command>-sync.yml` in the consumers in waves: 4 at a time, 15 minutes apart.
Change that with repository variables of the canon:

```bash
gh variable set ROLLOUT_WAVE_SIZE --body 8 --repo acme/canon
gh variable set ROLLOUT_WAVE_PAUSE_MINUTES --body 5 --repo acme/canon
```

The job stops after 120 minutes. With the defaults that is room for 32 repositories.

The log shows counters only, never repository names. The run is red when a repository was not reached or when there is
none. To send a released version again:

```bash
gh workflow run rollout.yml -f version=v0.2.0 --repo acme/canon
```

Give the name of the tag. The run then waits for the automatic rollout of that release if it is still going. `0.2.0` is
accepted too, but does not wait. A second dispatch updates the open pull request instead of opening another one.

For one repository, give the version without `v`:

```bash
gh workflow run acme-sync.yml -f version=0.2.0 -R acme/app
```

To see which repositories the next rollout would reach, run this in the canon repository on your machine. It needs the
App ID and a key of the bot, dispatches nothing and refuses to run in GitHub Actions, because it prints names:

```bash
STACK_BOT_APP_ID=123456 STACK_BOT_PRIVATE_KEY="$(cat bot.pem)" pnpm exec keepcanon rollout --list
```

The `check`, `<command>-lint.yml` (since 1.30.0), `sync`, private publish and rollout jobs run on `ubuntu-latest`. The
variable `RUNNER_LABEL` moves them to your own runners: set it in each consumer for `check`, the linter and `sync`, and
in the canon repository for publish and rollout. Publishing to npm always runs on a GitHub runner.

### A canon created earlier

Open `.github/workflows/rollout.yml` of your canon. If the `if:` of the `dispatch` job does not check
`github.event.workflow_run.event`, fix it. `create` does not update the files it has already written.

With only the `conclusion` check, the rollout follows every successful run of the workflow named `publish`, whatever
started it. `publish.yml` starts on a version tag, but a pull request, one from a fork too, can change that file and
replace its triggers. The run of the changed file then starts `rollout`, which has the keys of your bot, and `rollout`
takes the version from the branch of that run, a name the author of the pull request chose. GitHub may hold the first run
of a new contributor until a maintainer approves it.

Replace the `if:` line of the job `dispatch` with the one below. The lines above it show where it stands:

```yaml
jobs:
  dispatch:
    # Only a publish started by the push of a tag is a release.
    if: github.event_name == 'workflow_dispatch' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push')
```

## Repositories without `package.json`

A profile is a kind of repository: it decides which files a consumer gets. The canon from `create` has one,
`node`, for repositories with `package.json` and pnpm. For other repositories add a second profile. Here it is called `infra`.

1. In `packages/canon/canon/settings.json` set `"profiles": ["node", "infra"]`.
2. In `manifest.json` add `"infra"` to `appliesTo` of `files/editorconfig`, `files/prototools` and
   `files/<command>-sync.yml`. Keep the Node and pnpm pins in `prototools`: the rules of your canon need them in every profile.
3. Copy `files/<command>-check.yml` to `files/<command>-check-infra.yml`. In the copy add this line under the `with:`
   that is already there:

   ```yaml
   install: false
   ```

4. Add the new file to `manifest.json`, with the same destination:

   ```json
   {
   	"src": "files/<command>-check-infra.yml",
   	"dest": ".github/workflows/<command>-check.yml",
   	"appliesTo": ["infra"]
   }
   ```

5. Run `pnpm exec keepcanon schema`. In `.github/workflows/ci.yml` you can repeat the `init`, `sync` and `check`
   lines for `--profile infra` in an empty directory.
6. Release the canon, as the README describes for a later release: set the new version, commit, push, tag, push the
   tag. Wait until the `publish` workflow is green. Only the released package knows the new profile.

With `install: false` the check does not install anything. It runs your package through `bunx`, at the version given in the input
`version`, `latest` by default. So after a release the check of such a repository can be red until its pull request is
merged. A fixed number in that input is not updated by a release, so leave the default.

To connect such a repository, run this in its root:

```bash
bunx @acme/canon init --profile infra
bunx @acme/canon sync
bunx @acme/canon check
```

`bunx` does not read the `.npmrc` of the repository. For a private canon put both lines into `~/.npmrc` first:

```ini
@acme:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=<token>
```

## Moving your Renovate presets

This applies to a canon that enables the `renovate-preset` rule. A consumer names your preset by address in
its Renovate config. With `"strategy": "create-if-absent"` on the manifest entry of that file, the canon seeds it once and
does not overwrite it; without `strategy` (or with `verbatim`), `sync` writes the file whole. To move the presets to
another repository:

1. Put the preset files in the new repository and tag it.
2. In `packages/canon/canon/settings.json` set `preset` to the new address and list each former address in `moved`, one
   entry per file and tag that a repository may still name:

   ```json
   {
   	"rules": {
   		"renovate-preset": {
   			"preset": "github>acme/renovate//canon.json5#v1",
   			"moved": {
   				"github>acme/canon//renovate/canon.json5#v1": "github>acme/renovate//canon.json5#v1"
   			}
   		}
   	}
   }
   ```

3. If the canon ships a Renovate config, name the new address there too.
4. Keep each file at a former address and make it only forward: `{ extends: ['github>acme/renovate//canon.json5#v1'] }`.
   Move the tag that the former address names to that commit.
5. Release the canon. What happens in each consumer depends on the Renovate config:
   - the repository's own file (seeded once, or the canon ships none): `check` names the former addresses and `sync`
     replaces them in place;
   - a file the canon writes whole: `sync` rewrites it from the canon, so the new address comes from step 3, and there is
     no finding about a former address.

   In both cases the rollout pull request carries the change.

Remove the former files only after every consumer has merged that pull request. A new address cannot itself
be listed as a former one: after a second move, point every former address at the latest one.

## Pinning a commit instead of `@v1`

The key of your bot passes through workflows of `alxwlw/keepcanon` that you call at `@v1`. A moved tag changes what runs with
that key. To decide yourself when it changes, replace `@v1` with a commit SHA. This prints the commit behind `v1`:

```bash
git ls-remote https://github.com/alxwlw/keepcanon 'refs/tags/v1^{}'
```

And this lists every place in your canon repository:

```bash
git grep -n 'alxwlw/keepcanon/.github/.*@v1'
```

They are in `.github/workflows` (`ci.yml`, `publish.yml`, `rollout.yml`) and in `packages/canon/canon/files`
(`<command>-check.yml`, `<command>-lint.yml` since 1.30.0, `<command>-sync.yml`). The second group reaches consumers with your next release.

What the pin does not cover: `check.yml`, `sync.yml`, `gates.yml` and `renovate-post-sync.yml` call the setup action of
`alxwlw/keepcanon` at `@v1` themselves. A canon from `create` calls only `check.yml` and `sync.yml` of these; the other two
concern you if you call them. In `sync.yml` that step runs in the job that holds the token of the bot. The publish and
rollout workflows take their actions and engine from their own commit, so a pin holds all their parts from
`alxwlw/keepcanon`. Actions of others, such as `actions/checkout`, are still called by their tags.

For full control, fork `alxwlw/keepcanon`. The publish and rollout workflows then take their actions and engine from your
fork. In the fork, point the `setup@v1` lines of `check.yml`, `sync.yml`, `gates.yml` and `renovate-post-sync.yml` at a
commit of the fork, and commit that. Then call the workflows and the setup action in your canon repository from the fork,
at that new commit.

With a pin, fixes in these workflows and in the engine code of publish and rollout no longer come by themselves.

## Updating the engine

Your canon pins one exact version of the engine, in two places: `dependencies` of `packages/canon/package.json` and
`devDependencies` of the root `package.json`. Read the
[changelog](https://github.com/alxwlw/keepcanon/blob/main/packages/engine/CHANGELOG.md), set the new version in both, then:

```bash
pnpm install
pnpm exec keepcanon schema
```

Commit the result and release as usual. `keepcanon version` changes the versions of your own packages, never the
engine. Consumers get the new engine with your release. If some of them delay fresh versions, take an engine
release older than their delay.

A canon made before 1.31.0 also has former names to replace: see [The former name](#the-former-name).

## The former name

Before 1.31.0 the engine was the package `@alxwlw/stack-engine` in the repository `alxwlw/stack`. Since 1.31.0 it is the
package `keepcanon` in the repository `alxwlw/keepcanon`. The versions published under the former name stay as they are,
and `alxwlw/stack@v1` stays at 1.30.1. Nothing new is released under the former name.

| Before 1.31.0           | Since 1.31.0                | What it is                       |
| ----------------------- | --------------------------- | -------------------------------- |
| `@alxwlw/stack-engine`  | `keepcanon`                 | the package of the engine        |
| `stack-engine`          | `keepcanon`                 | the command of a canon author    |
| `alxwlw/stack/.github/` | `alxwlw/keepcanon/.github/` | the shared workflows and actions |
| `alxwlw/stack/blob/`    | `alxwlw/keepcanon/blob/`    | the links to the documents       |

`create` does not update what it has written, so replace the names in your canon repository yourself:

- `package.json` of the root and of `packages/canon`: the name of the engine, with the version 1.31.0 or later;
- `bunfig.toml`, if your canon has a `preload` from the engine;
- `packages/canon/src/cli.mjs` (`src/cli.mjs` of the canon package), and any other file that imports from the engine;
- `.github/workflows/`: the `uses:` lines and the commands `stack-engine`;
- `packages/canon/canon/files/` (`canon/files/` of the canon package): the `uses:` lines that reach your consumers;
- `README.md` of your canon: the package `@alxwlw/stack-engine`, the command `stack-engine` and the links to `alxwlw/stack/blob/`;
- `minimumReleaseAgeExclude` of `pnpm-workspace.yaml`, where it names the former package.

This lists the places that are left. The lock file and the changelogs match too: `pnpm install` rewrites the first, and
the second are history.

```bash
git grep -nE 'stack-engine|alxwlw/stack/'
```

Then run `pnpm install` and `pnpm exec keepcanon schema`, and release the canon. The rollout brings the new workflow
files to your consumers. A `uses:` line that a consumer wrote itself, and a `@alxwlw/stack-engine` line in its
`minimumReleaseAgeExclude`, are replaced in that repository by hand. Where you pin a commit instead of `@v1`, take one
of 1.31.0 or later.

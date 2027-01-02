# stack

One style and one stack for every repository your coding agents touch.

Write the versions, lint rules, CI and agent instructions once, in a canon of your own. `sync` puts them into each
repository, `check` turns CI red when a copy drifts, and each release opens a pull request everywhere.

This repository is the tool, made for TypeScript and JavaScript repositories that are on GitHub and use pnpm: see
[what you need](#what-you-need). The versions and rules of the author's own repositories live in
[alxwlw/canon](https://github.com/alxwlw/canon).

## Try it: one minute, no accounts

You only need [Bun](https://bun.sh). Node.js is not needed, but if you have it, `oxlint` needs 20.19 or later in the 20
line, or 22.12 or later. Run the commands in an empty directory: `bun`, and a `node` from a version manager, have to
start there.

A canon is a package with the rules, config files and pinned versions that your repositories share. Create one for a
company called Acme. Then make an empty project `app`, and install into it the canon and the linter `oxlint`:

```bash
bunx @alxwlw/stack-engine create acme-canon --package @acme/canon --command acme --repo acme/canon
mkdir app && cd app && echo '{ "name": "app", "private": true }' > package.json
bun add -d ../acme-canon/packages/canon oxlint
```

```text
…
Next: README.md in …
…
installed @acme/canon@../acme-canon/packages/canon with binaries:
 - acme
```

`create` wrote your canon into `acme-canon`. It is an ordinary directory, and nothing was published. `app` got the
canon from that directory, and with it the command `acme`. Now connect `app` to the canon:

```bash
bunx acme init --profile node
bunx acme check
bunx acme sync
bunx acme check
```

```text
file-missing: AGENTS.md — canon file missing: AGENTS.md
…
file-missing: .oxlintrc.json — canon file missing: .oxlintrc.json
…
7 finding(s). Fix with: acme sync
created AGENTS.md with the canon block
…
canon applied
canon: no drift
```

`init` wrote the config file of `app`, `.acme.jsonc`. `check` changes nothing: it lists how `app` differs from the
canon, and fails. `sync` writes the files, so the second `check` passes. One of them, `AGENTS.md`, is what coding agents
read. It now tells them: "Do not write `any`: take `unknown` and narrow it." Write an `any` anyway:

```bash
echo 'export const parse = (input: any) => input;' > parse.ts
bunx oxlint parse.ts
```

```text
  × typescript(no-explicit-any): Unexpected `any`. Specify a different type.
…
Found 0 warnings and 1 error.
```

The linter rejects it, because the `.oxlintrc.json` of the canon turns that rule on. Someone in a hurry, a person or an
agent, can switch the rule off:

```bash
echo '{ "rules": { "typescript/no-explicit-any": "off" } }' > .oxlintrc.json
bunx oxlint parse.ts
bunx acme check
bunx acme sync
bunx oxlint parse.ts
```

```text
Found 0 warnings and 0 errors.
file-drift: .oxlintrc.json — .oxlintrc.json differs from canon
1 finding(s). Fix with: acme sync
updated .oxlintrc.json
canon applied
  × typescript(no-explicit-any): Unexpected `any`. Specify a different type.
…
Found 0 warnings and 1 error.
```

That fooled the linter, but not `check`: the file no longer matches the canon. `sync` puts the whole file of the canon
back, and the `any` is an error again.

You can delete `acme-canon` and `app` now. A real canon starts with [your own canon](#your-own-canon).

## What you get

Your canon is one npm package. Every repository you connect gets from it:

- **Files.** Config files and CI workflows, the same everywhere. A new canon starts with a few, and you add your own:
  [Files and seeds](docs/cli.md#files-and-seeds).
- **Versions.** Tools such as Node and pnpm are pinned in `.prototools`, shared packages in the
  [catalogs](docs/cli.md#catalogs) of `pnpm-workspace.yaml`.
- **Lint rules.** A new canon ships a config for the linter oxlint and a workflow that runs it in CI:
  [The linter of a new canon](docs/canon-author.md#the-linter-of-a-new-canon).
- **Instructions for coding agents.** A block in AGENTS.md or CLAUDE.md names the rules before the agent writes code:
  [Instructions for agents](docs/canon-author.md#instructions-for-agents).
- **A pull request with every release** of the canon, opened in the repository by a bot of your own:
  [Rollouts](docs/canon-author.md#rollouts).

`sync` overwrites, it does not merge: a file of the canon replaces yours whole, unless the canon marks it as a seed,
which is written once and then belongs to the repository. In AGENTS.md or CLAUDE.md `sync` writes its own block and
leaves the rest alone. In `package.json` and `pnpm-workspace.yaml` it changes single entries, such as `packageManager`.

Run `check` first: it lists what `sync` would change and writes nothing. To keep a file of your own, name it under
[`exceptions`](docs/cli.md#exceptions) in the config file of the repository, with a reason. The reason is required, and
`sync` then leaves the file as it is.

The CI part of all this comes from this repository, as [reusable workflows](docs/workflows.md#reusable-workflows) and
[actions](docs/workflows.md#actions). The workflow files of your canon call them at `@v1`, a tag that moves with each
release; you can [pin a commit](docs/canon-author.md#pinning-a-commit-instead-of-v1) instead.

## What you need

- **GitHub Actions.** The checks, the releases and the sync that opens the pull requests run there. An organization that
  limits which actions and reusable workflows may run has to allow those of `alxwlw/stack` and the ones they call.
- **For your canon:** Node, pnpm and Bun, which [proto](https://moonrepo.dev/proto) installs in the versions the canon
  pins, and the [GitHub CLI](https://cli.github.com). You also create a
  [GitHub App of your own](docs/canon-author.md#the-bot): it is the bot that opens the pull requests. On a minimal
  Linux, such as a container, Node may not start without the system library `libatomic.so.1`. On Debian and Ubuntu the
  package is `libatomic1`.
- **To publish it:** a public canon goes to npm. You need an npm account, and the repository of the canon has to be
  public. A private canon goes to a private registry instead, such as GitHub Packages.
- **For each repository you connect:** a `package.json` and pnpm 10.12.1 or later. Where `package.json` has a
  [`packageManager`](docs/cli.md#packagemanager) field that names pnpm, `sync` sets it to the pnpm version that the
  canon pins. You also need Node and Bun on your machine, because the [command](docs/cli.md#commands) runs on them; CI
  installs its own. With proto, they need a
  [version for the whole machine](docs/canon-author.md#try-the-canon-before-you-publish-it) until the first `sync`
  brings `.prototools` into the repository. Install the App on the repository, and add the ID and the private key of
  the App to the [secrets](docs/canon-author.md#secrets) of that repository.
- **For a repository without `package.json`,** such as one with infrastructure: you
  [add a profile](docs/canon-author.md#repositories-without-packagejson) to the canon. A profile is a kind of
  repository, and it decides which files the repository gets. A new canon has one, `node`, for repositories with a
  `package.json`.

Not supported: CI systems other than GitHub Actions, and npm, yarn or Bun as the package manager of a connected
repository. The demo above installs with Bun so that it needs no other tool. In a connected repository CI installs with
pnpm, and fails where another package manager is used.

## How it differs

This tool keeps files, versions and rules the same in many repositories at once. Every release of the canon opens a pull
request in each of them, and a repository that keeps its own version of a canon file has to give a reason. The tools
below solve problems close to this one, and one of them may suit you better. The table follows their own documentation,
read on 2026-12-31.

| Tool                                                                       | Best at                                                                                                                                                                          | How an update reaches a repository                                                                                                                                                                                           | What happens to a local edit                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [repo-file-sync-action](https://github.com/BetaHuhn/repo-file-sync-action) | Pushing the same files or directories from one repository to many, with almost nothing to set up in the targets                                                                  | The action runs in the source repository and [opens a pull request](https://github.com/BetaHuhn/repo-file-sync-action#-introduction) in each target                                                                          | The next sync pull request replaces it; [`replace: false`](https://github.com/BetaHuhn/repo-file-sync-action#dont-replace-existing-files) keeps a file that is already there                                                                                                                                                 |
| [ruler](https://github.com/intellectronica/ruler)                          | Writing agent rules once for [more than 30 coding agents](https://github.com/intellectronica/ruler#supported-ai-agents), each in its own format, MCP servers and skills included | Within one repository: edit `.ruler/` and run [`ruler apply`](https://github.com/intellectronica/ruler#usage-the-apply-command). Delivery from one repository to others: not found                                           | The next `ruler apply` [overwrites it](https://github.com/intellectronica/ruler#scenario-2-working-with-worktrees), and its documentation suggests a CI check that finds such edits by running the same command. A file that was there before ruler [gets a `.bak` copy](https://github.com/intellectronica/ruler#faq) first |
| [projen](https://github.com/projen/projen)                                 | Defining the whole configuration of a project as typed code and sharing it as a package                                                                                          | Each repository upgrades the package: with `projen upgrade`, or in Node.js projects with [a daily workflow](https://projen.io/docs/project-types/node/#dependency-upgrades) that opens a pull request in the same repository | The CI build [fails](https://github.com/projen/projen#features) when a generated file was changed by hand; the change goes into `.projenrc` instead                                                                                                                                                                          |
| [copier](https://github.com/copier-org/copier)                             | Starting projects in any language from a template and keeping them up to date with it                                                                                            | `copier update` in each project takes the latest version of the template; Renovate [supports it](https://docs.renovatebot.com/modules/manager/copier/) too                                                                   | It stays: the update [applies it again](https://copier.readthedocs.io/en/stable/updating/#how-the-update-works) and marks the conflicts                                                                                                                                                                                      |

"Not found" means that it was not found in the documentation, not that the tool lacks it.

## Your own canon

`stack-engine create` writes the repository of your canon, with its CI, release and rollout:

```bash
bunx @alxwlw/stack-engine create acme-canon --package @acme/canon --command acme --repo acme/canon
```

It only writes files, into a new or empty directory: it installs, commits and sends nothing. For a private canon add
`--registry`, for example `--registry npm.pkg.github.com` for GitHub Packages. Before you publish anything, you can
[try the canon on a copy of a repository](docs/canon-author.md#try-the-canon-before-you-publish-it).

The README it writes lists the steps up to the first release and the first connected repository. The
[author's guide](docs/canon-author.md) explains them and covers what comes later: rollouts, pinning and updates of the
engine.

## Packages

Both have one version number and are released together.

| Package                | What it ships                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@alxwlw/stack-engine` | the engine of `init`, `sync` and `check` ([commands](docs/cli.md), [rule groups](docs/rules.md)), and the command `stack-engine` that creates and releases [a canon](docs/canon-author.md) |
| `@alxwlw/repo-rules`   | whole-repository checks with a shrink-only baseline, [on their own](packages/repo-rules/README.md) or in it                                                                                |

## The canon of the author

| Repository     | What it is                                                          | Go there to                                                   |
| -------------- | ------------------------------------------------------------------- | ------------------------------------------------------------- |
| `alxwlw/stack` | the tool: the engine, shared workflows and actions                  | fix or learn how sync, check and CI work, make your own canon |
| `alxwlw/canon` | the content: versions, rules and files of the author's repositories | bump a version, change a rule or a shared file                |

`@alxwlw/canon`, with its oxlint and TypeScript presets, is the author's canon. It lives in
[alxwlw/canon](https://github.com/alxwlw/canon), and its README is the guide for a repository that adopts it.

## Docs

- [Commands and the config file](docs/cli.md): `init`, `sync`, `check` and the other commands, the config file of a
  repository, files, catalogs, copies of pins, the rules of `check` and exceptions.
- [Rule groups](docs/rules.md): the extra checks a repository switches on, peer dependencies, repo rules and guardrails.
- [Workflows and actions](docs/workflows.md): the inputs, secrets and behaviour of the check, the gates, the sync and its
  rollout, Renovate, and the setup and sidecar actions.
- [Your own canon](docs/canon-author.md): from `stack-engine create` to the first release, rollouts and pinning.
- [Releasing the engine](docs/release.md): how the engine is released and what moves with the tag `v1`.
- [`GLOSSARY.md`](./GLOSSARY.md): the words used here and in the code, such as profile, group, drift and rollout.
- [`@alxwlw/repo-rules`](packages/repo-rules/README.md): the whole-repository checks on their own.
- [`@alxwlw/stack-engine`](packages/engine/README.md): the package of the engine and the other commands of
  `stack-engine`.
- [Decision records](docs/adr): decisions about the engine and the canon, with their reasons.

## Contributing and security

- Fixes are welcome. Issues are open, and no answer time is promised for them: [CONTRIBUTING.md](CONTRIBUTING.md).
- Report a vulnerability privately, not in an issue. The first answer comes within 7 days: [SECURITY.md](SECURITY.md).

## License

MIT — see each package's own `LICENSE`.

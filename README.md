# stack

| Repository     | What it is                                                          | Go there to                                                   |
| -------------- | ------------------------------------------------------------------- | ------------------------------------------------------------- |
| `alxwlw/stack` | the tool: the engine, shared workflows and actions                  | fix or learn how sync, check and CI work, make your own canon |
| `alxwlw/canon` | the content: versions, rules and files of the author's repositories | bump a version, change a rule or a shared file                |

The engine of a toolchain canon, with the shared workflows and actions that keep a family of repositories in line.

## What it is

A canon is a set of config files, CI workflows and pinned versions that several repositories share. This repository
holds what works on a canon:

- the **engine**: a command that seeds a repository with the files of a canon, keeps them in sync and fails CI when a
  copy drifts;
- **reusable workflows** and **actions** that check the repositories, release a canon and open a pull request in every
  repository it serves.

The files, pinned versions and rule settings that the rules of the engine hold a repository to come from a canon package.
The defaults of the inputs `package`, `command` and `config` of the workflows name the author's canon, so another canon
passes its own.

A canon can also carry instructions for coding agents: a block about its stack and style that `sync` keeps in AGENTS.md
or CLAUDE.md, see [Instructions for agents](docs/canon-author.md#instructions-for-agents).

## Packages

Both have one version number and are released together.

| Package                | What it ships                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@alxwlw/stack-engine` | the engine of `init`, `sync` and `check` ([commands](docs/cli.md), [rule groups](docs/rules.md)), and the command `stack-engine` that creates and releases [a canon](docs/canon-author.md) |
| `@alxwlw/repo-rules`   | whole-repository checks with a shrink-only baseline, [on their own](packages/repo-rules/README.md) or in it                                                                                |

## Reusable workflows

Call them as `alxwlw/stack/.github/workflows/<file>@v1`.

| Workflow                     | What it does                                                          | Guide                                                         |
| ---------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------- |
| `check.yml`                  | checks that a repository has not drifted from its canon               | [Check](docs/workflows.md#check)                              |
| `gates.yml`                  | runs lint, format, typecheck and test through moon                    | [Gates](docs/workflows.md#gates)                              |
| `sync.yml`                   | applies a release of the canon and opens a pull request               | [Sync and rollout](docs/workflows.md#sync-and-rollout)        |
| `renovate.yml`               | runs Renovate on a repository under a GitHub App                      | [Renovate](docs/workflows.md#renovate)                        |
| `renovate-post-sync.yml`     | runs the post-sync script on Renovate branches and commits the result | [Post-sync](docs/workflows.md#post-sync-on-renovate-branches) |
| `canon-publish.yml`          | publishes the packages of a canon to npm                              | [The first release](docs/canon-author.md#the-first-release)   |
| `canon-publish-registry.yml` | publishes the packages of a canon to a private registry               | [The first release](docs/canon-author.md#the-first-release)   |
| `canon-rollout.yml`          | starts the sync in every repository of a canon, in waves              | [Rollouts](docs/canon-author.md#rollouts)                     |
| `canon-github-release.yml`   | writes the GitHub Release of a version from the changelogs            | [GitHub Release](docs/workflows.md#github-release)            |

## Actions

Use them as `alxwlw/stack/.github/actions/<name>@v1`.

| Action          | What it does                                                       | Guide                                                       |
| --------------- | ------------------------------------------------------------------ | ----------------------------------------------------------- |
| `setup`         | installs the toolchain of `.prototools` and the dependencies       | [Setup action](docs/workflows.md#setup-action)              |
| `sidecar`       | starts a service container next to a job and removes it afterwards | [Service containers](docs/workflows.md#service-containers)  |
| `canon-publish` | the release steps behind the two publish workflows                 | [The first release](docs/canon-author.md#the-first-release) |

## Your own canon

`stack-engine create` writes a repository for your canon, with its CI, release and rollout:

```bash
bunx @alxwlw/stack-engine create acme-canon --package @acme/canon --command acme --repo acme/canon
```

[Your own canon](docs/canon-author.md) covers what comes after: the bot, the secrets, the first release, rollouts and
pinning.

## The canon of the author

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

The pages of [alxwlw.com/docs/stack](https://alxwlw.com/docs/stack) are built from this README and the other documents
that `push.paths` of [`site-docs.yml`](.github/workflows/site-docs.yml) lists. A push to `main` that changes one of
them rebuilds the site. A pull request that can change the pages (it changes a Markdown file or an image, or deletes
a file) first builds the site with its documents, and a broken link fails the check.

## License

MIT — see each package's own `LICENSE`.

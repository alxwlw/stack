# stack

| Repository     | What it is                                                          | Go there to                                                   |
| -------------- | ------------------------------------------------------------------- | ------------------------------------------------------------- |
| `alxwlw/stack` | the tool: the engine, shared workflows and actions                  | fix or learn how sync, check and CI work, make your own canon |
| `alxwlw/canon` | the content: versions, rules and files of the author's repositories | bump a version, change a rule or a shared file                |

The engine of a toolchain canon, with the shared workflows and actions that keep a family of repositories in line.

## Try it: one minute, no accounts

You only need [Bun](https://bun.sh). Node.js is not needed, but if you have it, `oxlint` needs 20.19 or later in the 20
line, or 22.12 or later. Run the commands in an empty directory.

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

The repository also serves [reusable workflows](docs/workflows.md#reusable-workflows) and
[actions](docs/workflows.md#actions) at `@v1`.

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

## License

MIT — see each package's own `LICENSE`.

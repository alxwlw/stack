# @alxwlw/stack-engine

The engine of a toolchain canon, and `stack-engine`, the command of a canon author. A canon is a package of your own
with the config files, CI workflows and pinned versions that your repositories share.

```bash
bunx @alxwlw/stack-engine create acme-canon --package @acme/canon --command acme --repo acme/canon
```

`create` writes the repository of a new canon: a small canon package, its CI, release and rollout, and a README with the
steps that are left. With `--registry <host>` the canon is private and lives in that npm registry. What a repository that
takes your canon gets:

- the files of the canon: `acme sync` writes them, and `acme check` turns CI red when one drifts;
- the pinned versions of the tools and the shared packages;
- a linter, oxlint with the category `correctness` and `typescript/no-explicit-any`, with a CI workflow of its own;
- instructions for coding agents, a block in AGENTS.md or CLAUDE.md;
- a pull request with every release of your canon.

The [author's guide](https://github.com/alxwlw/stack/blob/main/docs/canon-author.md) covers the bot, the secrets, the
first release, rollouts and pinning. The canon of the author of the engine is a separate package,
[`@alxwlw/canon`](https://www.npmjs.com/package/@alxwlw/canon).

## `stack-engine`: the commands

`create` runs anywhere. The other commands of a canon author run from the root of the canon repository (packages under
`packages/*`): `version <X.Y.Z>`, `sync-version`, `check-tag <tag>`, `publish`, `release-notes <tag>`, `rollout` and
`schema`. A package goes to npm with provenance, or to its `publishConfig.registry` with the token of the npmrc.
`release-notes` prints the text of the GitHub Release of a version from the changelogs. `rollout` dispatches
`<command>-sync.yml`, named after the command of the canon, in every repository of the App installations that has it
active. `schema` writes the JSON schema of the canon's config file next to `canon/`. `stack-engine --help` describes
them.

## The command of a canon

The engine knows mechanisms and holds no value of a canon: the `init`, `sync` and `check` commands, the rules and the
readers are here, while files, versions, profiles and the enabled rules come from a canon package. The command of that
package is one `.mjs` file of three lines, which `create` writes:

```js
#!/usr/bin/env node
import { start } from '@alxwlw/stack-engine/start';

await start(new URL('..', import.meta.url));
```

The argument of `start` is the root of the canon package: the directory with `canon/` and `package.json`.

The command runs on [Bun](https://bun.sh). The package has two public entry points: `@alxwlw/stack-engine/start`
starts Bun from node (or says that Bun is missing) and calls the command, and `@alxwlw/stack-engine` exports `main`,
the command itself, for code that already runs under Bun. The `./internal/*` entry below is not one of them: it
carries no promise. The package has a version row of its own; a canon pins it exactly.

## Internal entry

`@alxwlw/stack-engine/internal/<file>.ts` is the engine's own sources, test helpers included, for the tests of a canon
by the same author as the engine. Nothing there is promised to stay compatible: any release may change or remove it,
so depend on the engine in an exact version. The test helpers run under Bun only. Installed from the registry,
`testkit.ts` takes the repository under test to be the nearest directory with a `pnpm-workspace.yaml` from the one the
tests run in upwards. `testkit-preload.ts` goes into `preload` of `bunfig.toml`: it gives a test run one temporary
root and removes it afterwards.

More: the [commands and the config file](https://github.com/alxwlw/stack/blob/main/docs/cli.md), this
[repository](https://github.com/alxwlw/stack#readme) and the
[decision on the split](https://github.com/alxwlw/stack/blob/main/docs/adr/0002-engine-knows-mechanisms-canon-knows-values.md).

## License

MIT

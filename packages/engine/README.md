# @alxwlw/stack-engine

The engine behind [`@alxwlw/canon`](https://www.npmjs.com/package/@alxwlw/canon): the rules, the readers and the
`init`, `sync` and `check` commands.

**You probably want `@alxwlw/canon`.** It depends on this package and brings the canon the engine works with.
Installing the engine alone gives you no canon, only the command of a canon author.

The engine knows mechanisms and holds no value of a canon. Files, versions, profiles and the enabled rules come
from a canon package, whose command is one `.mjs` file of three lines:

```js
#!/usr/bin/env node
import { start } from '@alxwlw/stack-engine/start';

await start(new URL('..', import.meta.url));
```

The argument of `start` is the root of the canon package: the directory with `canon/` and `package.json`.

The command runs on [Bun](https://bun.sh). The package has two public entry points: `@alxwlw/stack-engine/start`
starts Bun from node (or says that Bun is missing) and calls the command, and `@alxwlw/stack-engine` exports `main`,
the command itself, for code that already runs under Bun. The `./internal/*` entry below is not one of them: it
carries no promise. The package has a
version row of its own; a canon pins it exactly.

## Internal entry

`@alxwlw/stack-engine/internal/<file>.ts` is the engine's own sources, test helpers included, for the tests of a canon
by the same author as the engine. Nothing there is promised to stay compatible: any release may change or remove it,
so depend on the engine in an exact version. The test helpers run under Bun only. Installed from the registry,
`testkit.ts` takes the repository under test to be the nearest directory with a `pnpm-workspace.yaml` from the one the
tests run in upwards. `testkit-preload.ts` goes into `preload` of `bunfig.toml`: it gives a test run one temporary
root and removes it afterwards.

## `stack-engine`: a canon of your own

`create` writes the repository of a new canon: a small canon package, its CI, release and rollout, and a README with the
steps that are left. With `--registry <host>` the canon is private and lives in that npm registry.

```bash
bunx @alxwlw/stack-engine create acme-canon --package @acme/canon --command acme --repo acme/canon
```

The other commands of a canon author run from the root of that repository (packages under `packages/*`):
`version <X.Y.Z>`, `sync-version`, `check-tag <tag>`, `publish`, `rollout` and `schema`. A package goes to npm with
provenance, or to its `publishConfig.registry` with the token of the npmrc. `rollout` dispatches
`<command>-sync.yml`, named after the command of the canon, in every repository of the App installations that has it
active. `schema` writes the JSON schema of the canon's config file next to `canon/`. `stack-engine --help` describes
them.

The [author's guide](https://github.com/alxwlw/stack/blob/main/docs/canon-author.md) covers the bot, the secrets, the
first release, rollouts and pinning.

More: the [commands and the config file](https://github.com/alxwlw/stack/blob/main/docs/cli.md), this
[repository](https://github.com/alxwlw/stack#readme) and the
[decision on the split](https://github.com/alxwlw/stack/blob/main/docs/adr/0002-engine-knows-mechanisms-canon-knows-values.md).

## License

MIT

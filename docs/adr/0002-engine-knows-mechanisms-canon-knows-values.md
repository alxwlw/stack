# Engine knows mechanisms, canon knows values

Status: accepted

## Context

The engine is meant to serve many canons, not only the owner's (the engine-split design spec, the section on why). Before the split the owner's canon lived in the code: profile names, the scope, the Renovate preset, the seeds, the pins. A second canon would have meant a fork of the code.

## Decision

The engine (`@alxwlw/stack-engine`, `packages/engine`) knows mechanisms: the tables of rules and rule groups under tsc, the readers, the command function, the process wrapper (`main`) and the node entry (`start`), kept so by the guards in `tests/engine-guards.test.ts`. It holds no value of a canon.

The canon knows values: the names of profiles, of the settings file and of the command, the patterns of its own packages, the enabled rules and the groups it offers, the deprecated group names, the address of the Renovate preset, the checks of the seeds, the texts of the sync-PR, the pins, the files, the catalogs and the bundles.

The canon picks rules by name; the order of findings is set by the engine's table. A typo in the settings is an error of the canon package at read time. The tests of the engine run on stand-in canons. Own packages are read one level deep, so the canon package holds the engine and `@alxwlw/repo-rules` as direct dependencies at an exact version.

The tests are split so that the owner's canon can move to a repository of its own:

- The canon: `packages/stack/src/owner-*`, with its helpers `testkit-owner*.ts`. It imports its siblings, `@alxwlw/*`, `node:*`, `bun:test` and its own dependencies, and opens no workflow, action or `docs/` file of this repository by name, and no product package by path: the engine it reads as an installed package, by its npm name. Its manifest gate reads the `package.json` of every package to pick its own. One check, in `owner-dogfood.test.ts`, walks the repository for drifted copies of pins as `stack check` does, so it sees whatever workflows are there. Of the root files the canon reads, `renovate/` and `fixtures/` leave with it. It gets its own `README.md`, `renovate.json5`, `.oxfmtrc.jsonc`, `.prototools`, `package.json`, `pnpm-workspace.yaml` and `.moon/proto-plugins/`, because this repository keeps these. Its guards keep the entry `cli.mjs`, the number of end-to-end runs (none in `tests/cross-*`, which `tests/cross-cli-launches.test.ts` keeps) and the layout of `src/`.
- The product: the packages `engine` and `repo-rules`, and `tests/`. It imports no canon package and opens no Renovate preset, fixture or file of a canon package by name; a test may say the npm name of one. Checks that go over the whole repository do reach those files: `tests/layout.test.ts` for its first rule, the manifest gate (`packageSides`, every `package.json`), and the engine's `repo-walk` and `testkit-preload` tests. Its guards keep the engine free of the owner's names (`tests/engine-guards.test.ts`).
- A comparison of both: `tests/cross-*`. These files are deleted or rewritten when the canon moves.

`tests/layout.test.ts` keeps three rules, each with its own scope. The `src/` of a package with a `canon/` directory takes the engine by its npm name and names no path into the product. The files of `tests/` outside `cross-*` import nothing of the canon and name no path into it. The sources of `engine` and `repo-rules` do not import `tests/`. It reads text and imports only; its header says what it does not see.

Inside `packages/engine/src` the canon is kept out by `tests/engine-guards.test.ts`, not by these rules: no file names a path to `packages/stack` or leaves `src/` by a relative import, the tests and test helpers name no `fixtures` and no `canonDir`, and neither they nor the sources carry the owner's names, outside the fragments that guard lists. It watches the `stack` package: a path to a preset package or to `renovate/` is not checked there. Nothing keeps `packages/repo-rules/src` from reading the canon.

Two sets of tests are outside these rules: the tests of the preset packages (`packages/oxlint-config`, `packages/tsconfig`), which move with their packages, and those of `scripts/`, the tooling of this repository.

## Consequences

- The engine version rises also when only the owner's canon changed (lockstep, until part 3).
- The first release of a new package name is a manual step of the owner (`docs/release.md`).
- The name of the engine is a working one (part 5).
- A canon of someone else brings its own canon package and no rule code. `stack-engine create` writes that package and
  its repository; [the author's guide](../canon-author.md) covers what comes after.

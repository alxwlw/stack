# Engine knows mechanisms, canon knows values

Status: accepted

## Context

The engine is meant to serve many canons, not only the owner's (the engine-split design spec, the section on why). Before the split the owner's canon lived in the code: profile names, the scope, the Renovate preset, the seeds, the pins. A second canon would have meant a fork of the code.

## Decision

The engine (`@alxwlw/stack-engine`, `packages/engine`) knows mechanisms: the tables of rules and rule groups under tsc, the readers, the command function, the process wrapper (`main`) and the node entry (`start`), kept so by the guards in `tests/engine-guards.test.ts`. It holds no value of a canon.

The canon knows values: the names of profiles, of the settings file and of the command, the patterns of its own packages, the enabled rules and the groups it offers, the deprecated group names, the address of the Renovate preset, the checks of the seeds, the texts of the sync-PR, the pins, the files, the catalogs and the bundles.

The canon picks rules by name; the order of findings is set by the engine's table. A typo in the settings is an error of the canon package at read time. The tests of the engine run on stand-in canons. Own packages are read one level deep, so the canon package holds the engine and `@alxwlw/repo-rules` as direct dependencies at an exact version.

The tests are split so that the owner's canon can move to a repository of its own:

- The canon: `packages/stack/src/owner-*`, with its helpers `testkit-owner*.ts`. It imports its siblings, `@alxwlw/*`, `node:*`, `bun:test` and its own dependencies. It reads no workflow, action, `docs/` file or product package of this repository; the root files it does read (`README.md`, `renovate/`, `fixtures/`, the root configs) move with it. Its guards keep the entry `cli.mjs`, the number of end-to-end runs (none in `tests/cross-*`, which `tests/cross-cli-launches.test.ts` keeps) and the layout of `src/`.
- The product: the packages `engine` and `repo-rules`, and `tests/`. It neither imports nor reads the canon packages, the Renovate presets or the fixtures; a test may say the npm name of a canon package. Its guards keep the engine free of the owner's names (`tests/engine-guards.test.ts`).
- A comparison of both: `tests/cross-*`. These files are deleted or rewritten when the canon moves.

`tests/layout.test.ts` keeps three rules: the canon reads nothing of the product, the product does not read the canon, and the product packages do not import `tests/`. It reads text and imports only; its header says what it does not see.

Two sets of tests are outside these rules: the tests of the preset packages (`packages/oxlint-config`, `packages/tsconfig`), which move with their packages, and those of `scripts/`, the tooling of this repository.

## Consequences

- The engine version rises also when only the owner's canon changed (lockstep, until part 3).
- The first release of a new package name is a manual step of the owner (`docs/release.md`).
- The name of the engine is a working one (part 5).
- A canon of someone else brings its own canon package and no rule code. `stack-engine create` writes that package and
  its repository; [the author's guide](../canon-author.md) covers what comes after.

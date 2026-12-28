# Engine knows mechanisms, canon knows values

Status: accepted

## Context

The engine is meant to serve many canons, not only the owner's (the engine-split design spec, the section on why). Before the split the owner's canon lived in the code: profile names, the scope, the Renovate preset, the seeds, the pins. A second canon would have meant a fork of the code.

## Decision

The engine (`@alxwlw/stack-engine`, `packages/engine`) knows mechanisms: the tables of rules and rule groups under tsc, the readers, the command function, the process wrapper (`main`) and the node entry (`start`), kept so by the guards in `tests/engine-guards.test.ts`. It holds no value of a canon.

The canon knows values: the names of profiles, of the settings file and of the command, the patterns of its own packages, the enabled rules and the groups it offers, the deprecated group names, the address of the Renovate preset, the checks of the seeds, the texts of the sync-PR, the pins, the files, the catalogs and the bundles.

The canon picks rules by name; the order of findings is set by the engine's table. A typo in the settings is an error of the canon package at read time. The tests of the engine run on stand-in canons. Own packages are read one level deep, so the canon package holds the engine and `@alxwlw/repo-rules` as direct dependencies at an exact version.

The tests were split so that the owner's canon could move to a repository of its own, and since 1.29.0 it lives in `alxwlw/canon`. The boundary is between two repositories:

- The canon, `alxwlw/canon`: the canon package, the preset packages, the Renovate presets, the fixtures and their tests. It takes the engine as an installed package, by its npm name, and reads the workflows and actions of this repository at `v1` in its call tests.
- The product, this repository: the packages `engine` and `repo-rules`, and `tests/`. It imports no canon package; a test may say the npm name of one. The files in `renovate/` only forward the former preset addresses to `alxwlw/canon`. Its guards keep the engine free of the owner's names (`tests/engine-guards.test.ts`).
- The contract between them: a CI job here runs the call tests of the canon at `v1` against each pull request, and `docs/release.md` has all its tests run before `v1` moves.

`tests/layout.test.ts` keeps the product from reading a canon: the files of `tests/` and `scripts/` import nothing of one and name no path into it, no package of this repository has a `canon/` directory of its own, and the sources of `engine` and `repo-rules` do not import `tests/`. It reads text and imports only; its header says what it does not see.

Inside `packages/engine/src` the canon is kept out by `tests/engine-guards.test.ts`, not by these rules: no file leaves `src/` by a relative import, the tests and test helpers name no `fixtures` and no `canonDir`, and neither they nor the sources carry the owner's names, outside the fragments that guard lists. Nothing keeps `packages/repo-rules/src` from reading a canon.

## Consequences

- The engine has a version row of its own: a release of the owner's canon does not raise it.
- The first release of a new package name is a manual step of the owner (`docs/release.md`).
- The name of the engine is a working one (part 5).
- A canon of someone else brings its own canon package and no rule code. `stack-engine create` writes that package and
  its repository; [the author's guide](../canon-author.md) covers what comes after.

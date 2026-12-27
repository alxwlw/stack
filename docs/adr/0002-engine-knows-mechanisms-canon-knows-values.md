# Engine knows mechanisms, canon knows values

Status: accepted

## Context

The engine is meant to serve many canons, not only the owner's (the engine-split design spec, the section on why). Before the split the owner's canon lived in the code: profile names, the scope, the Renovate preset, the seeds, the pins. A second canon would have meant a fork of the code.

## Decision

The engine (`@alxwlw/stack-engine`, `packages/engine`) knows mechanisms: the tables of rules and rule groups under tsc, the readers, the command function, the process wrapper (`main`) and the node entry (`start`), kept so by the guards in `packages/stack/src/owner-guards.test.ts`. It holds no value of a canon.

The canon knows values: the names of profiles, of the settings file and of the command, the patterns of its own packages, the enabled rules and the groups it offers, the deprecated group names, the address of the Renovate preset, the checks of the seeds, the texts of the sync-PR, the pins, the files, the catalogs and the bundles.

The canon picks rules by name; the order of findings is set by the engine's table. A typo in the settings is an error of the canon package at read time. The tests of the engine run on stand-in canons; the tests of the canon live in the canon package. Own packages are read one level deep, so the canon package holds the engine and `@alxwlw/repo-rules` as direct dependencies at an exact version.

## Consequences

- The engine version rises also when only the owner's canon changed (lockstep, until part 3).
- The first release of a new package name is a manual step of the owner (`docs/release.md`).
- The name of the engine is a working one (part 5).
- A canon of someone else brings its own canon package and no rule code. `stack-engine create` writes that package and
  its repository; [the author's guide](../canon-author.md) covers what comes after.

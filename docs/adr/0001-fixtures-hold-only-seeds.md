# Fixtures hold only seeds

Status: accepted

Applies to `alxwlw/canon` since 1.29.0: the fixtures live there.

## Context

Each `fixtures/<profile>/` is a stand-in consumer for the tests. It used to hold a full copy of what a consumer gets after a sync: across the three fixtures 61 of 70 files were byte-for-byte copies of `packages/stack/canon/files/*`, plus the pnpm catalogs. So every change to a canon file had to be repeated by hand in the fixtures. Up to 2026-10-10 that happened 34 times in 7 commits (files under `fixtures/` touched per commit: `bf7ff95` 6, `8a4e6a5` 8, `65effe5` 4, `56a343e` 6, `8a8a4bf` 6, `be11a18` 3, `91fc3c3` 1), and afterwards once more (`14bb474`, the pnpm pin in three `.prototools`). Releases refreshed the catalogs in the fixtures through a script, `resyncFixtures`, which applied only the catalog plan with its own loop and so ignored the exceptions a fixture declares: it could write what a real `stack sync` would hold back. Renovate moved the pins in `fixtures/**` itself, through the `canon pins` group.

## Decision

A fixture is a seed: only what a consumer writes itself (typically `.stack.jsonc`, a `package.json` and a workspace file without catalogs; `fixtures/infra` has only `.stack.jsonc` and a `README.md`). A test that needs the full consumer copies the seed and runs `syncRepo`, the code `stack sync` runs (`syncedFixture` in `packages/stack/src/owner-selftest.test.ts`). The old resyncFixtures function is deleted and Renovate ignores `fixtures/**`.

A separate snapshot of "what a consumer receives" is not kept: the diff of a pull request that changes `packages/stack/canon/files/*` or `canon/catalogs.json` already is that snapshot.

## Consequences

- Changing a canon file no longer touches `fixtures/`. What still moves with the canon is the root copies that the dogfood tests hold equal to it (`.oxfmtrc.jsonc`, the `.prototools` pins, `packageManager`; `packages/stack/src/owner-dogfood.test.ts`).
- Two guards in `owner-selftest.test.ts` keep the seeds seeds: no fixture file may equal any canon file in content (a copy under another name is caught too) and no fixture may carry catalogs; and the fixtures together must receive every file of every file group (as `loadCanon` returns it for each fixture's profile and `with`) and enable every catalog group in a fixture that has a `pnpm-workspace.yaml`, so a new group cannot ship untested.
- Rule groups are not enabled in fixtures (a lockfile or tool binaries are not seeds). Their guard is the table of samples in `packages/engine/src/rule-group-samples.test.ts`, keyed by `RULE_GROUPS` under tsc: every rule group runs through `checkRepo` with a fake port, and a group name without a sample or without an entry in `RULE_GROUP_MODULES` does not compile.
- The fixtures no longer show a consumer's final state on their own; reading it takes running the sync, which is what the tests do.

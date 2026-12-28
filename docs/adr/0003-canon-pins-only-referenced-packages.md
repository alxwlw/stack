# The canon pins only referenced packages

Status: accepted

## Context

The canon wrote the whole `dev` catalog into every consumer, and the whole `libs` catalog into every consumer that enabled the group. Entries that nothing refers to are what the `catalog` rule of knip reports, and they could not be removed, because `stack check` then answered `catalog-missing`; so the rule stayed off. On fresh copies of the consumers, all those with a pnpm workspace carried unused `dev` entries, from 1 to 10 each. Meanwhile common web packages were pinned by each repository on its own, and when the canon took one over, the references to the old catalog were rewritten by hand.

## Decision

A catalog entry of the canon is required and written only while a `catalog:<name>` reference to it exists. `sync` deletes the others (`catalog-unused`), except one that an exception holds or that sits under a YAML anchor or alias or is not a one-line value, and none while a `package.json` does not parse. It moves a canon package from a catalog of the repository to the canon's only within the same major, and under the further conditions the README of `alxwlw/canon` lists. Entries the canon does not know are left alone.

Rejected:

- **Thematic groups instead of `libs`.** Unused entries would stay in `dev` and inside each theme, and every `catalog:libs` reference would have to be rewritten.
- **The catalogPrune setting of pnpm instead of our own change.** It deletes the repository's own entries too, needs a setting in every consumer and cleans only at install time; `check` would know nothing about it.
- **No longer requiring an unused entry, but not deleting it either.** Every repository would be cleaned by hand.
- **Moving inline versions, or moving across majors.** An inline version can be intentional, and a new major is the repository's decision.

## Consequences

- A canon package that a repository starts to take needs `stack sync` after the reference is written and before `pnpm install`: the reference alone adds no entry.
- A new canon package costs nothing to consumers that name it in no `package.json`, catalog or `overrides`, so the catalogs can grow without filling every workspace file.
- Whether an entry is needed is read from the `package.json` files and `overrides`; while a `package.json` does not parse, no catalog entry is deleted or moved.

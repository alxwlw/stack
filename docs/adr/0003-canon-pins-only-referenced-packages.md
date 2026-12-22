# The canon pins only referenced packages

Status: accepted

## Context

The canon wrote the whole `dev` catalog into every consumer, and the whole `libs` catalog into every consumer that enabled the group. Entries that nothing refers to are what the `catalog` rule of knip reports, and they could not be removed, because `stack check` then answered `catalog-missing`; so the rule stayed off. On fresh copies of the consumers, all those with a pnpm workspace carried unused `dev` entries, from 1 to 10 each. Meanwhile common web packages were pinned by each repository on its own, and when the canon took one over, the references to the old catalog were rewritten by hand.

## Decision

A catalog entry of the canon is required, written and kept only while a `catalog:<name>` reference to it exists. `sync` deletes the others (`catalog-unused`), and moves a canon package from a catalog of the repository to the canon's when the major is the same. Entries the canon does not know are left alone.

Rejected:

- **Thematic groups instead of `libs`.** Unused entries would stay in `dev` and inside each theme, and every `catalog:libs` reference would have to be rewritten.
- **The catalogPrune setting of pnpm instead of our own change.** It deletes the repository's own entries too, needs a setting in every consumer and cleans only at install time; `check` would know nothing about it.
- **No longer requiring an unused entry, but not deleting it either.** Every repository would be cleaned by hand.
- **Moving inline versions, or moving across majors.** An inline version can be intentional, and a new major is the repository's decision.

## Consequences

- A package new to a repository needs `stack sync` before `pnpm install`: until the reference is written, the catalog has no entry for it.
- A new canon package costs nothing to consumers that do not refer to it, so the catalogs can grow without filling every workspace file.
- Whether an entry is needed is read from the `package.json` files and `overrides`; while one of them does not parse, nothing is deleted or moved.

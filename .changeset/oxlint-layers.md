---
'@alxwlw/oxlint-config': minor
'@alxwlw/stack': minor
'@alxwlw/stack-engine': minor
---

`@alxwlw/oxlint-config` has a new entry point for `oxlint.config.{ts,mts}`: every preset (`base`, `node`, `nest`,
`react`, `next`, `library`) as an object, read from the same `.jsonc` files, and two layers to spread into
`overrides`. `reactLayer` is what `react` adds to `base`; `outOfProgramLayer` is the `base` override for files
outside the tsc programs. See
[Rule layers](https://github.com/alxwlw/stack/blob/main/packages/oxlint-config/README.md#rule-layers).

`reactLayer` turns `react/refs` and `react/set-state-in-effect` off, as the `react` preset does, although oxlint
enables both together with the `react` plugin. A repository whose own override enables that plugin has them on today and
loses them when it switches to the layer, unless its override writes `error` for both. With
`--report-unused-disable-directives` the disable comments for these rules then show up as unused.

`stack` accepts `oxlint.config.{ts,mts}` in place of the seeded `.oxlintrc.json`: `sync` does not add the JSON file
next to it, and `check` reports `canon-not-extended` when the file does not import `@alxwlw/oxlint-config`. `check`
now reads .oxlintrc.jsonc the same way. oxlint refuses a JSON and a TypeScript config in one directory, so delete
the seeded `.oxlintrc.json` when you write the TypeScript one.

The `lint` task of the `moon-tasks` group now hashes the oxlint config under any of its four names, at the
repository root and in the project directory, so an edit of a nested config no longer returns a cached result.
`sync` rewrites the oxlint tasks file of the group.

For the author of a canon: the engine has a new seed kind, `module-import`, and a key of `seeds` may now name a path
from the `satisfiedBy` list of a canon file.

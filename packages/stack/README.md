# @alxwlw/stack

One toolchain canon for a family of repositories, kept in sync by a small CLI instead of copied by hand:
lint and format config, `tsconfig` presets, CI workflows, moon tasks and pinned dependency versions.

`stack sync` writes the canon into a repository, `stack check` fails CI when the repository drifts from it.
The canon is opinionated: pnpm workspaces, moon, proto, TypeScript 7, oxlint and oxfmt.

## Quick start

```bash
pnpm add -D @alxwlw/stack
npx stack init --profile node   # writes .stack.jsonc
npx stack sync                  # seeds and updates the canon's files and catalogs
npx stack check                 # run this one in CI
```

The CLI needs [Bun](https://bun.sh) on `PATH`; without it the command says so and exits with code 2. Run from
`node_modules/.bin` (`pnpm exec`, `npx`), it also needs node. `bunx` needs only Bun when `PATH` has no `node` or a
working one: a `node` shim with no version to resolve fails `bunx` too.

A profile says what kind of repository it is: `node`, `contracts` or `infra`. Opt-in groups add more through
`with` in `.stack.jsonc`, such as `moon-tasks`, `peers`, `repo-rules`, `guardrails`, `deploy`, `healthcheck` or
`renovate-post-sync`. A file or a version a
repository has to keep different is held by an exception with its reason.

## Documentation

- [Full guide](https://github.com/alxwlw/stack#readme): profiles, groups, exceptions, CI and the rollout of a
  new version.
- [Your own canon](https://github.com/alxwlw/stack/blob/main/docs/canon-author.md): the same tools with your files
  and your command.
- [Site](https://alxwlw.com/docs/stack): the same documents as pages.

## Related packages

- [`@alxwlw/oxlint-config`](https://www.npmjs.com/package/@alxwlw/oxlint-config): the oxlint presets, also
  usable on their own.
- [`@alxwlw/tsconfig`](https://www.npmjs.com/package/@alxwlw/tsconfig): the `tsconfig` presets, also usable on
  their own.
- [`@alxwlw/repo-rules`](https://www.npmjs.com/package/@alxwlw/repo-rules): whole-repository rules with a
  shrink-only baseline.

## License

MIT

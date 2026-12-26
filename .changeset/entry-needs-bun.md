---
'@alxwlw/stack': minor
---

The command entry is now a node script, `src/cli.mjs`, that starts Bun. Without Bun on `PATH` the command prints
one line saying so and exits with code 2, where the shell used to fail with "command not found". The engine gains
the entry point `@alxwlw/stack-engine/start` for canon packages. `pnpm install` updates `node_modules/.bin/stack`
to the new file. Run from `node_modules/.bin` (`pnpm exec`, `npx`), the command now needs both node and Bun on
`PATH`; `bunx` needs only Bun.

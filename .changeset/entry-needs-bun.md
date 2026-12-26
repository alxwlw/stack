---
'@alxwlw/stack': minor
---

The command entry is now a node script, `src/cli.mjs`, that starts Bun. Without Bun on `PATH` the command prints
one line saying so and exits with code 2, where the shell used to fail with "command not found". The engine gains
the entry point `@alxwlw/stack-engine/start` for canon packages. `pnpm install` updates `node_modules/.bin/stack`
to the new file. Run from `node_modules/.bin` (`pnpm exec`, `npx`), the command now needs both node and Bun on
`PATH`. `bunx` needs only Bun when `PATH` has no `node` or a working one: a `node` shim with no version to resolve
fails `bunx` too.

Signals are handled by the node process now: `nohup stack …` no longer survives SIGHUP, and SIGKILL on the node
process leaves Bun running. Under a proto `node` shim, Bun does not inherit the node version the shim pinned
(`PROTO_NODE_VERSION`, whether set by the shim or by hand).

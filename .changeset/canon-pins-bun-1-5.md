---
'@alxwlw/stack': patch
---

Canon pins move: bun 1.5.0 and `@types/bun` 1.5.0, hadolint 2.17.0, knip 6.57.0, the Nest packages 12.7.3, react-router 8.5.5, `@tanstack/react-query` 5.108.8. In `@types/bun` 1.5.0 `exitCode` of `Bun.spawnSync` is `number | null` (`null` when a signal ended the process), so code that passes it on as a `number` stops type-checking.

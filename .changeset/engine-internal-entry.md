---
'@alxwlw/stack-engine': minor
'@alxwlw/repo-rules': patch
---

The engine ships its sources and test helpers under `./internal/*` for the tests of a canon of the same author; nothing there is promised, so pin the engine to an exact version. `@alxwlw/stack-engine/start` now has a type declaration, so a canon can type-check its `cli.mjs`. `@alxwlw/repo-rules` declares the types of its entry for the same reason.

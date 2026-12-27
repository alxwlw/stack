---
'@alxwlw/stack': minor
---

The reusable workflows `check.yml` and `sync.yml` serve another canon. Both take `package` (the canon package `bunx` runs) and `registry-scope` (the scope of that package in a private registry); `check.yml` also takes `command` and `config`. The defaults are `@alxwlw/stack`, `stack` and `.stack.jsonc`, so callers need no change.

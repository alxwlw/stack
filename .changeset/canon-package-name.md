---
'@alxwlw/stack-engine': patch
---

The author's canon package is now `@alxwlw/canon`, and the package page of the engine names it. The `package` input of the shared workflows `check.yml` and `sync.yml` at `v1` defaults to `@alxwlw/canon`. A caller that passes `package` changes nothing. A caller that leaves it out and runs a version of the author's canon older than 1.30.0 passes `package: '@alxwlw/stack'` itself: those versions are not published under the new name.

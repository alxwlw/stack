---
'@alxwlw/stack': minor
---

Catalog `dev` gains `playwright`, at the version of `@playwright/test`; the canon moves the two together. `stack sync` writes the entry for a repository that refers to it as `catalog:dev`, and moves `playwright` there from another catalog of the same major (see the note on catalogs for when a move is left to you). An inline version is not touched: in `dependencies` or `devDependencies` it gets `inline-version`, so declare `playwright` as `catalog:dev` in the sync PR. A `playwright` left outside `catalog:dev` next to `"@playwright/test": "catalog:dev"` can fall behind at the next canon bump: the lockfile then holds two versions of Playwright, and the Playwright test runner can fail to find the tests.

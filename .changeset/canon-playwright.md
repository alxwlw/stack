---
'@alxwlw/stack': minor
---

Catalog `dev` gains `playwright`, at the version of `@playwright/test`; the canon moves the two together. `stack sync` writes the entry. A repository that takes `playwright` from another catalog gets a `catalog-source` finding, and one that declares it with an inline version gets `inline-version`. `sync` fixes neither: in the sync PR, declare `playwright` as `catalog:dev` and delete the entry of any other catalog. Left apart, the next canon bump of `@playwright/test` puts two versions of Playwright into the lockfile, and the Playwright test runner can then fail to find the tests.

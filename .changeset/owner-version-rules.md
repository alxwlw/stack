---
'@alxwlw/stack': minor
---

The canon now turns on four rules that the engine already had: `release-age` (`minimumReleaseAge` of at least 1440 minutes), `catalog-source`, `action-input-pin` (foundry, in the `version` input of `foundry-rs/foundry-toolchain`) and the `toolchain-pin` parameters (`latest`, the moon pin in `@moonrepo/cli` and in the `moonrepo.dev/install/moon.sh` installer, the uv pin in the `version` input of `astral-sh/setup-uv`, the tag of the `mcr.microsoft.com/playwright` image behind `@playwright/test` of catalog `dev`).
`stack sync` rewrites these by itself: a missing `minimumReleaseAge` is written as 1440, the copies of the moon, uv and bun pins, the Playwright image tag and the foundry version are replaced in place.
These are left to you, and `check` reports them: a `foundry-rs/foundry-toolchain` step without the `version` input, a `minimumReleaseAge` below 1440, a package of the canon declared from a catalog other than the canon's (`catalog:legacy` instead of `catalog:dev`, a `package.json` reference, an entry of another catalog, or an `overrides` entry), and a foundry `version` that is an expression (`${{ … }}`) or sits under a YAML anchor. A place that cannot follow the canon is held by an exception: `{ "file": …, "rule": …, "reason": … }`, and for a catalog entry `{ "catalog": …, "name": …, "rule": …, "reason": … }`.
An explicit `minimumReleaseAge` turns on the strict mode of pnpm: a package younger than a day is installed only when `minimumReleaseAgeExclude` names it.

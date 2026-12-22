# @alxwlw/stack

## 1.23.1

### Patch Changes

- e0b5fcb: The canon's foundry pin moves to 1.11.0: `stack sync` rewrites the `version` input of every `foundry-rs/foundry-toolchain` step to `v1.11.0`, and `stack check` reports a step still on `v1.10.1` until then.
- 2badf62: `stack sync` keeps the version that `pnpm-lock.yaml` still holds in the `minimumReleaseAgeExclude` entry of each of the canon's own packages, next to the new one (`<name>@<locked> || <version>`). Before, the entry named the new version alone, and with an active `minimumReleaseAge` the `pnpm install` after `sync` failed with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` when the previous release was younger than the age: a second release within a day opened no sync PR.
- Updated dependencies [2badf62]
  - @alxwlw/stack-engine@1.23.1
  - @alxwlw/repo-rules@1.23.1

## 1.23.0

### Minor Changes

- b5bbb6a: A new report-only rule `catalog-source` (no parameters) finds a canon package that a repository takes from a catalog other than the one the canon keeps it in: a `catalog:` reference in `dependencies` or `devDependencies` that points elsewhere, an entry for the package in such a catalog of `pnpm-workspace.yaml`, and an `overrides` entry of `pnpm-workspace.yaml` or `pnpm.overrides` of the root `package.json` that is not `catalog:<the canon's catalog of that package>`, the canon version, `workspace:…` or `$<same name>` resolving to one of those through the root `package.json`. `sync` changes nothing for it, and a canon that does not list the rule gets no findings. An exception `{ catalog, name }` names the other catalog (`default` for `catalog:`) and holds the references and the entry there, not the drift of the canon's own entry nor an `overrides` entry, which is held by an exception on its file. The exceptions schema of `@alxwlw/stack` names the new rule.
- 8283d60: An exception in the consumer's settings file can be narrowed to one rule with the new optional key `rule`, the code of a finding (the word before the colon in a line of `check`), for both forms of address. Without it an exception holds every finding at its address, as before. A narrowed exception holds only the findings of that code, so one workflow file can keep the finding of one rule while the other rules still check and fix it. With a narrowed exception the pin copies follow the repo's own toolchain file, and an image tag is left alone for a held catalog entry, only when the code fits the state of that file or entry (`file-drift` or `file-missing`, `catalog-drift` or `catalog-missing`). A `rule` that is not a code an exception can hold is a configuration error (exit code 2); a narrowed exception that covers nothing is reported as stale with the rule named. The generated JSON schema gets the same key.
- 2543548: The canon now turns on four rules that the engine already had: `release-age` (`minimumReleaseAge` of at least 1440 minutes), `catalog-source`, `action-input-pin` (foundry, in the `version` input of `foundry-rs/foundry-toolchain`) and the `toolchain-pin` parameters (`latest`, the moon pin in `@moonrepo/cli` and in the `moonrepo.dev/install/moon.sh` installer, the uv pin in the `version` input of `astral-sh/setup-uv`, the tag of the `mcr.microsoft.com/playwright` image behind `@playwright/test` of catalog `dev`).
  `stack sync` rewrites these by itself: a missing `minimumReleaseAge` is written as 1440, the copies of the moon, uv and bun pins, the Playwright image tag and the foundry version are replaced in place, and a bare `latest` of any pinned tool (node, bun, pnpm, proto, moon, uv) becomes the pin.
  These are left to you, and `check` reports them: a `foundry-rs/foundry-toolchain` step without the `version` input, a `minimumReleaseAge` below 1440, a package of the canon declared from a catalog other than the canon's (`catalog:legacy` instead of `catalog:dev`, a `package.json` reference, an entry of another catalog, or an `overrides` entry), and a foundry `version` that is an expression (`${{ … }}`) or sits under a YAML anchor. A place that cannot follow the canon is held by an exception: `{ "file": …, "rule": …, "reason": … }`, and for a catalog entry `{ "catalog": …, "name": …, "rule": …, "reason": … }`.
  An explicit `minimumReleaseAge` turns on the strict mode of pnpm: a package younger than a day is installed only when `minimumReleaseAgeExclude` names it.
- 9d24907: A new rule `release-age` requires `minimumReleaseAge` in `pnpm-workspace.yaml` to be set and at least `minutes`, its only parameter (a whole number of minutes above zero, checked when the canon is read). When the key is absent or empty, `sync` writes the number; a smaller value, `0` included, and a value that is not a whole number of minutes are one finding with no change, fixed by hand. An exception `{ file }`, with or without `rule: "release-age"`, holds the finding and the write. A canon that does not list the rule gets no findings from it. The exceptions schema of `@alxwlw/stack` names the new rule. When the rule `release-age-exclude` is enabled too, the same `sync` run that writes the key also writes the `minimumReleaseAgeExclude` entries of the own packages, so the following `pnpm install` does not reject their fresh versions; a held finding writes neither. With `release-age` off, `release-age-exclude` now reads the key as the rule does: a reference to an anchor counts as a set age, and a value that is not a whole number of minutes (`true`, `1440.5`) no longer does.
- 2885a81: The Renovate preset now also switches off the tag of the `mcr.microsoft.com/playwright` image and the `version` input of `astral-sh/setup-uv` and `foundry-rs/foundry-toolchain`, the places `stack sync` moves since the canon turned the pin rules on. The actions themselves are still updated by Renovate.

### Patch Changes

- 5c1fbfb: Canon pins move: bun 1.5.0 and `@types/bun` 1.5.0, hadolint 2.17.0, knip 6.57.0, the Nest packages 12.7.3, react-router 8.5.5, `@tanstack/react-query` 5.108.8. In `@types/bun` 1.5.0 `exitCode` of `Bun.spawnSync` is `number | null` (`null` when a signal ended the process), so code that passes it on as a `number` stops type-checking.
- Updated dependencies [9c619ca]
- Updated dependencies [b5bbb6a]
- Updated dependencies [8283d60]
- Updated dependencies [9d24907]
- Updated dependencies [5a18f35]
  - @alxwlw/stack-engine@1.23.0
  - @alxwlw/repo-rules@1.23.0

## 1.22.1

### Patch Changes

- 18d0df6: The `canon.json5` Renovate preset turns on `osvVulnerabilityAlerts`: Renovate starts opening `[SECURITY]` pull requests for direct dependencies with a known vulnerability, read from osv.dev. With the automerge preset a patch vulnerability fix merges without the 3-day wait. It takes effect when the `v1` tag moves, and the Dependabot alerts permission of the Renovate App can be removed.
- a343e0f: The npm page of every package has a README, a description, keywords and a link to its directory. `@alxwlw/stack` and `@alxwlw/stack-engine` had no README before.
- 97e8819: The rollout reaches every repository where the App is installed and the sync workflow is active on the default branch. There is no list to join any more, and the dispatch goes to the repository's default branch. A delivery that did not happen turns the rollout run red.
- Updated dependencies [a343e0f]
  - @alxwlw/stack-engine@1.22.1
  - @alxwlw/repo-rules@1.22.1

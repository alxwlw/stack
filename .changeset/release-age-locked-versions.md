---
'@alxwlw/stack-engine': patch
'@alxwlw/stack': patch
---

`stack sync` keeps the version that `pnpm-lock.yaml` still holds in the `minimumReleaseAgeExclude` entry of each of the canon's own packages, next to the new one (`<name>@<locked> || <version>`). Before, the entry named the new version alone, and with an active `minimumReleaseAge` the `pnpm install` after `sync` failed with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` when the previous release was younger than the age: a second release within a day opened no sync PR.

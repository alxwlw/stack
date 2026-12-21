---
'@alxwlw/stack-engine': minor
'@alxwlw/stack': minor
---

A new rule `release-age` requires `minimumReleaseAge` in `pnpm-workspace.yaml` to be set and at least `minutes`, its only parameter (a whole number of minutes above zero, checked when the canon is read). When the key is absent or empty, `sync` writes the number; a smaller value, `0` included, and a value that is not a whole number of minutes are one finding with no change, fixed by hand. An exception `{ file }`, with or without `rule: "release-age"`, holds the finding and the write. A canon that does not list the rule gets no findings from it. The exceptions schema of `@alxwlw/stack` names the new rule. When the rule `release-age-exclude` is enabled too, the same `sync` run that writes the key also writes the `minimumReleaseAgeExclude` entries of the own packages, so the following `pnpm install` does not reject their fresh versions; a held finding writes neither. With `release-age` off, `release-age-exclude` now reads the key as the rule does: a reference to an anchor counts as a set age, and a value that is not a whole number of minutes (`true`, `1440.5`) no longer does.

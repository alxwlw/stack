---
'@alxwlw/stack-engine': patch
---

The README that `create` writes now offers to try the canon on a copy of a repository before it is published, names the system library that Node can miss on a minimal Linux, says that the `minimumReleaseAgeExclude` lines which `pnpm install` adds belong in the commit, and says that a repository on pnpm 10 without a delay of its own, whose `minimumReleaseAgeExclude` does not name the three packages of a release, passes `pnpm add` and fails at a later `pnpm install`, the one after `sync` or the one in CI. A canon created earlier keeps its README.

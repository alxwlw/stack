---
'@alxwlw/stack': patch
---

The Renovate preset `night.json5` now sets `updateNotScheduled: false`. Before, the window held back only new branches:
open ones were still rebuilt by a run outside it, so their CI took the runners during the day. An open PR that gets a
conflict now waits for the night, or for the rebase checkbox in the PR. Vulnerability PRs ignore the window as before.

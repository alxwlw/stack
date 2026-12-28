---
'@alxwlw/stack-engine': patch
---

Fix: the `rollout.yml` that `create` writes now starts a rollout only after a `publish` run that a tag push started. A canon that already exists must change the `if:` line of that file by hand: see [Rollouts](https://github.com/alxwlw/stack/blob/main/docs/canon-author.md#rollouts).

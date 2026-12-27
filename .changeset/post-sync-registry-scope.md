---
'@alxwlw/stack': minor
---

`renovate-post-sync.yml` takes an optional input `registry-scope` (with `registry`) and hands it to the setup action, so the hook of a canon that lives in a private registry under its own scope installs it from there.

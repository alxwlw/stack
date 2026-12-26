---
'@alxwlw/stack': minor
---

The names of the sync branch, the post-sync hook and the sync workflow come from the command of the canon: `<command>/v<version>`, `<command>:post-sync`. A command is lower-case letters, digits and single hyphens, starting with a letter. The reusable `renovate-post-sync.yml` takes an input `command` (default `stack`). Nothing changes for the command `stack`.

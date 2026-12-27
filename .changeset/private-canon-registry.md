---
'@alxwlw/stack': minor
---

A canon may live in a private registry. The setup action takes an input `registry-scope` (with `registry`) and writes the registry of that scope into the npmrc of the job, so `bunx` finds the packages there. The wait for a published version asks the registry that npmrc names, with its token, and sends the token to the origin of that registry only.

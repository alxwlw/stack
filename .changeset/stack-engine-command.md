---
'@alxwlw/stack-engine': minor
---

The engine has a command for authors of a canon, `stack-engine`: `version`, `sync-version`, `check-tag` and `publish`. It releases the packages of `packages/*` in lockstep and publishes them to npm with provenance, or to the `publishConfig.registry` of a package with the token of the npmrc of the job.

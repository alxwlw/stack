---
'@alxwlw/stack-engine': patch
---

Fix: the setup action installs proto 0.65.3 when `.prototools` names an older version. `ghcr.io/moonrepo/*`, where an older proto takes its plugins, answers 403, so a job without a cache of them failed at `proto install`; `check.yml` and `sync.yml` call this action, so the sync PR with a newer pin could not open either. Jobs that call the action at `v1` need no change, and `.prototools` is not edited. A job that calls `setup-toolchain` by itself is not covered.

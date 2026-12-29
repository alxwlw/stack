---
'@alxwlw/stack-engine': patch
---

Fix: the setup action installs proto 0.65.3 when `.prototools` names a version from 0.57.0 to 0.65.2. These take their plugins from `ghcr.io/moonrepo/*`, which answers 403, so a job without a cache of them failed at `proto install`; `check.yml` and `sync.yml` call this action, so the sync PR with a newer pin could not open either. A job that calls the action at `v1` gets this without a change, and `.prototools` is not edited. Two cases stay: a job that calls `setup-toolchain` by itself, and moon 2.6.10 in a workspace that configures moon toolchains, which downloads its own plugins from the same address and fails without a cache of them.

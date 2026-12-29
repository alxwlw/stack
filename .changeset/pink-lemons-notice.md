---
'@alxwlw/stack-engine': patch
---

Fix: the setup action sets `MOON_PLUGINS_USE_URL_DIST=true` for the job, unless the job sets the variable itself. moon 2.3.1 to 2.6.10 takes the plugins of configured toolchains from `ghcr.io/moonrepo`, which answers 403, so without a cache every moon command that loads such a workspace failed; with the variable moon downloads the same versions from GitHub releases. The action now calls `titon/setup-toolchain`, the new name of `moonrepo/setup-toolchain`, at the same commit: GitHub does not promise a redirect for a renamed action.

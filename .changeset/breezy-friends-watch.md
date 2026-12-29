---
'@alxwlw/stack-engine': patch
---

Fix: `create` writes proto 0.65.3. The moonrepo project is now titon and `ghcr.io/moonrepo/*` answers 403, so proto 0.65.2 without a plugin cache fails at `proto install` with `Failed to load plugin from ghcr.io/moonrepo/schema_tool:0.20.0`, and the first CI run of a new canon was red. A canon that already exists sets `proto = "0.65.3"` by hand in its `.prototools` and in `packages/canon/canon/files/prototools`. Its consumers get the pin with its next release, but `sync.yml` installs the tools at the old pin before it opens the sync PR: a consumer whose runner has no proto plugins cached sets `proto = "0.65.3"` in its own `.prototools` by hand first.

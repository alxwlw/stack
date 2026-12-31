---
'@alxwlw/stack-engine': patch
---

The README that `create` writes now says, for those who install tools with proto, how to give the repository being connected its tools before the first `sync`: proto picks a version by the directory, so without that `pnpm` does not start there. It also says that `sync` sets `packageManager` to the pnpm of the canon, which can lower a newer one. A canon created earlier keeps its README.

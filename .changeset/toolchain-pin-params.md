---
'@alxwlw/stack-engine': minor
---

The `toolchain-pin` rule takes `latest`, `sites` and `images` parameters from the canon settings, checked for shape and against the canon's `.prototools` and `catalogs.json` when the canon is read.
With `latest` on, a value `latest` in a place the rule reads is a pin copy of a tool that has a pin of the form N.N.N, and `sync` writes the whole pin.

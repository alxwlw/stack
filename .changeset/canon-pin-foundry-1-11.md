---
'@alxwlw/stack': patch
---

The canon's foundry pin moves to 1.11.0: `stack sync` rewrites the `version` input of every `foundry-rs/foundry-toolchain` step to `v1.11.0`, and `stack check` reports a step still on `v1.10.1` until then.

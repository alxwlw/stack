---
'@alxwlw/stack-engine': minor
---

A new rule `action-input-pin` keeps an input of a named action's step on a version from the canon's settings, for a tool that has no pin in `.prototools`. Its parameter `pins` is a non-empty list of `tool`, `action`, `input`, `prefix` (optional) and `version` (N.N.N), checked when the canon is read; two entries for one `action` and `input` are an error of the canon, and so is an entry for an input that `toolchain-pin` already reads.
`check` reports one finding per workflow file for values `sync` can replace (`sync` rewrites them in place, together with the `toolchain-pin` copies of the same file) and one more for a step without the input or with a value that cannot be replaced (an expression, a block scalar, an input without a value, a value or a `with` that has a YAML anchor or is taken by an alias): those are fixed by hand. An exception `{ file }` holds both. A canon that does not list the rule gets no findings from it.

---
'@alxwlw/stack-engine': minor
---

A manifest can have entries with `"strategy": "block"`: text that `sync` keeps between two markers in AGENTS.md or
CLAUDE.md, leaving the rest of the file to the repository; `check` reports a missing or edited block, and `canon-block`
for broken markers. A canon written by `stack-engine create` now carries instructions for coding agents this way. An
existing canon has nothing to do: without such an entry nothing changes.

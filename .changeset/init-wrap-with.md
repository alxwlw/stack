---
'@alxwlw/stack-engine': patch
---

`stack init` writes `with` one group per line when the single line would be longer than 100 columns, so that the new
`.stack.jsonc` passes `oxfmt --check`.

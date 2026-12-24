---
'@alxwlw/oxlint-config': minor
---

The peer range of `oxlint` starts at 1.79.0. The `react` and `next` presets never loaded on 1.74 to 1.78: they name
`react/refs` and `react/set-state-in-effect`, which those versions do not know, and oxlint stops with
«Rule 'refs' not found in plugin 'react'».

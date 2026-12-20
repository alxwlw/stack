---
'@alxwlw/stack': patch
---

The `canon.json5` Renovate preset turns on `osvVulnerabilityAlerts`: Renovate starts opening `[SECURITY]` pull requests for direct dependencies with a known vulnerability, read from osv.dev. With the automerge preset a patch vulnerability fix merges without the 3-day wait. It takes effect when the `v1` tag moves, and the Dependabot alerts permission of the Renovate App can be removed.

---
'@alxwlw/stack-engine': minor
---

A canon repository releases itself with three reusable workflows: `canon-publish.yml` (npm, trusted publishing), `canon-publish-registry.yml` (a private registry) and `canon-rollout.yml` (dispatch to the consumers of the App of the canon). They run the engine of their own commit and install no dependencies.

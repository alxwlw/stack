---
'@alxwlw/stack-engine': minor
---

`stack-engine create <dir> --package <name> --command <name> --repo <owner/name>` writes the repository of a new canon: a small canon package, its CI, release and rollout through the reusable workflows, and a README with the steps that are left. With `--registry <host>` the canon is private: it is published to that npm registry and its consumers read it from there.

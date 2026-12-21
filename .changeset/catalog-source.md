---
'@alxwlw/stack-engine': minor
'@alxwlw/stack': minor
---

A new report-only rule `catalog-source` (no parameters) finds a canon package that a repository takes from a catalog other than the one the canon keeps it in: a `catalog:` reference in `dependencies` or `devDependencies` that points elsewhere, and an entry for the package in such a catalog of `pnpm-workspace.yaml`. `sync` changes nothing for it, and a canon that does not list the rule gets no findings. An exception `{ catalog, name }` names the other catalog (`default` for `catalog:`) and holds the references and the entry there, not the drift of the canon's own entry. The exceptions schema of `@alxwlw/stack` names the new rule.

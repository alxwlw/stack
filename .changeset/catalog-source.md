---
'@alxwlw/stack-engine': minor
'@alxwlw/stack': minor
---

A new report-only rule `catalog-source` (no parameters) finds a canon package that a repository takes from a catalog other than the one the canon keeps it in: a `catalog:` reference in `dependencies` or `devDependencies` that points elsewhere, an entry for the package in such a catalog of `pnpm-workspace.yaml`, and an `overrides` entry of `pnpm-workspace.yaml` or `pnpm.overrides` of the root `package.json` that is not `catalog:<the canon's catalog of that package>`, the canon version, `workspace:…` or `$<same name>` resolving to one of those through the root `package.json`. `sync` changes nothing for it, and a canon that does not list the rule gets no findings. An exception `{ catalog, name }` names the other catalog (`default` for `catalog:`) and holds the references and the entry there, not the drift of the canon's own entry nor an `overrides` entry, which is held by an exception on its file. The exceptions schema of `@alxwlw/stack` names the new rule.

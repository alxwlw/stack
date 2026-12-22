---
'@alxwlw/stack': minor
'@alxwlw/stack-engine': minor
---

The canon's catalogs `dev` and `libs` now hold only what the repository refers to as `catalog:<name>`, in a `package.json` or in `overrides`.

In the sync PR:

- entries of the canon that nothing refers to are deleted; `stack check` reports such an entry as `catalog-unused`, and an exception with its `catalog` and `name` keeps it;
- a canon package taken from a catalog of your own moves to the canon's catalog when the major is the same (for `0.x`, the minor too): the references are rewritten and the old entry is deleted. The package takes the canon's version, which can be lower or higher than yours; in `peerDependencies` your range becomes that exact version.

Still manual, reported as before:

- an inline version;
- a package from your own catalog of another major or with another kind of range, taken by `overrides` (directly or as `$<package>`), or whose entry is not a plain one-line version;
- a package whose move an exception holds, on the pair or on the canon's entry, or whose canon catalog is a YAML alias in your file, or that the canon keeps in two catalogs;
- every move while some `package.json` does not parse.

`libs` gains `vite`, `@vitejs/plugin-react`, `viem`, `clsx`, `tailwind-merge`, `@testing-library/react`, `class-variance-authority`, `tw-animate-css`, `@happy-dom/global-registrator`, `yaml` and `recharts`. With `libs` enabled, declaring one of them with an inline version is now an `inline-version` finding.

To take a canon package you do not use yet, declare it (`"vite": "catalog:libs"`), run `stack sync`, then `pnpm install`.

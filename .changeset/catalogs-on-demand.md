---
'@alxwlw/stack': minor
'@alxwlw/stack-engine': minor
---

Of the canon's entries in `dev` and `libs`, `stack sync` now writes only those the repository refers to as `catalog:<name>`, in a `package.json` or in `overrides`.

In the sync PR:

- other entries of the canon are deleted, and `stack check` reports one as `catalog-unused`. An entry stays when an exception with its `catalog` and `name` holds it, when it is under a YAML anchor or alias or its value is not one line, and while some `package.json` does not parse;
- a canon package taken from a catalog of your own moves to the canon's catalog when the major is the same (for `0.x`, the minor too): the references are rewritten and the old entry is deleted, also when nothing refers to it. The references take the canon's version, which can be lower or higher than yours; in `peerDependencies` your range becomes that exact version.

Left to you:

- an inline version. `inline-version` reports it in `dependencies` and `devDependencies`; in `peerDependencies` and `optionalDependencies` it is not reported;
- a package from your own catalog of another major or with another kind of range, taken from it by `overrides` (directly or as `$<package>`), or whose entry is under a YAML anchor or alias, is not one line, or is written under both `catalog` and `catalogs.default`;
- a package whose move an exception stops (on the pair, or on writing the canon's entry), whose canon catalog is a YAML alias in your file, or that the canon keeps in two catalogs;
- every move while some `package.json` does not parse;
- the catalogs of a nested `pnpm-workspace.yaml` (a sample, a template): the references of its packages are rewritten together with the root's, but only the root workspace file is edited. Add the `libs` or `dev` entry to the nested file by hand or from the `stack:post-sync` script, otherwise `pnpm install` there fails with `No catalog entry … was found`.

`libs` gains `vite`, `@vitejs/plugin-react`, `viem`, `clsx`, `tailwind-merge`, `@testing-library/react`, `class-variance-authority`, `tw-animate-css`, `@happy-dom/global-registrator`, `yaml` and `recharts`. With `libs` enabled, one of them declared with an inline version in `dependencies` or `devDependencies` is now an `inline-version` finding. If your own `libs` catalog already holds one of them, that entry is now the canon's: `sync` sets it to the canon's version, across a major too, or deletes it when nothing refers to it.

To take a canon package you do not use yet, declare it (`"vite": "catalog:libs"`), run `stack sync`, then `pnpm install`.

In the `knip` group, `sync` updates `knip.base.json`: its schema URL now points at knip 6.

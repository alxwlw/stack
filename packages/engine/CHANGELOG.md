# @alxwlw/stack-engine

## 1.23.1

### Patch Changes

- 2badf62: `stack sync` keeps the version that `pnpm-lock.yaml` still holds in the `minimumReleaseAgeExclude` entry of each of the canon's own packages, next to the new one (`<name>@<locked> || <version>`). Before, the entry named the new version alone, and with an active `minimumReleaseAge` the `pnpm install` after `sync` failed with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` when the previous release was younger than the age: a second release within a day opened no sync PR.
- @alxwlw/repo-rules@1.23.1

## 1.23.0

### Minor Changes

- 9c619ca: A new rule `action-input-pin` keeps an input of a named action's step on a version from the canon's settings, for a tool that has no pin in `.prototools`. Its parameter `pins` is a non-empty list of `tool`, `action`, `input`, `prefix` (optional) and `version` (N.N.N), checked when the canon is read; two entries for one `action` and `input` are an error of the canon, and so is an entry for an input that `toolchain-pin` already reads.
  `check` reports one finding per workflow file for values `sync` can replace (`sync` rewrites them in place, together with the `toolchain-pin` copies of the same file) and one more for a step without the input or with a value that cannot be replaced (an expression, a block scalar, an input without a value, a value or a `with` that has a YAML anchor or is taken by an alias): those are fixed by hand. An exception `{ file }` holds both. A canon that does not list the rule gets no findings from it.
- b5bbb6a: A new report-only rule `catalog-source` (no parameters) finds a canon package that a repository takes from a catalog other than the one the canon keeps it in: a `catalog:` reference in `dependencies` or `devDependencies` that points elsewhere, an entry for the package in such a catalog of `pnpm-workspace.yaml`, and an `overrides` entry of `pnpm-workspace.yaml` or `pnpm.overrides` of the root `package.json` that is not `catalog:<the canon's catalog of that package>`, the canon version, `workspace:…` or `$<same name>` resolving to one of those through the root `package.json`. `sync` changes nothing for it, and a canon that does not list the rule gets no findings. An exception `{ catalog, name }` names the other catalog (`default` for `catalog:`) and holds the references and the entry there, not the drift of the canon's own entry nor an `overrides` entry, which is held by an exception on its file. The exceptions schema of `@alxwlw/stack` names the new rule.
- 8283d60: An exception in the consumer's settings file can be narrowed to one rule with the new optional key `rule`, the code of a finding (the word before the colon in a line of `check`), for both forms of address. Without it an exception holds every finding at its address, as before. A narrowed exception holds only the findings of that code, so one workflow file can keep the finding of one rule while the other rules still check and fix it. With a narrowed exception the pin copies follow the repo's own toolchain file, and an image tag is left alone for a held catalog entry, only when the code fits the state of that file or entry (`file-drift` or `file-missing`, `catalog-drift` or `catalog-missing`). A `rule` that is not a code an exception can hold is a configuration error (exit code 2); a narrowed exception that covers nothing is reported as stale with the rule named. The generated JSON schema gets the same key.
- 9d24907: A new rule `release-age` requires `minimumReleaseAge` in `pnpm-workspace.yaml` to be set and at least `minutes`, its only parameter (a whole number of minutes above zero, checked when the canon is read). When the key is absent or empty, `sync` writes the number; a smaller value, `0` included, and a value that is not a whole number of minutes are one finding with no change, fixed by hand. An exception `{ file }`, with or without `rule: "release-age"`, holds the finding and the write. A canon that does not list the rule gets no findings from it. The exceptions schema of `@alxwlw/stack` names the new rule. When the rule `release-age-exclude` is enabled too, the same `sync` run that writes the key also writes the `minimumReleaseAgeExclude` entries of the own packages, so the following `pnpm install` does not reject their fresh versions; a held finding writes neither. With `release-age` off, `release-age-exclude` now reads the key as the rule does: a reference to an anchor counts as a set age, and a value that is not a whole number of minutes (`true`, `1440.5`) no longer does.
- 5a18f35: The `toolchain-pin` rule takes `latest`, `sites` and `images` parameters from the canon settings, checked for shape and against the canon's `.prototools` and `catalogs.json` when the canon is read; a repeat inside a list (two `sites` entries for one place, two `images` entries for one image) is an error of the canon.
  With `latest` on, a value `latest` in a place the rule reads is a pin copy of a tool that has a pin of the form N.N.N, and `sync` writes the whole pin.
  A `sites` entry reads a pin copy at a place of the canon's choosing: a `<package>@<version>` literal in a Dockerfile (`package-literal`), an input of a named action's step (`action-input`), or the version after `--` behind an installer URL in a `run` line (`installer`). A place that a built-in one already reads is corrected once.
  An `images` entry makes the tag of an image in a Dockerfile `FROM` (`<image>:<tagPrefix><version>` with an optional suffix) follow an entry of a canon catalog at the tag's precision; a tag without the prefix, `latest`, a variable or a digest is not a copy, an exception `{ catalog, name }` on the entry holds the tag, and the finding ends with `the tag of <image> follows <package> of catalog <catalog>`.

### Patch Changes

- @alxwlw/repo-rules@1.23.0

## 1.22.1

### Patch Changes

- a343e0f: The npm page of every package has a README, a description, keywords and a link to its directory. `@alxwlw/stack` and `@alxwlw/stack-engine` had no README before.
- Updated dependencies [a343e0f]
  - @alxwlw/repo-rules@1.22.1

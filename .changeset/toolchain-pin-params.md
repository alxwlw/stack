---
'@alxwlw/stack-engine': minor
---

The `toolchain-pin` rule takes `latest`, `sites` and `images` parameters from the canon settings, checked for shape and against the canon's `.prototools` and `catalogs.json` when the canon is read; a repeat inside a list (two `sites` entries for one place, two `images` entries for one image) is an error of the canon.
With `latest` on, a value `latest` in a place the rule reads is a pin copy of a tool that has a pin of the form N.N.N, and `sync` writes the whole pin.
A `sites` entry reads a pin copy at a place of the canon's choosing: a `<package>@<version>` literal in a Dockerfile (`package-literal`), an input of a named action's step (`action-input`), or the version after `--` behind an installer URL in a `run` line (`installer`). A place that a built-in one already reads is corrected once.
An `images` entry makes the tag of an image in a Dockerfile `FROM` (`<image>:<tagPrefix><version>` with an optional suffix) follow an entry of a canon catalog at the tag's precision; a tag without the prefix, `latest`, a variable or a digest is not a copy, an exception `{ catalog, name }` on the entry holds the tag, and the finding ends with `the tag of <image> follows <package> of catalog <catalog>`.

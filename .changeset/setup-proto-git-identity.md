---
'@alxwlw/stack': minor
---

The setup action takes a new input, `git-identity` (default `'false'`): with `'true'` git gets the user `ci`
`<ci@example.invalid>` and the default branch `main` for that job only, without a write to `~/.gitconfig`.

The action also installs the proto version that `.prototools` pins (`proto = "x.y.z"`) instead of the latest one.
Once `v1` moves, this reaches every job on the setup action and on the reusable `check.yml`, `gates.yml` and
`sync.yml`. See [CI](https://github.com/alxwlw/stack#ci).

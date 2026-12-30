## Shared toolchain

- **Canon.** This repository follows the canon `__PACKAGE__`: `__COMMAND__ sync` writes its files and versions here,
  and `__COMMAND__ check` reports a difference. `exceptions` in the [config file](.__COMMAND__.jsonc) lists what the
  repository holds back and why.
- **Versions.** The canon pins the tools in `.prototools` and shared packages in the `dev` catalog of pnpm. Do not
  raise these versions here: the next release of the canon does.
- **Canon files.** `__COMMAND__ sync` overwrites `.prototools`, `.editorconfig`, the workflows
  `__COMMAND__-check.yml` and `__COMMAND__-sync.yml` in `.github/workflows`, and this section, unless an exception holds
  them. Change them in the canon, <https://github.com/__REPO__>; if only this repository needs the
  change, add an exception with the reason.
- **Before a commit.** Run the checks of the repository, then `pnpm exec __COMMAND__ check`.

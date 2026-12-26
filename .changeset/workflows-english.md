---
'@alxwlw/stack': minor
---

The texts of the reusable workflows (`check`, `gates`, `sync`, `renovate`, `renovate-post-sync`) and of the setup
action are now in English: descriptions of inputs and secrets, step names, `::error::` and `::warning::` messages and
the summary of `gates`; quoted values use `"` instead of guillemets. Job names, inputs, secrets, step ids, outputs,
defaults, exit codes and behaviour are unchanged. A caller of `@v1` gets the new texts when the `v1` tag moves.

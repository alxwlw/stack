---
'@alxwlw/stack-engine': minor
---

`create` writes a canon that also lints. Its consumers get `.oxlintrc.json`, with the category `correctness` and `typescript/no-explicit-any` as errors, and the workflow `<command>-lint.yml`, which runs `oxlint` on every pull request; the instructions for agents name the rule and the command. The canon repository pins `npm`, so `proto install` brings the version that `npm trust` needs. Its README now says what `sync` changes in a repository before it changes it, and how to hold something back. A canon created earlier does not change: [The linter of a new canon](https://github.com/alxwlw/stack/blob/main/docs/canon-author.md#the-linter-of-a-new-canon) says how to add the linter by hand.

---
'@alxwlw/stack-engine': minor
---

A new command of a canon author, `stack-engine release-notes <tag>`, prints the text of a GitHub Release: what the changelog of each published package says about that version. The new reusable workflow `canon-github-release.yml` writes the release of a tag with that text. `create` does not add the calling workflow; [GitHub Release](https://github.com/alxwlw/stack/blob/main/docs/workflows.md#github-release) has it.

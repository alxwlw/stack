---
'@alxwlw/stack': minor
---

A new opt-in group `renovate-post-sync` for the `node` and `contracts` profiles. It puts
`.github/workflows/renovate-post-sync.yml` in place: on every push to a `renovate/**` branch it runs the
repository's `stack:post-sync` script and commits what the script changed. The script runs in a job without a write
token; a second job, which runs no code of the branch, pushes the commit and refuses a change under `.github/`. See
[Post-sync on Renovate branches](https://github.com/alxwlw/stack#post-sync-on-renovate-branches).

It needs the `stack:post-sync` script in the root `package.json` and the GitHub App Renovate runs under, secrets
`RENOVATE_APP_ID` and `RENOVATE_APP_PRIVATE_KEY`, with `Contents: write`.

A repository that enables the group and already has its own file at that path: `sync` overwrites it with the
canon's file, so compare the two first. Without the group nothing changes.

Enable the group once the `v1` tag has moved to this release: until then `renovate-post-sync.yml@v1` does not exist
and the workflow is invalid.

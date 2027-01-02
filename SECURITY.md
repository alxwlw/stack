# Security

## Reporting a vulnerability

Report it privately, through GitHub:
<https://github.com/alxwlw/keepcanon/security/advisories/new>. Do not open a public issue for it.

The first answer comes within 7 days.

## Supported versions

Only the latest version gets fixes: a fix comes as a new release, and the tag `v1` moves to it. Earlier versions are not
patched.

## What you trust when you call a workflow at `@v1`

`v1` is a tag that moves with the releases. A workflow or an action you call at `@v1` runs whatever the tag points to at
the time of the run, and it gets what your job hands it: the private key of your bot, a registry token, and the token of
the run with the permissions the job grants, `id-token` for publishing to npm included.

To decide yourself when that code changes, see
[Pinning a commit instead of `@v1`](docs/canon-author.md#pinning-a-commit-instead-of-v1): it also says what a pin does
not cover.

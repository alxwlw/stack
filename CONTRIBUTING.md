# Contributing

## What to send

- Issues are open. No answer time is promised.
- A pull request with a fix is welcome. For a new feature, open an issue first, so that the work is agreed on before it
  is done.
- A canon of your own, or your own set of rules, is not a pull request here: make [your own canon](docs/canon-author.md).

The language of the repository, its issues and its pull requests is English.

## Set up and check

You need git and [proto](https://moonrepo.dev/proto) 0.65.3 or later: the releases just before it fetch plugins from an
address that now refuses them. Some tools of `.prototools` come from plugins that live in this repository, and proto
loads them only once you trust the file, so read it first:

```bash
proto trust .prototools
proto install
pnpm install
```

Run these gates before a pull request. CI does more beside them: it validates the Renovate configs, runs the tests of
the author's canon that call this repository, tries the setup and sidecar actions and builds the site when the pull
request can change its pages.

```bash
bun test
pnpm exec oxlint --type-aware
pnpm exec oxfmt --check .
pnpm exec tsc --build
proto run actionlint -- -color
```

CI of a pull request from a contributor outside the repository does not start by itself: it waits for the owner's
approval, each time.

## Changesets and documents

A change that a user of a package will notice ships with a changeset in the same pull request, see
[Changesets](docs/release.md#changesets).

Documents do not run ahead of the release: a text about something that npm does not have yet names the version it comes
with, "Since X.Y.Z".

## The site

The pages of [alxwlw.com/docs/keepcanon](https://alxwlw.com/docs/keepcanon) are built from [README.md](README.md) and the other
documents that `push.paths` of [`site-docs.yml`](.github/workflows/site-docs.yml) lists. A push to `main` that changes
one of them rebuilds the site. A pull request that can change the pages (it changes a Markdown file or an image, or
deletes a file) first builds the site with its documents, and a broken link fails the check.

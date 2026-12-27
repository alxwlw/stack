# Releasing the canon

How a release of `@alxwlw/*` goes out, step by step. The workflows named here are the source of truth;
this page explains the order and the reasons behind it. For what consumers see, read
[README.md](../README.md), «Releases».

## Versioning

All packages under `packages/*` (five today, see «Lockstep version» in [GLOSSARY.md](../GLOSSARY.md)) share one version, and so do the `@alxwlw/*` entries of
`packages/stack/canon/catalogs.json`. A release is a tag `vX.Y.Z` on the commit that carries that
version. Prerelease tags (`vX.Y.Z-rc.N`) are not supported. `publish.yml` runs `npm publish` without
`--tag`, and npm 11 refuses a prerelease version without one, so the `publish` job fails at its first
package and nothing is published; and `rollout.yml` would dispatch any successful release to every consumer.

- Bump the minor when a consumer's `check` can turn red after the update, or when the canon gained an
  input or a group. Anything else is a patch.
- Nobody edits a version by hand: `pnpm run release:version` writes it, and the publish workflow refuses a
  tag that disagrees with any package.

## Changesets

A change a consumer will notice ships with a file in `.changeset/`, in the same PR:

```bash
pnpm changeset --minor @alxwlw/stack -m 'The canon gains the `foo` input.'
```

- **Package**: the one whose behaviour changed. The other four get the same version through the `fixed`
  group in `.changeset/config.json`.
- **Level**: the minor and patch rule above. `--major` starts a new major, see
  [A new major](#a-new-major).
- **Text**: what the consumer has to know, or do, after the update. This repository is public: no names of
  consumers, people or internal tasks.

[Changesets](https://github.com/changesets/changesets) collects these files into the next version and into
`packages/*/CHANGELOG.md`. `pnpm changeset status` shows what is waiting. `changeset publish` and
`changeset git-tag` are not used: they tag each package, and `publish.yml` runs on one tag for all five.

## Cut a release

1. Branch from a fresh `main`.
2. Run `pnpm run release:version`. It runs three steps:
   - `changeset version` takes the version from the changesets, writes it into every `packages/*/package.json`
     and into every dependency one of these packages has on another, adds an entry to each
     `packages/*/CHANGELOG.md` and deletes the used changesets. Without a changeset it fails and changes
     nothing.
   - `bun packages/engine/src/author-bin.mjs sync-version` writes the same version into each `@alxwlw/*` entry of
     `canon/catalogs.json`, which Changesets does not know about.
   - `pnpm install --lockfile-only`: the lockfile stores the specifier of a dependency between the
     packages, and CI with `--frozen-lockfile` fails on a stale one.

   `bun packages/engine/src/author-bin.mjs version X.Y.Z` still sets an explicit version everywhere, without a changelog.

3. Read the diff: the version and the changelog texts. A new package needs nothing extra here: `stack-engine`
   finds every `packages/*` directory with a `package.json` by itself, and the `publish` job publishes whatever it finds, so
   there is no workflow edit, except the first release of a new package name (see
   [First release of a new package name](#first-release-of-a-new-package-name)). Nothing else lists the packages: `stack sync-pr`
   waits for the Own packages, the `@alxwlw/*` entries of the `dev` catalog and the `@alxwlw/*`
   dependencies of `@alxwlw/stack`.
4. Run the repository gates: `bun test`, `pnpm exec oxlint --type-aware`, `pnpm exec oxfmt --check .`,
   `pnpm exec tsc --build`, `proto run actionlint -- -color`.
5. Open a PR titled `chore(release): X.Y.Z` and merge it.

## First release of a new package name

The npm page is built from the package alone, not from the root README: a new package brings its own
`README.md`, `description`, `keywords` and `repository.directory` (`scripts/npm-page.test.ts`). The page
changes only with a release.

`publish.yml` publishes through trusted publishing, and trusted publishing is configured on an existing
package. So before the first tag that carries a new package, the owner publishes a stub `0.0.0-bootstrap.0`
with the dist-tag `bootstrap` from their own account and sets up `npm trust github <name> …` for
`publish.yml` of this repository (`@alxwlw/repo-rules` went out this way on 2026-10-12; `@alxwlw/stack-engine` needs
it before the first release tag that carries it). Check with `npm view <name> dist-tags`.

## Tag and publish

1. On the merge commit, create an annotated tag and push it:

   ```bash
   git tag -a vX.Y.Z -m vX.Y.Z <merge commit>
   git push origin vX.Y.Z
   ```

2. `publish.yml` runs on tags matching `v[0-9]*.[0-9]*.[0-9]*` only. The floating `v1` tag does not
   match, so moving it never starts a second publish.
3. Job `selftest` runs the test, lint, format and typecheck gates.
4. Job `publish` calls the reusable `canon-publish.yml`, the workflow any canon repository publishes to npm with. It
   runs on a GitHub runner, installs no dependencies, takes the engine from the commit of the workflow itself and runs
   the `canon-publish` action: an npm that can publish through OIDC (11.5.1 or later), then
   `stack-engine check-tag "$GITHUB_REF_NAME"`, which fails when the version of any package differs from the tag, then
   `stack-engine publish`. npm trusted publishing is set up for the name of the calling file, `publish.yml`.
   `publish` publishes every non-private package under `packages/` from its own directory, with `--provenance`, through npm trusted publishing (OIDC, no
   npm token). A version that is already in the registry is skipped, so a re-run after a partial publish
   finishes the rest. A package with `publishConfig.registry` (none of these five) goes to that registry
   instead, with the token of the npmrc of the job and without `--provenance`. When the registry answers a 5xx or the network fails during that «already
   published» check, the script does not publish blindly: the job fails naming the package, and a re-run
   is safe for the same reason. After publishing, the job waits (60 attempts, 10 s apart) until the registry
   lists every published version and a HEAD request on its tarball (`dist.tarball`) answers 200, and goes
   green only then: a version in the packument whose tarball still answers 404 is not ready (the 1.12.0
   rollout).

   `stack-engine publish` publishes the packages in the alphabetical order of their directories and stops at the first
   error. The canon package comes after the engine and `repo-rules`, so `@alxwlw/stack` never goes out
   without its dependencies (`packages/stack/src/owner-release.test.ts`).

A canon whose packages live in a private registry calls `canon-publish-registry.yml` (inputs `registry` and
`registry-scope`, secret `registry-token`, the token of the run without it) in place of `canon-publish.yml`: the same
action, another permission (`packages: write` and no `id-token`).

## Rollout

When `publish` succeeds, which means every tarball is already served, `rollout.yml` calls the reusable
`canon-rollout.yml` with the version, the App credentials and the wave variables; it runs
`stack-engine rollout` with the engine of its own commit. The command reads the command of the canon from its
canon package and signs a JWT for the GitHub App, walks its installations with their installation tokens, and
dispatches `<command>-sync.yml`, the `stack-sync` workflow here, with the version as input, on the default branch of
every consumer. A consumer is a repository of an installation that is not archived, not disabled and has this
workflow active, so each canon reaches its own consumers only; there is no list to join. An installation the account
owner suspended is skipped on purpose and is not counted. The App credentials are `STACK_BOT_APP_ID` and
`STACK_BOT_PRIVATE_KEY`.
Besides `--list`, which lists instead of dispatching, and `--help` (`-h`) and `--version`, which answer without a
rollout, the command takes no arguments: any other argument is a usage error (exit code 2) raised before the first
request, so a mistyped flag never starts a real rollout. A repository without a canon package, with two of
them or with an unreadable `canon/settings.json` is refused before the first request too.

The dispatches go out in waves: `ROLLOUT_WAVE_SIZE` consumers at a time (default 4), with a pause of
`ROLLOUT_WAVE_PAUSE_MINUTES` between waves (default 15, `0` for none). A token of an installation lives an hour,
so every wave after the first takes new ones. Each dispatch opens a sync PR whose CI
runs on the consumers' shared runners; all of them at once overloaded that machine, and tests with a time limit
failed from load, not from the release. `rollout.yml` reads both values from repository variables, and an unset
variable means the default; a value that is not a whole number (or a size below 1) stops the command before the
first request. The job's `timeout-minutes: 120` covers eight waves. With more than one wave the log adds a
counter line per wave and per pause (`wave 2/4: dispatched 4, failed 0`, `pause 15 min before wave 3/4`); the
Job Summary keeps the single total line.

This repository is public, so the log carries counters only:
`installations: 2, consumers: 3, dispatched: 3, failed: 0`. `failed` counts every installation whose token or
repository list could not be read, every repository whose workflow could not be read and every failed
dispatch; the message of each is dropped, because it can name the consumer. A run with `failed > 0` or with
`consumers: 0` ends red.

On the consumer side the reusable `sync.yml` runs `bunx @alxwlw/stack@X.Y.Z sync-pr` right away: the registry
was already waited for in `publish`. Before `pnpm install`,
`stack sync-pr` waits (12 attempts, 10 s apart) for every Own package, the `@alxwlw/*` entries of the canon's
`dev` catalog and the `@alxwlw/*` dependencies of `@alxwlw/stack`; then it opens the PR. If a consumer's runner
sees the registry later than the publisher did, `bunx` exits with code 1 before anything is changed. The log says
`No version matching "X.Y.Z" found for specifier "<package>" (but package exists)`, where the package is
`@alxwlw/stack` or one of its `@alxwlw/*` dependencies, or, when the version is listed and its tarball is not
served yet, `GET <tarball URL> - 404`. Re-run that consumer with the command at the end of «After a release».

### Dispatch a release again

```bash
gh workflow run rollout.yml -f version=vX.Y.Z
```

Runs the same rollout for a released version, without a publish: every consumer gets the dispatch, and a consumer that
already has a sync PR of that version gets it updated. Give the name of the tag: with it the run waits for the automatic
rollout of that release, if one is still going. A bare `X.Y.Z` is accepted too and does not wait.

### List the consumers

`bun packages/engine/src/author-bin.mjs rollout --list`, run from the repository root with `STACK_BOT_APP_ID` and `STACK_BOT_PRIVATE_KEY` in the environment, prints the
repositories the next rollout would reach, one per line and sorted, then
`installations: 2, consumers: 3, failed: 0`. It dispatches nothing and needs no `VERSION`. Run it before tagging
a release whenever the set of consumers changed. It exits 1 on the same conditions as the rollout (a walk failure
or no consumer). It refuses to run in Actions (`GITHUB_ACTIONS` set), because the log of this repository is public
and this is the one mode that prints repository names.

### VERSION arrives with the tag prefix

For a tag push, `github.event.workflow_run.head_branch` is the tag name (`v1.2.3`), not the bare
version. `rollout.yml` passes it (or the `version` of a manual run) to `canon-rollout.yml`, which puts it into `VERSION`, and `stripTagPrefix` in `packages/engine/src/release.ts` removes the
leading `v` and throws on anything that is not a semver version. Without that, the consumer's `sync.yml`
would ask `bunx` for `@alxwlw/stack@v1.2.3`, a version that does not exist, so every
consumer would fail; and a stray ref such as `main` would be fanned out to every consumer.

### Why the rollout job skips install

`canon-rollout.yml` calls the setup action with `install: false`. The job holds the App private key, so it must
not run third-party code from `node_modules`; it also starts faster. That is why everything `stack-engine`
imports statically from its entry `packages/engine/src/author-bin.mjs` is `node:*` modules and engine files with the
same property, among them `rollout.ts`, `registry.ts` (the registry wait) and `npmrc.ts` (the registry and the token
of a package), the last two shared with the canon command. `schema` and `create` need the installed readers of the canon, so
`schema-file.ts` and `create.ts` are imported only when these commands run. A test in `packages/engine/src/release.test.ts` keeps the
graph closed, and one in `packages/stack/src/owner-release.test.ts` keeps `rollout.ts` on it.

## Move the floating v1 tag

Consumers pin `v1`: the reusable workflows `check.yml`, `gates.yml`, `sync.yml`, `renovate.yml` and
`renovate-post-sync.yml` (`@v1`), canon repositories call `canon-publish.yml`, `canon-publish-registry.yml` and
`canon-rollout.yml` the same way (each takes the engine and its actions from its own commit, and this repository calls
them by local path, so its own release does not wait for the tag), the setup
action, the sidecar action, and the Renovate presets (`#v1`: `canon.json5`, `automerge.json5` and `night.json5`).
After a release within major 1 the tag has to move to it.

Do it only when `publish` is green and `npm view @alxwlw/<package>@X.Y.Z version` answers for **every**
package under `packages/*`. Consumers resolve `v1` at once, so moving it earlier points them at a release they
cannot install yet.

```bash
old="$(git ls-remote --tags origin refs/tags/v1 | awk '$2 == "refs/tags/v1" { print $1 }')"
test -n "$old"
git tag -f -a v1 -m v1 'vX.Y.Z^{commit}'
git push --force-with-lease="refs/tags/v1:$old" origin refs/tags/v1
git ls-remote origin 'refs/tags/v1^{}' 'refs/tags/vX.Y.Z^{}'
```

The last command must print the same SHA twice. The lease makes the push fail if someone moved `v1`
since you read it.

Sync PRs dispatched before the move run the previous `sync.yml` with an explicit version. That is
intended: the version comes from the dispatch input, not from the tag.

`sync.yml` at `v1` runs `stack sync-pr`, so it needs `@alxwlw/stack` 1.11.0 or later; a dispatch of an
older version fails with exit code 2. The first release whose `sync.yml` changed is rolled out by the
previous `sync.yml`: the rollout runs before the tag moves.

## A new major

A new major gets its own floating tag (`v2`) and a new literal wherever `v1` is written. Find the places
with `git grep -n '@v1\|#v1'`: the Renovate preset in `packages/stack/canon/settings.json` (`rules.renovate-preset.preset`), the canon workflow files,
the template of a canon repository (`packages/engine/template/`),
`check.yml`, `gates.yml`, `sync.yml` and `renovate-post-sync.yml`, the Renovate seed, the root `renovate.json5`, the comments and rule descriptions of
the presets in `renovate/`, `docs/canon-author.md`, the tests that pin the literal (and `TEST_RENOVATE_PRESET` in
`packages/engine/src/testkit-sources.ts`), the README, `GLOSSARY.md` and this file. Move the literal and the tag
in the same release.

## After a release

- Compare `consumers` in the rollout run with the previous rollout: a drop can mean a repository lost the App
  or its sync workflow, was archived, lost its installation to a suspension, or failed to read. A red run
  means a delivery that did not happen, and its log names nobody: run
  `bun packages/engine/src/author-bin.mjs rollout --list` (it
  needs the App credentials), then look for the consumer with no `stack-sync` run of this version, and re-run
  it with the command below.
- Check the `stack-sync` run of each consumer.
- Re-run one consumer by hand:

  ```bash
  gh workflow run stack-sync.yml -R acme/app -f version=X.Y.Z
  ```

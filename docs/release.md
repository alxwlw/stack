# Releasing the engine

How a release of `@alxwlw/stack-engine` and `@alxwlw/repo-rules` goes out, step by step. The workflows named here are
the source of truth; this page explains the order and the reasons behind it. A release of a canon is a different one:
how it reaches the consumers is described in [Rollouts](canon-author.md#rollouts) and
[Sync and rollout](workflows.md#sync-and-rollout).

## Versioning

The two packages under `packages/*` (see "Lockstep version" in [GLOSSARY.md](../GLOSSARY.md)) share one version. It is a
row of its own: the canon of the author has another one. A release is a tag `vX.Y.Z` on the commit that carries that
version. Prerelease tags (`vX.Y.Z-rc.N`) are not supported. `publish.yml` runs `npm publish` without `--tag`, and npm 11
refuses a prerelease version without one, so the `publish` job fails at its first package and nothing is published.

- Bump the minor when a repository's `check` can turn red after the update, or when the engine, a workflow or an action
  gained an input, a rule or a group. Anything else is a patch.
- Nobody edits a version by hand: `pnpm run release:version` writes it, and the publish workflow refuses a tag that
  disagrees with any package.

## Changesets

A change a user of a package will notice ships with a file in `.changeset/`, in the same PR:

```bash
pnpm changeset --minor @alxwlw/stack-engine -m 'The engine gains the `foo` rule.'
```

- **Package**: the one whose behaviour changed. The other one gets the same version through the `fixed` group in
  `.changeset/config.json`.
- **Level**: the minor and patch rule above. `--major` starts a new major, see [A new major](#a-new-major).
- **Text**: what the user has to know, or do, after the update. This repository is public: no names of consumers, people
  or internal tasks.

[Changesets](https://github.com/changesets/changesets) collects these files into the next version and into
`packages/*/CHANGELOG.md`. `pnpm changeset status` shows what is waiting. `changeset publish` and `changeset git-tag`
are not used: they tag each package, and `publish.yml` runs on one tag for both.

Documents do not run ahead of the release: a merge to `main` rebuilds the site at once, so a text about something that
npm does not have yet names the version it comes with, "Since X.Y.Z". A README that only npm shows needs no such mark:
the npm page changes only with a release. `packages/repo-rules/README.md` is also a page of the site, so it needs the
mark.

## The release PR

1. Branch from a fresh `main`.
2. Run `pnpm run release:version`. It runs three steps:
   - `changeset version` takes the version from the changesets, writes it into every `packages/*/package.json` and into
     every dependency one of these packages has on the other, adds an entry to each `packages/*/CHANGELOG.md` and deletes
     the used changesets. Without a changeset it fails and changes nothing.
   - `bun packages/engine/src/author-bin.mjs sync-version` checks that the packages agree on the version and writes it
     into the dependencies between them. In a canon repository it also writes the catalogs of the canon package; there is
     none here.
   - `pnpm install --lockfile-only`: the lockfile stores the specifier of a dependency between the packages, and CI with
     `--frozen-lockfile` fails on a stale one.

   `bun packages/engine/src/author-bin.mjs version X.Y.Z` sets an explicit version everywhere, without a changelog.

3. Read the diff: the version and the changelog texts. A new package needs no workflow edit: `stack-engine` finds every
   `packages/*` directory with a `package.json` by itself, and the `publish` job publishes whatever it finds. The README
   table and the tests that name the packages do need it. See also
   [First release of a new package name](#first-release-of-a-new-package-name).
4. Run the repository gates: `bun test`, `pnpm exec oxlint --type-aware`, `pnpm exec oxfmt --check .`,
   `pnpm exec tsc --build`, `proto run actionlint -- -color`.
5. Open a PR titled `chore(release): X.Y.Z` and merge it.

## First release of a new package name

The npm page is built from the package alone, not from the root README: a new package brings its own `README.md`,
`description`, `keywords` and `repository.directory` (`scripts/npm-page.test.ts`). The page changes only with a release.

`publish.yml` publishes through trusted publishing, and trusted publishing is configured on an existing package. So
before the first tag that carries a new package, the owner publishes a stub `0.0.0-bootstrap.0` with the dist-tag
`bootstrap` from their own account and sets up `npm trust github <name> …` for `publish.yml` of this repository. Check
with `npm view <name> dist-tags`.

## Tag and publish

1. On the merge commit, create an annotated tag and push it:

   ```bash
   git tag -a vX.Y.Z -m vX.Y.Z <merge commit>
   git push origin vX.Y.Z
   ```

2. `publish.yml` runs on tags matching `v[0-9]*.[0-9]*.[0-9]*` only. The floating `v1` tag does not match, so moving it
   never starts a second publish.
3. Job `selftest` runs the test, lint, format and typecheck gates.
4. Job `publish` calls the reusable `canon-publish.yml`, the workflow any canon repository publishes to npm with. It runs
   on a GitHub runner, installs no dependencies, takes the engine from the commit of the workflow itself and runs the
   `canon-publish` action: an npm that can publish through OIDC (11.5.1 or later), then
   `stack-engine check-tag "$GITHUB_REF_NAME"`, which fails when the version of any package differs from the tag, then
   `stack-engine publish`. npm trusted publishing is set up for the name of the calling file, `publish.yml`.

`publish` publishes every non-private package under `packages/` from its own directory, with `--provenance`, through npm
trusted publishing (OIDC, no npm token). A version that is already in the registry is skipped, so a re-run after a
partial publish finishes the rest. A package with `publishConfig.registry` (neither of these two) goes to that registry
instead, with the token of the npmrc of the job and without `--provenance`. When the registry answers a 5xx or the
network fails during that "already published" check, the script does not publish blindly: the job fails naming the
package, and a re-run is safe for the same reason. After publishing, the job waits (60 attempts, 10 s apart) until the
registry lists every published version and a HEAD request on its tarball (`dist.tarball`) answers 200, and goes green
only then: a version in the packument whose tarball still answers 404 is not ready (seen at 1.12.0).

`stack-engine publish` publishes a package after every package of the repository that its `dependencies`,
`peerDependencies` or `optionalDependencies` name, directly or through others, and otherwise in the alphabetical order of
the directories: `repo-rules` goes before `engine`. It stops at the first error, so a publish that stops half way leaves
no version that cannot be installed. Packages that need each other are the exception: whichever goes first cannot be
installed until the other is published, so a failure between them leaves that gap until the same tag is run again. Re-run
the failed job.

A canon whose packages live in a private registry calls `canon-publish-registry.yml` (inputs `registry` and
`registry-scope`, secret `registry-token`; without it the token of the run is used, which is right for GitHub Packages
only) in place of `canon-publish.yml`: the same action, another permission (`packages: write` and no `id-token`).

Publishing the engine starts no rollout: this repository holds no canon.

### The GitHub Release

After a `publish` that a tag push started and that succeeded, `github-release.yml` runs by itself. It calls
`canon-github-release.yml`, which writes the GitHub Release of the tag from the changelogs, see
[GitHub Release](workflows.md#github-release). To write it for an earlier tag, or again:

```bash
gh workflow run github-release.yml -f tag=vX.Y.Z
```

A red run does not undo the release: the packages are already published. Read the log, fix the cause and run the
command above. A cause that is in the changelogs of the tag stays there, because the text is taken from the tag; write
that release by hand.

## Rollout

The code of a rollout lives here, in the reusable workflows every canon repository calls after its own `publish`. The
canon of the author is released from [`alxwlw/canon`](https://github.com/alxwlw/canon), and so is its rollout.

`canon-rollout.yml` takes the version, the App credentials and the inputs `wave-size` and `wave-pause-minutes`, which the
caller fills from its repository variables `ROLLOUT_WAVE_SIZE` and `ROLLOUT_WAVE_PAUSE_MINUTES`. It runs
`stack-engine rollout` with the engine of its own commit. The command reads the command of the canon from its canon package and signs a JWT for the
GitHub App, walks its installations with their installation tokens, and dispatches `<command>-sync.yml` with the version
as input, on the default branch of every consumer. A consumer is a repository of an installation that is not archived,
not disabled and has this workflow active, so each canon reaches its own consumers only; there is no list to join. An
installation the account owner suspended is skipped on purpose and is not counted.

Besides `--list`, which lists instead of dispatching, and `--help` (`-h`) and `--version`, which answer without a
rollout, the command takes no arguments: any other argument is a usage error (exit code 2) raised before the first
request, so a mistyped flag never starts a real rollout. A repository without a canon package, with two of them or with
an unreadable `canon/settings.json` is refused before the first request too.

The dispatches go out in waves: `ROLLOUT_WAVE_SIZE` consumers at a time (default 4), with a pause of
`ROLLOUT_WAVE_PAUSE_MINUTES` between waves (default 15, `0` for none). A token of an installation lives an hour, so
every wave after the first takes new ones. Each dispatch opens a sync PR whose CI runs on the consumers' shared runners;
all of them at once overloaded that machine, and tests with a time limit failed from load, not from the release. An
unset variable means the default; a value that is not a whole number (or a size below 1) stops the command before the
first request. The job's `timeout-minutes: 120` covers eight waves. With more than one wave the log adds a counter line
per wave and per pause (`wave 2/4: dispatched 4, failed 0`, `pause 15 min before wave 3/4`); the Job Summary keeps the
single total line.

The log carries counters only, because a canon repository can be public:
`installations: 2, consumers: 3, dispatched: 3, failed: 0`. `failed` counts every installation whose token or repository
list could not be read, every repository whose workflow could not be read and every failed dispatch; the message of each
is dropped, because it can name the consumer. A run with `failed > 0` or with `consumers: 0` ends red.

On the consumer side the reusable `sync.yml` runs `bunx <canon package>@X.Y.Z sync-pr` right away: the registry was
already waited for in `publish`. Before `pnpm install`, `stack sync-pr` waits (12 attempts, 10 s apart) for every Own
package, the own entries of the canon's `dev` catalog and the own dependencies of the canon package; then it opens the
PR. If a consumer's runner sees the registry later than the publisher did, `bunx` exits with code 1 before anything is
changed. The log says `No version matching "X.Y.Z" found for specifier "<package>" (but package exists)`, or, when the
version is listed and its tarball is not served yet, `GET <tarball URL> - 404`. Re-run that consumer:

```bash
gh workflow run <command>-sync.yml -R acme/app -f version=X.Y.Z
```

### VERSION arrives with the tag prefix

For a tag push, `github.event.workflow_run.head_branch` is the tag name (`v1.2.3`), not the bare version. The
`rollout.yml` of a canon repository passes it (or the `version` of a manual run) to `canon-rollout.yml`, which puts it
into `VERSION`, and `stripTagPrefix` in `packages/engine/src/release.ts` removes the leading `v` and throws on anything
that is not a semver version. Without that, the consumer's `sync.yml` would ask `bunx` for a version with the prefix,
which does not exist, so every consumer would fail; and a stray ref such as `main` would be fanned out to every consumer.

### Why the rollout job skips install

`canon-rollout.yml` calls the setup action with `install: false`. The job holds the App private key, so it must not run
third-party code from `node_modules`; it also starts faster. That is why everything `stack-engine` imports statically
from its entry `packages/engine/src/author-bin.mjs` is `node:*` modules and engine files with the same property, among
them `rollout.ts`, `registry.ts` (the registry wait) and `npmrc.ts` (the registry and the token of a package), the last
two shared with the canon command. `schema` and `create` need the installed readers of the canon, so `schema-file.ts`
and `create.ts` are imported only when these commands run. A test in `packages/engine/src/release.test.ts` keeps the
graph closed, and one in `tests/release.test.ts` keeps `rollout.ts` on it.

## Move the floating v1 tag

The `v1` tag of this repository moves what others take from it: the reusable workflows `check.yml`, `gates.yml`,
`sync.yml`, `renovate.yml` and `renovate-post-sync.yml` (`@v1`), `canon-publish.yml`, `canon-publish-registry.yml`,
`canon-rollout.yml` and `canon-github-release.yml` (since 1.30.0), which canon repositories call the same way (each
takes the engine and its actions from its own commit), the setup action, the sidecar action, and the files in
`renovate/`, which forward to the presets of `alxwlw/canon` for the repositories that still name the former address. This
repository calls
`canon-publish.yml`, `canon-github-release.yml` and `renovate.yml` by local path, so its own publish, GitHub Release and
bot do not wait for the tag. After a release within major 1 the tag has to move to it.

Do it only when `publish` is green and `npm view <package>@X.Y.Z version` answers for **both** packages: a canon written
by `create` of the new version calls these workflows at `v1`.

Before the move, run the tests of the canon of the author against the release. It calls what is about to move, and
`v1` moves for its consumers at once. Run them in a clone of `alxwlw/canon` at its own `v1`, outside this repository,
and in place of `/path/to/stack` give the absolute path of a tree of this repository at the release commit:

```bash
canon="$(mktemp -d)"
git clone --branch v1 https://github.com/alxwlw/canon "$canon"
(
  cd "$canon" &&
    export PROTO_TRUSTED_PATHS="$canon" STACK_PRODUCT_DIR=/path/to/stack &&
    proto install && pnpm install --frozen-lockfile && bun test
)
status=$?
rm -rf "$canon"
(exit "$status")
```

- A red `product-calls` or `product-history` test: do not move the tag. A consumer of the canon would break.

The CI job `canon-contract` of this repository runs both on every PR.

Then move the tag:

```bash
old="$(git ls-remote --tags origin refs/tags/v1 | awk '$2 == "refs/tags/v1" { print $1 }')"
test -n "$old"
git tag -f -a v1 -m v1 'vX.Y.Z^{commit}'
git push --force-with-lease="refs/tags/v1:$old" origin refs/tags/v1
git ls-remote origin 'refs/tags/v1^{}' 'refs/tags/vX.Y.Z^{}'
```

The last command must print the same SHA twice. The lease makes the push fail if someone moved `v1` since you read it.

A sync run started before the move uses the previous `sync.yml`. That is intended: the version of the canon comes from
the dispatch input, not from the tag. `sync.yml` at `v1` runs the `sync-pr` command of the canon package; every
version of `@alxwlw/canon` has it.

## A new major

A new major gets its own floating tag (`v2`) and a new literal wherever `@v1` names this repository. Find the places
with `git grep -n '@v1'`: the template of a canon repository (`packages/engine/template/`), `check.yml`, `gates.yml`,
`sync.yml` and `renovate-post-sync.yml`, `docs/canon-author.md`, `docs/workflows.md`, the tests that pin the literal,
the README, `GLOSSARY.md` and this file. Move the literal and the tag in the same release. The canon of the author calls
`@v1` in its own files; it moves to the new major with a release of its own.

`#v1` in `renovate.json5` and in the files of `renovate/` is a tag of `alxwlw/canon` and does not follow this major. A
repository that still names the former address of a preset names it at `v1` of this repository, and that tag stays where
the last release of major 1 left it.

## After a release

- Renovate in `alxwlw/canon` brings the new engine and `@alxwlw/repo-rules` in a PR of their own, the group `engine`, a
  day after the release. A patch merges by itself once its checks are green.
- Consumers of the canon get the new engine with the next release of the canon.
- A canon of someone else updates when its author changes the version: see
  [Updating the engine](canon-author.md#updating-the-engine).

## Repository settings

What protects `main` and the version tags is set in the repository, not in a file of it. This section holds what is set
and the commands that set it. Every command needs admin rights on the repository.

The ruleset `main`: a change comes through a pull request, which needs no approval; the required checks are the jobs of
`ci.yml` and `check / build` of `site-docs.yml`, which all run on every pull request; a force push and the deletion of
the branch are refused. The branch does not have to be up to date with `main` to merge. A test keeps the list equal to
the jobs, so a job that is added, removed or renamed changes this file, and then the ruleset. `check / build` is the
exception: the job `build` belongs to the workflow of the site, called at `@main`, and a rename there leaves the check
pending, see [When a required check hangs](#when-a-required-check-hangs).

```json
{
	"name": "main",
	"target": "branch",
	"enforcement": "active",
	"conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
	"rules": [
		{ "type": "deletion" },
		{ "type": "non_fast_forward" },
		{
			"type": "pull_request",
			"parameters": {
				"required_approving_review_count": 0,
				"dismiss_stale_reviews_on_push": false,
				"require_code_owner_review": false,
				"require_last_push_approval": false,
				"required_review_thread_resolution": false
			}
		},
		{
			"type": "required_status_checks",
			"parameters": {
				"strict_required_status_checks_policy": false,
				"required_status_checks": [
					{ "context": "ci" },
					{ "context": "canon-contract" },
					{ "context": "setup-action" },
					{ "context": "setup-action-bare" },
					{ "context": "sidecar-action" },
					{ "context": "sidecar-action-container" },
					{ "context": "check / build" }
				]
			}
		}
	]
}
```

The ruleset `version tags`: a tag of a release is neither moved nor deleted. Creating one is free, and `v1` does not
match the pattern, so [the move of `v1`](#move-the-floating-v1-tag) works as before. A version tag pushed to the wrong
commit can be neither moved nor deleted: switch this ruleset off, delete the tag and switch it on, with the commands of
[When a required check hangs](#when-a-required-check-hangs).

```json
{
	"name": "version tags",
	"target": "tag",
	"enforcement": "active",
	"conditions": { "ref_name": { "include": ["refs/tags/v*.*.*"], "exclude": [] } },
	"rules": [{ "type": "update" }, { "type": "deletion" }]
}
```

Neither ruleset names anyone who may bypass it: the rules hold for the owner too. Save each block to a file of its own
and create the rulesets from them:

```bash
gh api -X POST repos/alxwlw/stack/rulesets --input <file of the ruleset main>
gh api -X POST repos/alxwlw/stack/rulesets --input <file of the ruleset version tags>
```

To change a ruleset that exists, take its id from `gh api repos/alxwlw/stack/rulesets` and send the file with
`gh api -X PUT repos/alxwlw/stack/rulesets/<id> --input <file>`.

The other settings: workflows of a pull request from any outside contributor wait for approval, not only those of a
first-time one; private vulnerability reporting is on ([SECURITY.md](../SECURITY.md)); the wiki is off; the repository
has a link to the site and topics.

```bash
gh api -X PUT repos/alxwlw/stack/actions/permissions/fork-pr-contributor-approval \
  -f approval_policy=all_external_contributors
gh api -X PUT repos/alxwlw/stack/private-vulnerability-reporting
gh api -X PATCH repos/alxwlw/stack -F has_wiki=false -f homepage=https://alxwlw.com/docs/stack
gh api -X PUT repos/alxwlw/stack/topics \
  -f 'names[]=toolchain' -f 'names[]=config-sync' -f 'names[]=monorepo' -f 'names[]=coding-agents' \
  -f 'names[]=drift' -f 'names[]=ci' -f 'names[]=pnpm' -f 'names[]=bun'
```

### When a required check hangs

A required check that no run reports stays pending and blocks every merge. Switch the ruleset off, merge the fix and
switch it on again:

```bash
gh api -X PUT repos/alxwlw/stack/rulesets/<id> -f enforcement=disabled
gh api -X PUT repos/alxwlw/stack/rulesets/<id> -f enforcement=active
gh api repos/alxwlw/stack/rulesets/<id>
```

The last command shows that the ruleset is `active` and has its rules.

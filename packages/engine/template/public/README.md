# `__PACKAGE__`

A canon: the config files, CI workflows and pinned versions a family of repositories shares. A repository takes them with
`__COMMAND__ sync`, `__COMMAND__ check` turns its CI red when it drifts from them, and every release opens a pull request
in each consumer, a repository that takes the canon.

The canon itself is `packages/canon/canon`: the files in `files/`, where each one goes in `manifest.json`, versions of
packages in `catalogs.json`, rules in `settings.json`. After a change there run `pnpm exec keepcanon schema`: it
rewrites the JSON schema of the config file that a consumer gets, and CI compares it.

`files/agents.md` is what coding agents read in a consumer: `__COMMAND__ sync` adds it as a block to AGENTS.md, or to
CLAUDE.md where a repository has that file and no AGENTS.md, and keeps it up to date where it stands. Add your style
and stack there, one statement per rule;
[Instructions for agents](https://github.com/alxwlw/keepcanon/blob/main/docs/canon-author.md#instructions-for-agents) says
how.

The steps below lead to the first release and the first consumer. You need git, Node, pnpm, Bun and the
[GitHub CLI](https://cli.github.com), signed in with `gh auth login`. With [proto](https://moonrepo.dev/proto)
`proto install` brings Node, npm, pnpm and Bun at the versions of `.prototools`. Read that file and run
`proto trust .prototools` first, here and later in a repository where `sync` has written one: otherwise proto warns that
it has not been trusted and does not apply its `proto` version. On a minimal Linux, such as a container, Node may then
not start without the system library `libatomic.so.1`: on Debian and Ubuntu, install `libatomic1`. Before you publish
anything, you can
[try the canon on a copy of a repository](https://github.com/alxwlw/keepcanon/blob/main/docs/canon-author.md#try-the-canon-before-you-publish-it),
without accounts.

## 1. Push this repository

In this directory:

```bash
git init -b main
pnpm install
git add .
git commit -m 'feat: the first version of the canon'
gh repo create __REPO__ --public --source . --push
```

While a version of a package is less than a day old, a fresh engine for one, `pnpm install` adds it to
`minimumReleaseAgeExclude` in `pnpm-workspace.yaml`. `git add .` has taken those lines into the commit. Leave them there:
without them CI refuses that version.

The repository is public because npm records where a package was built only for a public one. Go on when the `ci`
workflow is green.

## 2. Create the bot

The pull requests come from a GitHub App of your own. Open the link for the kind of account `__OWNER__` is. The form is
filled in, permissions included:

- [organization](https://github.com/organizations/__OWNER__/settings/apps/new?name=__COMMAND__-canon-bot&url=https://github.com/__REPO__&public=false&webhook_active=false&actions=write&contents=write&pull_requests=write&workflows=write)
- [personal account](https://github.com/settings/apps/new?name=__COMMAND__-canon-bot&url=https://github.com/__REPO__&public=false&webhook_active=false&actions=write&contents=write&pull_requests=write&workflows=write)

Change the name if it is taken: it has to be the only one on GitHub. On the page of the new App note the **App ID**.
Then make a private key: the message at the top of that page links to **Key pairs**, later found under **Credentials** in
the left menu of the App, and **New key** there downloads the file. Save it as `bot.pem` in this directory; git ignores
it.

Give both to this repository. The first command asks for the App ID:

```bash
gh secret set __PREFIX___BOT_APP_ID --repo __REPO__
gh secret set __PREFIX___BOT_PRIVATE_KEY --repo __REPO__ < bot.pem
```

## 3. Claim the name on npm

A release publishes without a token: npm trusts the workflow `publish.yml` of this repository. The trust can be set up
only for a package that exists, so a stub goes out by hand first. You need the right to publish `__PACKAGE__`,
two-factor authentication on your npm account and npm 11.15 or later, which `proto install` brings. A name of the form
`@scope/name` needs its scope first: your npm user name, or an
[organization](https://www.npmjs.com/org/create).

```bash
npm login
pnpm exec keepcanon version 0.0.0-bootstrap.0
npm publish ./packages/canon --tag bootstrap --provenance=false
pnpm exec keepcanon version 0.1.0
npm trust github __PACKAGE__ --file publish.yml --repo __REPO__ --allow-publish
```

Do the next step right away: npm drops a trust that no release has used within two days.

## 4. Release

```bash
git tag -a v0.1.0 -m v0.1.0
git push origin v0.1.0
```

The `publish` workflow repeats the checks, publishes the version to npm and waits until it can be installed. Then the
`rollout` workflow sends it to the consumers. This first time it ends red with `consumers: 0`, because there
are none yet.

For a later release run `pnpm exec keepcanon version 0.2.0`, commit and push that, then tag `v0.2.0`.

## 5. Connect a repository

A repository of `__OWNER__` with a `package.json` and pnpm 10.12.1 or later; below it is `__OWNER__/app`. Install the bot
on it (**Install App** on the page of the App, then **Install**, **Only select repositories** and `app`) and give it the
secrets, still from this directory:

```bash
gh secret set __PREFIX___BOT_APP_ID --repo __OWNER__/app
gh secret set __PREFIX___BOT_PRIVATE_KEY --repo __OWNER__/app < bot.pem
```

The release is minutes old, and not only your canon: the engine it uses can be less than a day old too. If
`pnpm-workspace.yaml` of `__OWNER__/app` sets `minimumReleaseAge`, or the repository is still on pnpm 10, first add these
three packages to `minimumReleaseAgeExclude` in that file: pnpm refuses them otherwise. On pnpm 10 without a delay of its
own, `pnpm add` still passes, and a later `pnpm install` fails, the one after `sync` or the one in CI: `sync` moves the
repository to the pnpm of the canon, which refuses them.

```yaml
minimumReleaseAgeExclude:
  - '__PACKAGE__'
  - '__ENGINE__'
  - '@alxwlw/repo-rules'
```

With proto, the tools that run here may not run in `__OWNER__/app`: proto picks the version of a tool by the directory,
and that repository may have no `.prototools` before the first `sync`. First give each of `node`, `pnpm` and `bun` a
version for the whole machine, the one in the `.prototools` of this repository, with
`proto pin node <version> --to global` and the same for `bun` and `pnpm`. That changes your settings of proto, not a
repository. In `__OWNER__/app`, run `proto install node`, `proto install pnpm` and `proto install bun`, in this
order: they install the versions that a file of that repository asks for, in its `.prototools`, `packageManager` or
`.nvmrc` for one. Where no file of it names a tool, proto installs the latest version of that tool, and `node`, `pnpm`
and `bun` still run the version you set for the whole machine. `sync` then pins the version of the canon.

Then, in the root of `__OWNER__/app`:

```bash
pnpm add -D --save-catalog-name=dev __PACKAGE__ oxlint
pnpm exec __COMMAND__ init --profile node
pnpm exec __COMMAND__ check
```

In the root of a pnpm workspace `pnpm add` also takes `-w`.

This `check` is red, and nothing has changed yet: it lists what `sync` is going to change. What its last line counts as
"to fix by hand" `sync` leaves alone, an `engines.node` that the node of the canon does not satisfy for one: fix that by
hand before the last `check`. `sync` writes each file of the canon whole, over your `.editorconfig` or `.oxlintrc.json`
if you have one (in `AGENTS.md` or `CLAUDE.md` only the block of the canon), and sets a `packageManager` that names
another pnpm, older or newer, to the pnpm of the canon. The canon replaces your `.editorconfig` whole, on purpose: it
holds the style of every repository. To keep an indentation of your own, hold the file with an exception, or change the
file in the canon. `pnpm add` takes the newest `oxlint`: a `catalog-drift` line
about it means that `sync` sets the version of the canon, even an older one. To keep something of your own, name it with
a reason in the
`exceptions` list of `.__COMMAND__.jsonc`, which `init` wrote empty, before `sync`. For example:

```jsonc
{
	"exceptions": [
		{ "file": ".editorconfig", "reason": "this repository keeps its own indentation" },
		{ "file": ".prototools", "reason": "this repository stays on its pnpm for now" },
	],
}
```

The exception on `.prototools` holds `packageManager` too. The repository then keeps its own `.prototools`, and CI
installs the tools from it, so it has to name `node`, `pnpm` and `bun`. If there is none, copy
`packages/canon/canon/files/prototools` of this repository there, delete its first line, which says that `sync` writes the
file, and set its `pnpm` to the version the repository uses.
[Exceptions](https://github.com/alxwlw/keepcanon/blob/main/docs/cli.md#exceptions) says what else can be held.

```bash
pnpm exec __COMMAND__ sync
pnpm install
pnpm exec oxlint --disable-nested-config
pnpm exec __COMMAND__ check
```

Fix what the linter finds before you commit. If that is too much for now, hold both files of the linter until the code is
fixed. `sync` has written them, so in the same change delete `.github/workflows/__COMMAND__-lint.yml`, and restore your
own `.oxlintrc.json` or delete the new one:

```jsonc
{
	"exceptions": [
		{ "file": ".oxlintrc.json", "reason": "the findings are not fixed yet" },
		{
			"file": ".github/workflows/__COMMAND__-lint.yml",
			"reason": "the findings are not fixed yet",
		},
	],
}
```

Add these two to the entries the list already has. Once the code is fixed, remove them, and `sync` brings both files.

Commit the result and merge it into the default branch: from then on `__COMMAND__-check.yml` and `__COMMAND__-lint.yml`
guard the repository, and the next release opens a pull request in it.

Delete `bot.pem` when you are done. GitHub makes another key when the next repository needs one.

The [author's guide](https://github.com/alxwlw/keepcanon/blob/main/docs/canon-author.md) explains these choices and what
comes later: rollouts, repositories without `package.json`, pinning and engine updates.

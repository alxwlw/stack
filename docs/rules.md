# Rule groups

A rule group is an extra check of `stack check`. The engine has three: `peers`, `repo-rules` and `guardrails`. This
document continues [Commands and the config file](cli.md) on the same example, the author's canon: the command is
`stack` and the config file of a repository is .stack.jsonc. A canon made by `stack-engine create` has a command and a
config file of its own name: read `stack` and .stack.jsonc as yours. The words used here are defined in the
[glossary](../GLOSSARY.md).

A canon decides which of these groups it offers, by listing them under `groups` of its settings (see
[Findings](cli.md#findings)), and a repository switches one on in `with` of its config file. The groups of the author's
canon are listed in [alxwlw/canon](https://github.com/alxwlw/canon). The findings of a rule group have no exception: to
turn a gate off, drop its group from `with`.

## Peer dependencies

A peer dependency that a repository does not declare itself is resolved by pnpm from whatever the lock file happens to
hold. When a lock file refresh moves that peer to another major, nothing says so: `pnpm install --frozen-lockfile` stays
quiet, and every version the diff shows can look fine. `pnpm peers check` sees it. The `peers` group makes it a gate of
`stack check`, measured against a baseline of the issues the repository already has:

```bash
# .stack.jsonc: "with": ["peers"]
npx stack peers-baseline --init   # once: record what is already there
git add .stack-peers-baseline.json
```

The baseline file is named after the command of the canon. `check` runs `pnpm peers check --lockfile-only --json` in the
repository root. It reads the lock file alone, with no install, so `pnpm-lock.yaml` must exist. Three findings come out of
it:

| Code                  | When                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `peer-dependency`     | an unmet, missing or conflicting peer that the baseline does not record; with no baseline file, every issue                    |
| `stale-peer-baseline` | a baseline entry that pnpm no longer reports: drop it, or the same issue could come back unnoticed                             |
| `peers-unavailable`   | no `pnpm-lock.yaml`, or pnpm gave no usable answer (it did not start, failed, or printed something other than its JSON report) |

`peers-unavailable` is never read as clean. A baseline file that does not parse is an `unreadable-file` finding, not an
empty baseline.

An entry is keyed by the importer (the workspace package), the peer, the kind (`unmet`, `missing` or `conflict`), for
`unmet` and `missing` the package that declares the peer, and for `unmet` the line of the version found: the major,
`0.minor` below 1.0, `0.0.patch` below 0.1, with pre-release and build tags dropped. The version of the declaring package
is not part of the key, and of the version found only its line is. So a routine lock file refresh adds no noise, while a
peer that moves to another line gets a new key and fails the check.

The command that writes the baseline, its flags and exit codes are described in
[`stack peers-baseline`](cli.md#stack-peers-baseline). It records new issues only with `--init` or `--allow-grow`, so
accepting a new issue is a visible change of the baseline in the diff of a pull request. A
[sync pull request](cli.md#sync-pull-request) drops fixed entries on its own in a repository with a root `package.json`,
after the install, and commits the baseline with the rest of the canon; new entries stay findings for the CI of the pull
request.

## Repo rules

The `repo-rules` group makes `stack check` run the `check` and `diff` commands of `@alxwlw/repo-rules` in process and turn
their results into findings; without the group `stack check` does not call repo-rules. The rules are the version that the
engine depends on: the package does not have to be in the manifests of the repository, and a copy that the repository
declares itself is not used by the group. The rules themselves, their baseline and their configuration are described in
[the README of `@alxwlw/repo-rules`](../packages/repo-rules/README.md).

```bash
# .stack.jsonc: "with": ["repo-rules"]
npx stack repo-rules baseline --init   # once: record what is already there
git add .repo-rules-baseline.json
```

Without a baseline file every violation of the current rules is a finding. Three findings come out of the group:

| Code                        | When                                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `repo-rules-violation`      | a place breaks a rule and the baseline does not cover it, or `diff` finds a violation in the branch                      |
| `stale-repo-rules-baseline` | a baseline entry is higher than reality; lower it with `stack repo-rules baseline`                                       |
| `repo-rules-unavailable`    | a call did not run or its answer cannot be read (a baseline that does not parse, a directory outside git, no merge-base) |

`repo-rules-unavailable` is never read as no drift.

The `diff` part compares the branch with a base. `--base <ref>` of `stack check` names it. Without the flag, in a
`pull_request` or `pull_request_target` job of GitHub Actions the base is `origin/$GITHUB_BASE_REF` (an empty variable
there is `repo-rules-unavailable`), and otherwise, on other events and locally, the part is skipped with a note on stderr.
A note never changes the exit code.

The group checks the whole git repository that holds the `--repo` directory, and the paths in findings are relative to the
git root.

In a pull request job the reusable workflow `check.yml` fetches the history that this part needs; see [History
in pull requests](workflows.md#history-in-pull-requests). The step that fetches it runs on `pull_request` only.

A repository that already wires repo-rules by hand keeps the same baseline file. The version of the engine may find more
than the copy of the repository did: `stack repo-rules baseline --allow-grow` records the growth, and it shows in the diff
of the pull request.

A [sync pull request](cli.md#sync-pull-request) lowers the fixed entries of this baseline, so that an entry that the new
rules or the rewritten canon files no longer need leaves it in the same commit. An entry that grew and a new violation are
not recorded: they stay findings for the CI of the pull request. When the step fails (a baseline file that does not parse,
for one), `stack sync-pr` prints one line on stderr and goes on; for that file `stack check` on the pull request reports
`repo-rules-unavailable`.

## Guardrails

The `guardrails` group makes `stack check` run six tools (actionlint, shellcheck, gitleaks, hadolint, markdownlint-cli2
and yamllint) on the files git tracks, gitleaks also on the commits of a pull request, and turn their violations into
findings. It also checks the [hygiene of the workflow files](#workflow-hygiene). Without the group no tool is run, no
workflow is checked and nothing changes in the output.

Before adding the group to `with`, run the tools by hand ([Running the tools by hand](#running-the-tools-by-hand)), fix
what they report or hold it with the means of the tool itself, and add the keys of
[workflow hygiene](#workflow-hygiene) to your own workflow files. An exception in the config file does not hold these
findings. Before the first run there is no note to take a version from: yamllint's is `YAMLLINT_VERSION` in
[`guardrails-yamllint.ts`](../packages/engine/src/guardrails-yamllint.ts), markdownlint-cli2's is the dependency of
`@alxwlw/stack-engine`.

```bash
# .stack.jsonc: "with": ["guardrails"]
proto trust     # locally, first: trust the .prototools of the repository
proto install   # locally: the versions pinned in .prototools
```

Trust comes first: proto does not load the plugins that an untrusted `.prototools` names. `proto install` run before
`proto trust` leaves out the tools that come from a plugin, and `check` reports them as `guardrails-unavailable`. With
the `CI` environment variable set, proto trusts every config itself.

### Inputs

The inputs of the six tools are the tracked files of the working tree. Untracked files, ignored files, symlinks and
submodules are not checked, nor is a worktree inside the repository; a directory outside git is `guardrails-unavailable`.
The file sets:

- actionlint: the workflow files directly under `.github/workflows`;
- shellcheck: `*.sh` and `*.bash` files, and files with no extension whose first line is a shebang for sh, bash, dash or
  ksh (also through `env`). shellcheck runs without `-x`;
- gitleaks: every tracked file;
- hadolint: the tracked Dockerfiles in any directory, under the names that the
  [copies of pins](cli.md#versions-in-dockerfiles-and-workflows) know (the bare name, with a suffix or with a prefix);
- markdownlint-cli2: it runs when there are tracked `*.md` or `*.mdx` files, and the `globs` of its config select what it
  lints;
- yamllint: it runs when there are tracked `*.yaml` or `*.yml` files, on the whole tree, and its config selects the files it
  lints; by default the config file .yamllint is one of them.

gitleaks, hadolint, markdownlint-cli2 and yamllint run in a temporary copy of the tracked files, so the configs of the
repository, the `[extend]` of the gitleaks config, the ignore files and the paths in findings are the same as in the
repository, while untracked and ignored files (a local `.env`, a worktree inside the repository) are never read, and an
untracked config or ignore file has no effect on this copy. The copy is removed when the run ends. The scan of the
[commits](#commits-of-a-pull-request) reads the repository itself.

A tool with no files is not run, and its binary, uv and the runner are not looked up. actionlint is needed only when there
are workflow files; shellcheck is needed when there are scripts or workflow files, because actionlint runs the pinned
shellcheck on the `run:` steps.

### Versions and binaries

The version of a tool comes from one of three places:

- actionlint, shellcheck, gitleaks and hadolint: the pin in the `.prototools` of the repository; a missing pin is
  `guardrails-unavailable`;
- markdownlint-cli2: the exact dependency of `@alxwlw/stack-engine`. It runs as a library through a runner script of the
  engine, under the same bun as `stack`, started with `--no-install` and with an empty bun config, so the `preload` of the
  bun config file of a repository does not run;
- yamllint: the exact version `YAMLLINT_VERSION` in
  [`guardrails-yamllint.ts`](../packages/engine/src/guardrails-yamllint.ts), with its dependencies pinned beside it
  (`PYYAML_VERSION`, `PATHSPEC_VERSION`). It runs through uv (`uv tool run`) at the `uv` pin of `.prototools`; the Python
  interpreter is not pinned. The first run downloads the packages from PyPI; with no network and an empty cache the tool
  is `guardrails-unavailable`.

The binary of a proto tool, and of uv, comes from the variable `ACTIONLINT_BIN`, `SHELLCHECK_BIN`, `GITLEAKS_BIN`,
`HADOLINT_BIN` or `UV_BIN` when it is set and not empty, otherwise from `proto bin`. Its version must equal the pin, so
neither a stale variable nor another version that `proto bin` resolves is read as clean. shellcheck also runs inside
actionlint, on the `run:` steps of the workflows, at the pinned version (when shellcheck is unavailable, actionlint runs
without it); pyflakes inside actionlint is switched off.

### What the repository provides

The configs and pins are a choice of the canon, which may seed them; the checks read these files:

- `.prototools` in the root, with the pins named above;
- yamllint: a config file in the repository root among the tracked files (`.yamllint`, or the same name with the suffix
  .yaml or .yml, looked for in this order) whenever there are YAML files. Without one the tool is
  `guardrails-unavailable`, because yamllint would otherwise look for a config upward from the copy and in the home
  directory;
- markdownlint-cli2: a tracked config with `globs` in the repository root, named .markdownlint-cli2.jsonc,
  .markdownlint-cli2.yaml, .markdownlint-cli2.cjs or .markdownlint-cli2.mjs (the first of these when there are several).
  A config of plain markdownlint, such as .markdownlint.json, does not carry `globs`, and package.json is not read for
  them. Without `globs` the tool is `guardrails-unavailable`. `stack` switches `fix` off, also when the config turns it
  on, so no file is rewritten. A rule from a package (customRules by a package name) is not found in the copy, because the
  runner does not install packages: the tool is `guardrails-unavailable`;
- hadolint: a config file is optional, .hadolint.yaml or .hadolint.yml (the first when there are both). It is read only
  from the repository root, among the tracked files; the home directory and the XDG config directory are replaced by an
  empty one, so no other config is read. A config that does not parse is `guardrails-unavailable`, not the default config;
- gitleaks: the file .gitleaks.toml in the root; without one gitleaks uses its own default rules.

### Commits of a pull request

Besides the files, gitleaks scans the commits from the merge-base of `HEAD` and the base branch up to `HEAD`, so a secret
that a pull request adds and a later commit removes is still found. The base is chosen like this:

- `--base <ref>` of `stack check`, when given;
- in a `pull_request` or `pull_request_target` job of GitHub Actions, `origin/<base branch>`;
- otherwise the scan is skipped, with a note: no range is known.

A pull request job whose clone has no history of the base (no `origin/<base branch>`, no merge-base) is
`guardrails-unavailable` with target `gitleaks commits`, never a clean result. The reusable `check.yml` fetches that
history; see [History in pull requests](workflows.md#history-in-pull-requests). The scan of the commits also does not run
when there is no tracked file or the scan of the files is unavailable.

The finding of a commit reads
`guardrails-violation: <path>:<line> — gitleaks <rule>: <description> (commit <12 hex digits>)`.

### Secrets in the output and holding a finding

`stack` never prints the value of a secret: gitleaks runs with `--redact`, and from its report `stack` reads only the
rule, the file, the line, the description and the commit. To hold a finding use the means of gitleaks itself: the comment
`# gitleaks:allow` on the line, the fingerprint of the finding in `.gitleaksignore` in the repository root, or an
allowlist in the gitleaks config of the repository. The variables `GITLEAKS_CONFIG` and `GITLEAKS_CONFIG_TOML` are not
passed to gitleaks, so the environment cannot replace the config of the repository. gitleaks reads the ignore file from
the root also when it scans commits, so an untracked ignore file holds a finding of a commit locally and does not in CI.

`stack` also sets the git config for the scan (`color.ui` and `color.diff` to `never`, `format.pretty`, `log.date` and
`log.abbrevCommit` to their defaults): coloured output would hide a secret from gitleaks, and another log format would
drop the commit of a finding. Any `ERR` or `FTL` line in the stderr of gitleaks is `guardrails-unavailable` with target
`gitleaks`, or `gitleaks commits` for the scan of the commits, even with exit code 0.

The other tools are held by their own means too: hadolint by its inline directives in the Dockerfile and by the `ignored`
and `override` lists of its config file; markdownlint-cli2 by its inline comments and by the ignore options of its config;
yamllint by its inline directives and by the ignore options of its config.

`stack` removes the variables `HADOLINT_*`, `YAMLLINT_CONFIG_FILE` and `SHELLCHECK_OPTS` from the environment of the
tools: the first change the levels, the ignores and the output of hadolint, the second replaces the yamllint config, the
third changes the threshold and flags of shellcheck, and a setting of the environment of the caller would make the run
differ from the run of a neighbour. The `UV_*` variables stay: the proxy, mirror and cache settings of uv are needed in
CI.

### The threshold

The threshold is the output of a tool after the decisions of the repository about a single rule: `error` and `warning`
are findings, `info` and `style` are not, also for the shellcheck inside actionlint. actionlint and gitleaks have no such
levels for their own findings: each one counts.

- markdownlint-cli2: a rule set to the severity `warning` is a finding too.
- hadolint: the `failure-threshold` of its config has no effect, while its `override` and `ignored` lists do.
- Scripts: the shellcheck config file and directives in the code apply. A shellcheck config file above the repository
  root, such as one in the home directory, is still read by shellcheck; it is not part of the repository.
- Workflows: only directives in the code and the ignored paths in the actionlint config apply to the shellcheck findings:
  actionlint runs shellcheck without reading its config file.

### Findings and notes

Three findings come out of the group:

| Code                     | When                                                                                                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `guardrails-violation`   | a tool reports a violation at or above the threshold; the line reads `guardrails-violation: <path>:<line> — <tool> <rule>: <message>`, without `:<line>` when the tool gives no line   |
| `guardrails-unavailable` | a tool did not run or its answer cannot be read (no pin, no binary, a binary of another version, a crash, output that does not parse, a directory outside git); never read as no drift |
| `workflow-hygiene`       | a workflow file lacks `timeout-minutes`, `permissions` or `concurrency`, or cannot be read; see [Workflow hygiene](#workflow-hygiene)                                                  |

Inside a git repository each tool also leaves one note on stderr: `guardrails <tool> <version>: <m> file(s),
<n> finding(s)`, `guardrails <tool>: skipped (no files)` or `guardrails <tool>: unavailable`. `<m>` counts the files of
the set above; for markdownlint-cli2 and yamllint the config selects the files, so the number linted can differ from the
count. After the six tools comes one more note, for the commits of a pull request:
`guardrails gitleaks commits <range>: <n> finding(s)`, `guardrails gitleaks commits: skipped (<reason>)`, for example
`skipped (no --base outside GitHub Actions)` or `skipped (not a pull request)`, or
`guardrails gitleaks commits: unavailable`. Outside git the tools leave no notes; the `guardrails-unavailable` finding
stands in for them. A note never changes the exit code.

### Running the tools by hand

To run the tools at the pinned versions:

```bash
proto run shellcheck -- <files>
proto run actionlint -- -shellcheck="$(proto bin shellcheck)" -pyflakes=
proto run gitleaks -- git --redact --log-opts="$(git merge-base origin/main HEAD)..HEAD"
proto run hadolint -- -f json --no-fail -- <Dockerfiles>
uv tool run -q --from yamllint==<version> --with pyyaml==<version> --with pathspec==<version> yamllint -f parsable -c <config> .
```

For yamllint and markdownlint-cli2 use the version of the note `guardrails <tool> <version>` of the run you want to
reproduce. The two `--with` versions are not in the note: take `PYYAML_VERSION` and `PATHSPEC_VERSION` from
`guardrails-yamllint.ts` of the engine version of that run (`stack --version` prints it). markdownlint-cli2 is run with
`npx markdownlint-cli2@<version>` in the repository, with `fix` off in its config. These commands read the working tree,
not the copy of the tracked files: untracked and ignored files are read too.

The gitleaks command above scans the commits of a branch. For the files there is no equal one:
`proto run gitleaks -- dir --redact .` reads untracked and ignored files too, which the group does not. The command for
commits reads the git config of the user: with `color.ui` or `color.diff` set to `always` it prints `0 commits scanned`
and `no leaks found`, which reads as clean, and with another log format it drops the commit of a finding. Run it with
colour off and the default format, for example with
`GIT_CONFIG_COUNT=3 GIT_CONFIG_KEY_0=color.ui GIT_CONFIG_VALUE_0=never GIT_CONFIG_KEY_1=color.diff
GIT_CONFIG_VALUE_1=never GIT_CONFIG_KEY_2=format.pretty GIT_CONFIG_VALUE_2=medium` in front.

These commands are for a plain shell. In an AI agent environment `proto bin` prints JSON lines instead of a path, and
actionlint then runs without shellcheck and reports nothing for the `run:` steps; there, `stack check` is the way to
reproduce the exact run.

### Workflow hygiene

Every workflow file directly under `.github/workflows` (composite actions and subdirectories are not workflows) declares
three keys. `timeout-minutes` is declared in every job that runs on a runner; a job with `uses:` is a call and is left
out, because GitHub does not accept the key there. `permissions` and `concurrency` are declared at the top level or in
every job. A workflow whose only trigger is `workflow_call` needs no `concurrency`: its caller sets the group. Only the
presence of a key is checked, not its value, and a key with no value does not count.

The rule reads the workflow files on disk, tracked or not, inside git or not, so an untracked workflow is checked locally
but not in CI.

There is one finding per file, listing what is missing:

```text
workflow-hygiene: .github/workflows/ci.yml — missing timeout-minutes (test, lint); permissions (top level, or in lint); concurrency (top level, or in test, lint)
```

A file that does not parse, or whose top level is not a mapping, is one finding too: `missing …` is replaced by
`cannot read: <reason>`. When a key is not needed, its value is the decision: `permissions: {}`, a timeout sized for a
long job, or a `concurrency` group with `${{ github.run_id }}` in it for a workflow that needs parallel runs.

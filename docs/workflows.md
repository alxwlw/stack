# Workflows and actions

`alxwlw/keepcanon` holds, next to the engine, the reusable workflows and actions that run a canon built on it in CI: the
check of a repository, the sync of a release, Renovate. This document describes what they do, on the example of the
author's canon: the command is `stack` and the config file of a repository is .stack.jsonc. A canon made by
`keepcanon create` has a command and a config file of its own name: read `stack` and .stack.jsonc as yours. See [Your
own canon](canon-author.md). Names that are the same for every canon keep `STACK` or `stack`, and you read them as they
are: the variables `STACK_REGISTRY_TOKEN` and `STACK_APP_SLUG`, the label `stack.sidecar`, the concurrency group
`stack-sync-<version>`. A consumer is a repository that takes a canon; this and the other words used here are defined in
the [glossary](../GLOSSARY.md). The command itself is described in [Commands and the config file](cli.md), the extra
checks in [Rule groups](rules.md).

The references below are at `@v1`, a tag that moves with each release of major 1. To fix what runs, see
[Pinning a commit instead of `@v1`](canon-author.md#pinning-a-commit-instead-of-v1).

## Reusable workflows

Call them as `alxwlw/keepcanon/.github/workflows/<file>@v1`.

| Workflow                     | What it does                                                             | Guide                                                  |
| ---------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------ |
| `check.yml`                  | checks that a repository has not drifted from its canon                  | [Check](#check)                                        |
| `gates.yml`                  | runs lint, format, typecheck and test through moon                       | [Gates](#gates)                                        |
| `sync.yml`                   | applies a release of the canon and opens a pull request                  | [Sync and rollout](#sync-and-rollout)                  |
| `renovate.yml`               | runs Renovate on a repository under a GitHub App                         | [Renovate](#renovate)                                  |
| `renovate-post-sync.yml`     | runs the post-sync script on Renovate branches and commits the result    | [Post-sync](#post-sync-on-renovate-branches)           |
| `canon-publish.yml`          | publishes the packages of a canon to npm                                 | [The first release](canon-author.md#the-first-release) |
| `canon-publish-registry.yml` | publishes the packages of a canon to a private registry                  | [The first release](canon-author.md#the-first-release) |
| `canon-rollout.yml`          | starts the sync in every repository of a canon, in waves                 | [Rollouts](canon-author.md#rollouts)                   |
| `canon-github-release.yml`   | writes the GitHub Release of a version from the changelogs, since 1.30.0 | [GitHub Release](#github-release)                      |

## Actions

Use them as `alxwlw/keepcanon/.github/actions/<name>@v1`.

| Action          | What it does                                                       | Guide                                                  |
| --------------- | ------------------------------------------------------------------ | ------------------------------------------------------ |
| `setup`         | installs the toolchain of `.prototools` and the dependencies       | [Setup action](#setup-action)                          |
| `sidecar`       | starts a service container next to a job and removes it afterwards | [Service containers](#service-containers)              |
| `canon-publish` | the release steps behind the two publish workflows                 | [The first release](canon-author.md#the-first-release) |

## Another canon

`check.yml`, `sync.yml` and `renovate-post-sync.yml` serve any canon package built on the engine. These inputs name it.
Their defaults are those of the author's canon, so a canon of your own passes `package`, `command` and `config` where the
workflow has them.

The registry inputs depend on what a consumer installs, not on where the canon is published:

- `registry`, with the secret `registry-token`: when the repository installs anything from a private npm registry, the
  canon package or a dependency of its own; otherwise they are left out.
- `registry-scope`, only together with `registry` (without it the job fails): when the canon package itself is in that
  registry, because `bunx` does not read the `.npmrc` of the repository.

A public canon can still pass `registry` and `registry-token` from a variable and a secret of the repository, so that a
repository opts in: with an empty `registry` no npmrc is written.

| Input            | Workflow                                          | Default         | What it is                                                                                                                                                        |
| ---------------- | ------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package`        | `check.yml`, `sync.yml`                           | `@alxwlw/canon` | the canon package `bunx` runs: `check` in a repository without pnpm, `sync-pr` in the sync                                                                        |
| `command`        | `check.yml`, `renovate-post-sync.yml`             | `stack`         | the command of the canon: run by `pnpm exec` in a repository with a pnpm workspace (`check.yml`); names the `<command>:post-sync` hook (`renovate-post-sync.yml`) |
| `config`         | `check.yml`                                       | .stack.jsonc    | the config file of the canon; its groups decide whether the history is fetched                                                                                    |
| `registry-scope` | `check.yml`, `sync.yml`, `renovate-post-sync.yml` | empty           | the scope of the canon package when it lives in a private registry; needed together with `registry`                                                               |

Versions of the author's canon before 1.30.0 were published as `@alxwlw/stack`: a caller that leaves `package` out and
needs such a version passes the former name itself.

The secrets are passed by the caller under names of its own: `app-id` and `app-private-key` of a GitHub App, and
`registry-token` for a private registry. Which workflow takes which is in
[Variables and secrets](#variables-and-secrets).

`keepcanon create` writes the check and sync workflows of a canon with its values filled in; those of a public canon
have no registry inputs and no registry token. The examples of this document are about one canon, `@acme/canon` with the
command `acme`, published in GitHub Packages, a private registry, so its caller examples pass the registry inputs each
workflow has. The check caller of `@acme/canon` reads:

```yaml
name: acme check
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
jobs:
  check:
    uses: alxwlw/keepcanon/.github/workflows/check.yml@v1
    with:
      package: '@acme/canon'
      command: acme
      config: .acme.jsonc
      registry: npm.pkg.github.com
      registry-scope: '@acme'
    secrets:
      registry-token: ${{ secrets.ACME_REGISTRY_TOKEN }}
```

The sync workflow of that canon, a file the rollout dispatches, is named after the command, `<command>-sync.yml`:

```yaml
name: acme sync
on:
  workflow_dispatch:
    inputs:
      version:
        description: released version of the canon, 1.2.3
        required: true
        type: string
permissions:
  contents: read
concurrency:
  group: ${{ github.workflow }}-${{ github.run_id }}
  cancel-in-progress: false
jobs:
  sync:
    uses: alxwlw/keepcanon/.github/workflows/sync.yml@v1
    with:
      package: '@acme/canon'
      version: ${{ inputs.version }}
      registry: npm.pkg.github.com
      registry-scope: '@acme'
    secrets:
      app-id: ${{ secrets.ACME_BOT_APP_ID }}
      app-private-key: ${{ secrets.ACME_BOT_PRIVATE_KEY }}
      registry-token: ${{ secrets.ACME_REGISTRY_TOKEN }}
```

### Permissions and concurrency

The permissions of a caller are the ceiling of the workflow it calls. A workflow of your own that calls one of these with
its own `permissions` must give at least what the called one asks; otherwise GitHub does not start it at all
(`Error calling workflow …`):

| Workflow                                                           | Asks for                            |
| ------------------------------------------------------------------ | ----------------------------------- |
| `check.yml`, `gates.yml`, `renovate.yml`, `renovate-post-sync.yml` | `contents: read`                    |
| `sync.yml`                                                         | nothing: its tokens are App tokens  |
| `canon-rollout.yml`                                                | `contents: read`                    |
| `canon-publish.yml`                                                | `contents: read`, `id-token: write` |
| `canon-publish-registry.yml`                                       | `contents: read`, `packages: write` |

Three of them declare a `concurrency` group on the called job: `stack-sync-<version>` in `sync.yml` (the name is
the same for every canon), `renovate-<repository>` in `renovate.yml` and `renovate-post-sync-<ref>` in
`renovate-post-sync.yml`. The group of your own caller must differ from the group of the job it calls: the same group is
a deadlock. A caller that puts `github.run_id` into its group keeps the two apart.

## Setup action

`alxwlw/keepcanon/.github/actions/setup@v1` installs the toolchain pinned in `.prototools` (via `titon/setup-toolchain`)
and, with `install: 'true'` (the default), runs `pnpm install --frozen-lockfile` in
`working-directory` (the repository root by default).

### The proto version and moon plugins

The proto version comes from the `proto = "x.y.z"` line of the repository-root `.prototools`, above its first table;
`setup-toolchain` does not read that line by itself. Only an exact version counts (`0.65.3`, `1.0.0-rc.1`): any other
value (`0.65`, `latest`) gets a warning in the log, and the version is then picked as without the line. Without the line
`setup-toolchain` picks it: the `proto.version` of a moon toolchain config if there is one, the latest release
otherwise.

moonrepo became titon, and `ghcr.io/moonrepo`, where older versions take their plugins, answers 403. So the action
installs proto 0.65.3 in place of 0.57.0 to 0.65.2, with a notice in the log, and sets `MOON_PLUGINS_USE_URL_DIST=true`
for the job unless the job already gives that variable a value: moon 2.3.1 to 2.6.10 then downloads the plugins of its
toolchains from GitHub releases.

The variable works only where the job's environment reaches. For an image build that runs moon, put
`ENV MOON_PLUGINS_USE_URL_DIST=true` in its Dockerfile. In a job without this action, or on a developer's machine, set
the variable yourself and keep it set: a run without it asks the closed address again. A `plugin:` address in the
toolchain config of moon (in the `.moon` directory) does not replace it: moon 2.6.10 also installs a proto of its own,
and the plugin for that comes from the closed address.

### Git identity

`git-identity: 'true'` is for a job that makes commits, in its tests for instance: git gets the user name `ci`, the
email `ci@example.invalid` and `main` as the default branch. The default is `'false'`.

```yaml
- uses: alxwlw/keepcanon/.github/actions/setup@v1
  with:
    git-identity: 'true'
```

It lasts for the job. The action writes a file in the runner's temp directory, and the later steps find it through
`GIT_CONFIG_GLOBAL`, which needs git 2.32 or newer. `~/.gitconfig` is never written: on a self-hosted runner all
repositories share it. The file starts as a copy of the previous global config, taken when the step runs and readable by
its owner only; the three settings above replace the ones in it, and a repository's own settings still override them. A
relative `include.path` of the previous config does not work in the copy.

In a later step `git config --global` writes to the job's file, and a test that writes a `.gitconfig` into its own
temporary `HOME` does not see it until it unsets `GIT_CONFIG_GLOBAL`.

Run a checkout with `submodules` before the action. After it, such a checkout writes its token to the job's file and
leaves it there. A later `git fetch` in a checkout that keeps its own credentials (the default of `actions/checkout`)
then fails with `Duplicate header: "Authorization"`.

### Private npm registry

For a private npm registry, pass its host and, optionally, the **name** of the job's env var that holds the token. The
action writes a reference (`${NODE_AUTH_TOKEN}`), never the value, to a user-level npmrc of the job — pnpm >= 11.15
ignores env-var credentials in a committed project `.npmrc`. That file lives in the runner's temp directory and the
later steps of the job find it through `NPM_CONFIG_USERCONFIG`: it holds the previous user-level config (`~/.npmrc`, or
the file that variable already named) minus the auth lines of this registry, plus this job's line. The shared `~/.npmrc`
is never written: on a self-hosted runner it outlives the job, and a line for the same registry from another job would
win, since pnpm takes the last line of a key. pnpm, npm and bun read the job's file instead of `~/.npmrc`, so a later
step that adds npm config writes it to the file that `NPM_CONFIG_USERCONFIG` names, not to `~/.npmrc`.

```yaml
jobs:
  ci:
    runs-on: ubuntu-latest
    env:
      NODE_AUTH_TOKEN: ${{ secrets.ACME_REGISTRY_TOKEN }}
    steps:
      - uses: actions/checkout@v5
      - uses: alxwlw/keepcanon/.github/actions/setup@v1
        with:
          registry: npm.pkg.github.com
          registry-scope: '@acme'
          registry-token-var: NODE_AUTH_TOKEN
```

`registry-token-var` may be left out: with `registry` set, the action points the job's npmrc at the env var
`STACK_REGISTRY_TOKEN` (pnpm reads it), so the job only declares that variable. `registry-token-var` without `registry`
fails the step.

With `registry-scope: '@acme'` (it needs `registry`) the job's npmrc also gets `@acme:registry=https://<registry>/`, in
place of the lines of that key in the previous config. `bunx` does not read the `.npmrc` of the repository: without this
line in the job's npmrc it looks for `@acme` packages on npm, where anyone may take the name. The wait of `sync-pr` for
a version asks the registry that the job's npmrc names, with its token.

The project `.npmrc` must still map the scope to the registry (e.g. `@acme:registry=https://npm.pkg.github.com`) for an
install on a developer's machine; the action writes only the npmrc of the job.

The reusable workflows pass this through. `check.yml`, `gates.yml`, `sync.yml`, `renovate.yml` and
`renovate-post-sync.yml` each take an optional `registry` input (host without scheme, default empty) and an optional
`registry-token` secret; with `registry` empty no npmrc is written. `check.yml`, `sync.yml` and `renovate-post-sync.yml`
also take an optional `registry-scope` (with `registry`). All but `renovate.yml` hand these to the setup action and set
`STACK_REGISTRY_TOKEN` in the job env from the `registry-token` secret; `renovate.yml` gives Renovate an npm host rule
for that host and token. `canon-publish-registry.yml`, which publishes a canon, requires `registry` and `registry-scope`
and takes `registry-token`, which may be left out only for GitHub Packages: for any other registry the token of the run
would be sent there (see [Variables and secrets](#variables-and-secrets)). The caller files of a canon usually fill
`registry` and `registry-token` from a repository variable and secret under names of the canon's choosing.

### Binaries of the guardrails tools

The action also exports `ACTIONLINT_BIN`, `SHELLCHECK_BIN`, `GITLEAKS_BIN` and `HADOLINT_BIN` — the real binaries behind
the proto shims, which race each other when run in parallel — only for those four tools, and only for one that the
repository-root `.prototools` pins and `proto bin` resolves. It does not export `UV_BIN`: in CI `proto bin uv` passes the
trust check. With the `guardrails` group, `stack check` takes the binaries from these variables and compares their
version with the pin (see [Versions and binaries](rules.md#versions-and-binaries)).

## Check

The reusable `alxwlw/keepcanon/.github/workflows/check.yml@v1` runs `stack check` for a repository. It checks the repository
out, fetches the history when the [history of a pull request](#history-in-pull-requests) is needed, runs the
[setup action](#setup-action) and then:

- with `install: true` (the default), a repository with a pnpm workspace: `pnpm exec <command> check`;
- with `install: false`: `bunx <package>@<version> check`;
- with `gitleaks: true`, also the [secret scan](#secret-scanning) of the whole history.

Besides the inputs of [Another canon](#another-canon) it takes:

| Input      | Default  | Meaning                                                                                                          |
| ---------- | -------- | ---------------------------------------------------------------------------------------------------------------- |
| `install`  | `true`   | is there a pnpm workspace: install the dependencies and use `pnpm exec`                                          |
| `version`  | `latest` | the version of the canon package that `bunx` runs when `install` is `false`                                      |
| `gitleaks` | `false`  | scan the whole history with gitleaks                                                                             |
| `registry` | empty    | the host of a private npm registry; pass the secret `registry-token` with it (see [Setup action](#setup-action)) |

The job stops after 30 minutes. How to call it: [Another canon](#another-canon).

## Gates

One reusable workflow, `alxwlw/keepcanon/.github/workflows/gates.yml@v1`, runs the `lint`, `format`, `typecheck` and `test`
tasks of a repository through moon. The task names are the contract. Call it from a workflow of your own, for example
.github/workflows/gates.yml in a repository of the `acme` canon that has no `format` task:

```yaml
name: gates
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
jobs:
  gates:
    uses: alxwlw/keepcanon/.github/workflows/gates.yml@v1
    with:
      absent: format
      registry: npm.pkg.github.com
    secrets:
      registry-token: ${{ secrets.ACME_REGISTRY_TOKEN }}
```

A draft pull request is not checked, so `ready_for_review` has to be in `types`: without it, a pull request that leaves
draft gets no run.

| Input             | Default | Meaning                                                                                                                             |
| ----------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `absent`          | empty   | the tasks of the four that the repository does not run in CI, separated by spaces or new lines                                      |
| `elsewhere`       | empty   | the tasks that exist but run in another job of the caller, separated the same way                                                   |
| `install`         | `true`  | run `pnpm install --frozen-lockfile`; `false` for a repository without a root `package.json`                                        |
| `concurrency`     | `1`     | how many tasks moon runs at once, a whole number from 1                                                                             |
| `timeout-minutes` | `30`    | the time limit of the job                                                                                                           |
| `registry`        | empty   | the host of a private npm registry without the scheme; pass the secret `registry-token` with it (see [Setup action](#setup-action)) |

The repository needs `moon` and `bun` pinned in `.prototools` (and `pnpm` with its lockfile unless `install: false`),
and a moon workspace configured in the `.moon` directory. Keep `concurrency` at 1 unless you know that your runner can
take more: on a self-hosted runner, proto gets in its own way when tasks run in parallel.

The job is red when a task that neither `absent` nor `elsewhere` names would run in no project. The task of a project
does not count when:

- the project has no such task. A task with `command: noop` and no `script` or `deps` counts as no task, unless its
  `options.os` leaves out the system of the runner;
- it has `runInCI: false` or `skip`, so CI never runs it;
- it has `internal: true`, which hides it from the command line;
- its `options.os` leaves out the system of the runner.

In the last three cases the task counts as absent: name it in `absent`, or in `elsewhere` when another job runs it (a
hidden task only in `absent`).

A stale input is red as well: `absent` with a task that CI would run, `elsewhere` with a task that no project has, an
unknown name, or one name in both inputs. So is a run that has nothing left to do. The check asks for one project with
the task, so it does not catch a single project that lost its `test`.

After the run the workflow reads the report of moon. The job is red when moon skipped one of the tasks it was told to
run (of `lint`, `format`, `typecheck` and `test`) in every project that was to run it (`checks`). A skipped dependency
is not reported, so a task made of `deps` only stays green when moon skipped all of them. A failure that `allowFailure`
forgives is red for any task that ran, dependencies included; `expectFailure` is allowed. The report is read from
`.moon/cache`, so the `.config/moon` layout is not supported: the run is red.

The checkout has one commit. Moon therefore runs the tasks in all projects, not only in the affected ones. A test that
reads the git history does not get it here.

Nor does the workflow set a git name: it has no `git-identity` input. Tests that make commits and take the name from the
global git config run in a job of your own, with the setup action and [`git-identity: 'true'`](#git-identity), and
`test` goes into `elsewhere`.

## Service containers

`alxwlw/keepcanon/.github/actions/sidecar@v1` starts a container next to a job (Postgres, Redis, MinIO), waits until it is
ready and removes it at the end of the job, a failed or cancelled one included. A job that does not run in `container:`
reaches a `services:` container through a port published on the machine of Docker; a runner that itself runs in a
container does not see that port. The action needs the `docker` CLI and works in two set-ups: a runner in a container,
with the Docker that runs that container (its socket mounted into the runner), and a runner on the machine, with the
Docker of that machine. Any other daemon, a `dind` of any kind or a remote host, is not supported: it does not know the
runner, so the port is published where the job may not see it.

A whole job:

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - id: pg
        uses: alxwlw/keepcanon/.github/actions/sidecar@v1
        with:
          image: postgres:18-alpine
          port: '5432'
          env: |
            POSTGRES_PASSWORD=test-only
          options: --tmpfs /var/lib/postgresql:rw,size=1g
          args: -c fsync=off
          health-cmd: pg_isready -h 127.0.0.1 -U postgres
      - run: psql "$DATABASE_URL" -c 'select 1'
        env:
          DATABASE_URL: postgres://postgres:test-only@${{ steps.pg.outputs.host }}:${{ steps.pg.outputs.port }}/postgres
```

| Input        | Default  | Meaning                                                                             |
| ------------ | -------- | ----------------------------------------------------------------------------------- |
| `image`      | required | the image of the container                                                          |
| `port`       | required | the port inside the container                                                       |
| `env`        | empty    | the variables of the container, one `NAME=value` per line                           |
| `options`    | empty    | flags of `docker run`                                                               |
| `args`       | empty    | the command of the container                                                        |
| `health-cmd` | empty    | a command run by `sh -c` inside the container; ready when it exits `0`              |
| `health-url` | empty    | a path, starting with `/`, asked with HTTP GET on `port`; ready on a `2xx` answer   |
| `timeout`    | `60`     | seconds to become ready, counted once `docker run` has returned: a pull is not part |

Pass exactly one of `health-cmd` and `health-url`. A redirect is not a `2xx` answer. `health-cmd` needs `sh` in the
image; for an image without it use `health-url`. A probe is repeated half a second after the one before and is cut off
after 5 seconds: the last probe then reads `ETIMEDOUT` (`health-cmd`) or `TimeoutError` (`health-url`), and the cure is
a shorter check, not a higher `timeout`.

`options` and `args` are split into words much as `sh` does it, with quotes and backslashes, but nothing is expanded:
`$HOME` and `*` stay as they are written, and `#` starts no comment, so a commented line in `options` reaches `docker`
as words. A value in `env` is taken verbatim, quotes, `=` and `$` included; only the indentation of a line, empty lines
and a carriage return at its end are dropped. `--name`, `--network` (`--net`) and `--rm` in `options` are refused: the
action sets the name and the network itself, and with `--rm` the log of a container that stopped on its own would be
gone before the action printed it.

In these two set-ups the outputs depend on where the runner runs:

| The runner runs                                                      | `host`                                            | `port`                                 |
| -------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------- |
| in a container that this Docker runs, on a network of its own        | the name of the sidecar, which joins that network | the `port` input                       |
| on the machine of this Docker, or in its container on `host` network | `127.0.0.1`: the port is published there only     | the port that Docker picked for `port` |

The steps of the job reach the sidecar at `host` and `port`. Another sidecar reaches it there only when the runner is in
a container on a network of its own: on the machine, `127.0.0.1` inside a container is that container itself.

For Postgres, keep `-h 127.0.0.1` in `pg_isready`: the image first starts a temporary server that listens on the Unix
socket only, to run its initialisation, and a probe without `-h` reports ready while that server is up. The `tmpfs` path
in the example is that of Postgres 18; for an older version mount `/var/lib/postgresql/data`.

Do not pass a production secret in `env`. The value is in the process list of the runner while `docker run` runs and in
`docker inspect` of the container afterwards, so everyone with access to that Docker can read it. The log of a container
that failed to start and the output of the last probe are printed into the log of the step. The runner itself also prints
every input under `with:`, `env` included, into that log, and masks only registered secrets.

| What you see                                                                                                     | What is left                                                                                 | What to do                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `the container stopped before it was ready, exit code <N>`                                                       | nothing: the container and its anonymous volumes are removed                                 | read the log of the container above the error                                                                                                                                                |
| `the container is not ready after <N> s; last probe: …`                                                          | nothing                                                                                      | read the last probe (exit code and output, HTTP status or error code) and the log; fix the check or raise `timeout`; with `health-url`, `ECONNREFUSED` also comes from an unsupported daemon |
| `the runner is on the bridge network, where container names do not resolve: …`                                   | nothing was started                                                                          | give the container of the runner a network of its own (`docker network create`)                                                                                                              |
| `docker run failed with code <N>`                                                                                | nothing; a `No such container` line in place of the log is expected when docker created none | read what docker printed above: a failed pull and an unknown flag in `options` end with `125`                                                                                                |
| the same with code `1`, and a warning that the container is `not removed`                                        | nothing, when docker could not be reached at all                                             | check the Docker socket of the runner and the address its CLI uses                                                                                                                           |
| `docker did not answer: <code>` (for one, no answer in 30 seconds)                                               | nothing was started                                                                          | check the Docker daemon and that address                                                                                                                                                     |
| `there is no docker on the runner`                                                                               | nothing was started                                                                          | install the CLI in the image of the runner, or of the `container:` of a job that runs in one                                                                                                 |
| a warning `container <name> not removed: …` in the `Post` step; the job is not turned red by it                  | the container                                                                                | remove the cause, then `docker rm --force --volumes <name>`                                                                                                                                  |
| a green sidecar step with `health-cmd`, then the next step finds the connection refused, reset or closed at once | the container, until `Post` removes it at the end of the job                                 | check in turn: `pg_isready` has `-h 127.0.0.1`; `port` is the one the service listens on, which `health-cmd` does not check; the daemon is a supported one                                   |
| the job was cancelled while the container was starting, and `Post` says `has not shown up`                       | `Post` looks for it for 10 seconds; a container that docker creates later stays              | `docker rm --force --volumes <name>`, the name is in the log of `Post`                                                                                                                       |
| the runner was killed outright, so `Post` never ran                                                              | the container, still running                                                                 | `docker ps --all --filter label=stack.sidecar=<repository>/<run id>/<job id>`, then `docker rm --force --volumes <name>`                                                                     |

The label `stack.sidecar=<repository>/<run id>/<job id>` is the same for every leg of a matrix. Without a value the
filter also lists the containers of the jobs that are still running on this Docker.

## Sync and rollout

A release of a canon reaches its repositories as pull requests. In a canon made by `keepcanon create`, a successful
publish starts the rollout, which starts the sync workflow of each repository, which opens the pull request. The steps
of the canon's side, waves, sending a release again and one repository alone are in
[Rollouts](canon-author.md#rollouts).

### The rollout

The reusable `canon-rollout.yml` takes the input `version` (`1.2.3` or the name of its tag, `v1.2.3`), the optional
`wave-size` and `wave-pause-minutes`, and the secrets `app-id` and `app-private-key` of the GitHub App of the canon. It
runs the engine of its own commit and installs no dependencies. It reads the repositories from the installations of the
App and dispatches `<command>-sync.yml` on the default branch of each one that is not archived, not disabled and has that
workflow active. A suspended installation is skipped.

A repository becomes a consumer when the App is installed on it and its sync workflow is on the default branch. The
sync workflow is itself a file of the canon, so the first adoption is a pull request you open yourself, with `stack init`
and `stack sync`.

### The sync workflow

The reusable `sync.yml` gets an App token, checks the repository out, runs the setup action and calls
`bunx <package>@<version> sync-pr`. The command does the rest: its steps, the branch and the exit codes are in
[Sync pull request](cli.md#sync-pull-request). `sync.yml` itself does not wait for the registry to list the canon
package: the publish is green only when every package is listed there and its tarball is served.

| Input            | Default         | Meaning                                                                                                |
| ---------------- | --------------- | ------------------------------------------------------------------------------------------------------ |
| `version`        | required        | the version of the canon package to apply, without `v`                                                 |
| `package`        | `@alxwlw/canon` | the canon package, see [Another canon](#another-canon)                                                 |
| `base`           | empty           | the base branch of the pull request; empty means the default branch of the repository                  |
| `registry`       | empty           | the host of a private npm registry, see [Setup action](#setup-action)                                  |
| `registry-scope` | empty           | the scope of the canon package in that registry                                                        |
| `install`        | `true`          | deprecated: passed by older copies of a canon's sync file; `false` means `sync-pr` with `--no-install` |

A repository whose default branch only takes merges from another one gets its sync against that other branch through
`base`; a canon can fill it from a repository variable.

The pull request is on the branch `<command>/v<version>`, `stack/v<version>` here. Dispatching the same version again
force-updates that branch and reuses the open pull request. The sync closes the open sync pull requests of the bot for
older versions on the same base, so after a rollout at most the newest one is left; dispatching an old version again does
not close the pull request of a newer one.

### The GitHub App of the bot

The pull requests come from a GitHub App of the canon's own, which a consumer installs on its repositories. It asks for
what the rollout and the sync take: actions, contents, pull requests and workflows (write), and metadata (read); see
[The bot](canon-author.md#the-bot). The tokens the workflows work with are minted per installation and expire within an
hour; what is long-lived is the private key of the App.

### The post-sync hook

A consumer can add a repository-owned finishing step: a `<command>:post-sync` script (`stack:post-sync` here) in the
root `package.json`. On Renovate branches another workflow runs the same script, see [Post-sync on Renovate
branches](#post-sync-on-renovate-branches). The order of the steps of `sync-pr` around the script, and what a failure of
one does, are in [Sync pull request](cli.md#sync-pull-request); in that sync, run by `sync.yml`, the script can reach
the App token of the job, as said there. On a Renovate branch it runs in a job that has no App secrets and keeps no
credentials from its checkout. What the script has to be ready for:

- The lockfile is deduplicated before the hook runs: a hook that only ran `pnpm dedupe` is not needed, and one that
  changes manifests and reinstalls still has to dedupe after its own install.
- `pnpm dedupe` is a full install, so the root lifecycle scripts (`preinstall`, `install`, `postinstall`, `prepare`) run
  a second time.
- The command looks for changed files only after the hook.
- `sync-pr` passes the script `VERSION` (the version of the canon, without `v`) in its environment; on a Renovate branch
  it is not set.
- The hook runs with or without `--no-install`, so it decides itself whether it needs dependencies.

## GitHub Release

Since 1.30.0. The reusable `canon-github-release.yml` writes the GitHub Release of a version of a canon. It takes one
input, `tag` (required: the tag of a release, `v1.2.3`), and no secrets; the job that calls it gives it
`contents: write`. It checks the repository out at that tag, runs the engine of its own commit, installs no
dependencies, and writes the release with the token of the run. The title of the release is the tag. The job calls
`gh`, so a runner of your own named by `RUNNER_LABEL` needs it.

The text comes from the changelogs, through [`keepcanon release-notes`](../packages/engine/README.md#keepcanon-the-commands): what
`packages/*/CHANGELOG.md` of each published package says about the version, under `## <package>`. A private package, a
package without a changelog and a changelog without a section for the version are left out, and so is a section with
only the lines changesets writes for a package nothing was said about. When no package says anything about the version,
the run fails and no release is written. It also fails on a tag that does not exist and on a name that is not a version
tag, such as `v1`.

A second run for the same tag rewrites the title and the text of the release that exists, so what you edited in it by
hand is lost.

GitHub marks a newly published release "Latest" by default. When a release of a newer version is already published, the
run writes this one without the mark, so writing the release of an earlier tag does not move it.

It is a workflow of its own rather than a job of `publish.yml`: the rollout waits for a successful publish, and a
release that could not be written would stop it. `keepcanon create` does not write the calling file, because a new
canon has no changelogs yet. To add it, put this in `.github/workflows/github-release.yml` of your canon:

```yaml
name: github-release
on:
  workflow_run:
    workflows: [publish]
    types: [completed]
  workflow_dispatch:
    inputs:
      tag:
        description: tag of a release, v1.2.3
        type: string
        required: true
permissions:
  contents: read
concurrency:
  group: ${{ github.workflow }}-${{ inputs.tag || github.event.workflow_run.head_branch }}
  cancel-in-progress: false
jobs:
  release:
    # Only a publish started by the push of a tag is a release.
    if: github.event_name == 'workflow_dispatch' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push')
    permissions:
      contents: write
    uses: alxwlw/keepcanon/.github/workflows/canon-github-release.yml@v1
    with:
      # After a publish this is the name of the tag.
      tag: ${{ inputs.tag || github.event.workflow_run.head_branch }}
```

`workflows: [publish]` is the name of the publish workflow of the canon. To write the release of an earlier tag, or to
write one again:

```bash
gh workflow run github-release.yml -f tag=v1.2.3
```

## Renovate

The reusable `alxwlw/keepcanon/.github/workflows/renovate.yml@v1` runs Renovate on the repository that calls it, and on that
one only, under a GitHub App. The presets, the schedule and what is merged automatically are the choice of a canon and of
the Renovate config of the repository.

| Input or secret   | Default | Meaning                                                              |
| ----------------- | ------- | -------------------------------------------------------------------- |
| `log-level`       | `info`  | the Renovate log level, `info` or `debug`                            |
| `registry`        | empty   | the host of a private npm registry; Renovate gets a host rule for it |
| `app-id`          | —       | secret: the ID of the GitHub App; without it the run fails           |
| `app-private-key` | —       | secret: the private key of that App; without it the run fails        |
| `registry-token`  | —       | secret: the read token of the registry, together with `registry`     |
| `token`           | —       | secret: not used, see below                                          |

The App needs, for the repository: Checks, Commit statuses, Contents, Issues, Pull requests and Workflows read and write,
Administration and Metadata read; for the organization: Members read.

There is no fallback to a personal access token: a fine-grained PAT has no Checks permission, so auto-merge does not work
under one, and a PAT in Actions secrets is the owner's account in every workflow that can read them. The workflow still
declares the unused `token` secret, so that a caller from an older canon that passes a PAT through it stays valid until
its sync pull request. It sets `RENOVATE_IGNORE_PR_AUTHOR` and `RENOVATE_GIT_IGNORED_AUTHORS` (Renovate's default commit
author), so that pull requests opened under a former PAT stay managed and their branches do not read as edited by someone
else.

The workflow checks nothing out: Renovate clones the repository itself and reads its config. A run waits for the one
already going on the same repository. The job stops after 60 minutes.

## Post-sync on Renovate branches

A repository with generated files that follow a version (a copy of a catalog, a lock file of a sample, a rendered
template) has its `stack:post-sync` script run by the sync pull request (see [The post-sync hook](#the-post-sync-hook)).
Renovate bumps versions too and runs no such step, so its branch goes to CI with those files stale. The reusable
`alxwlw/keepcanon/.github/workflows/renovate-post-sync.yml@v1` closes that. A canon can ship its caller as a file, in an
optional group for instance; a file written whole overwrites one of your own at that path. A caller, for a canon with the
command `acme`:

```yaml
name: renovate post-sync
on:
  push:
    branches: [renovate/**]
permissions:
  contents: read
concurrency:
  group: ${{ github.workflow }}-${{ github.run_id }}
  cancel-in-progress: false
jobs:
  post-sync:
    uses: alxwlw/keepcanon/.github/workflows/renovate-post-sync.yml@v1
    with:
      command: acme
      registry: npm.pkg.github.com
      registry-scope: '@acme'
    secrets:
      app-id: ${{ secrets.RENOVATE_APP_ID }}
      app-private-key: ${{ secrets.RENOVATE_APP_PRIVATE_KEY }}
      registry-token: ${{ secrets.ACME_REGISTRY_TOKEN }}
```

It needs the `<command>:post-sync` script in the root `package.json` and a GitHub App with Repository: Contents read and
write, for instance the one that [Renovate runs under](#renovate).

GitHub takes the workflow from the commit of the push, so a Renovate branch opened before the file reached the base
branch gets no run until Renovate rebases it.

It has two jobs, so that the branch's own code never runs next to a token that can write:

- `compute`, on the `RUNNER_LABEL` runner, checks the branch out without keeping credentials, installs with
  `pnpm install --frozen-lockfile` (the setup action), runs `pnpm run stack:post-sync` and hands the changes over as a
  patch. It has no App secrets; it has the registry read token when you pass one.
- `push` runs no code of the branch. It applies the patch, refuses one that touches `.github/`, commits it as
  `chore(deps): stack:post-sync` and pushes with a token of the App for this repository only, so that CI runs on the
  commit. The push goes only onto the commit the hook ran on. The job always runs on a GitHub-hosted runner, not on
  `RUNNER_LABEL`: the write token never appears on a persistent runner where the branch's code has just run. So each
  change the hook makes costs a short job of GitHub-hosted minutes.

The split protects the token, not the content: whatever runs during the install or the hook, a new version of a
dependency included, decides what the patch holds outside `.github/`, and it lands in a branch that Renovate may merge by
itself, if automerge is on.

The commit is authored as `Renovate <renovate@whitesourcesoftware.com>`, the address the reusable `renovate.yml` lists in
`RENOVATE_GIT_IGNORED_AUTHORS`, so Renovate keeps treating the branch as its own.

What the script has to be ready for:

- it runs again on every later push to the branch (the workflow's own commit excepted), so a second run over its own
  result must change nothing;
- it may commit its changes itself, with a git name and email of its own (the workflow sets none): they reach the branch
  too, folded into the one commit;
- `VERSION` is not set on Renovate branches (the sync pull request sets it);
- ignored files are not sent; every other change in the working tree is, so whatever the install leaves there unignored
  goes into the commit too.

| What you see                                                                                       | What is left                       | What to do                                                                                                                                                |
| -------------------------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compute` fails: there is no `stack:post-sync` script                                              | the branch is unchanged            | add the script on the base branch, or drop the caller (and the group of the canon that brought it; `sync` leaves the file); then rebase the open branches |
| `compute` fails in the setup step: `pnpm install --frozen-lockfile` refuses the lock file          | the branch is unchanged            | get the lock file of the branch right: rebase it from the Renovate PR, or push the fix yourself (Renovate then treats the branch as edited by you)        |
| `compute` fails there because a version is younger than `minimumReleaseAge`                        | the branch is unchanged            | the lock file is right: re-run later, or list the version in `minimumReleaseAgeExclude`                                                                   |
| `compute` fails in the hook                                                                        | the branch is unchanged            | fix the script on the base branch and rebase the Renovate branch                                                                                          |
| `compute` is `cancelled`: a newer push to the branch                                               | nothing of this run is sent        | nothing: the newer push started its own run                                                                                                               |
| `compute` is `cancelled`: "exceeded the maximum execution time" (`timeout-minutes`, 30)            | the branch is unchanged            | make the script faster or fix it on the base branch and rebase the Renovate branch; after a one-off delay re-run the job                                  |
| `push` fails: the patch touches `.github/`                                                         | the branch is unchanged, all of it | make the script leave `.github/` alone, or make that change by hand                                                                                       |
| `push` fails: no `app-id` or `app-private-key`                                                     | the branch is unchanged            | set the two secrets and re-run the failed job within a day (the patch is kept one day), later re-run all jobs                                             |
| `push` fails at the App token step                                                                 | the branch is unchanged            | install the App on the repository with Contents read and write, check the two secrets                                                                     |
| `push` fails: the branch is no longer at the commit, or the server refused the push                | the hook's commit is not pushed    | branch moved: the newer push has its own run, unless it starts none (a push with `GITHUB_TOKEN`); branch deleted: nothing; refused: the reason is above   |
| any other failure                                                                                  | the hook's commit is not pushed    | the reason is in the log of the failed step                                                                                                               |
| both jobs are `skipped`                                                                            | nothing to do                      | the head commit is the workflow's own `chore(deps): stack:post-sync`, or the push deleted the branch                                                      |
| no run at all on a Renovate branch: it was opened before the workflow file reached the base branch | the branch is as Renovate made it  | tick the rebase box in its pull request or in the Dependency Dashboard; with automerge, Renovate rebases by itself only on a conflict                     |

A `compute` run that changes nothing is green, and `push` is then skipped.

## Variables and secrets

What the reusable workflows read from the settings of the repository that runs them, at the repository or the
organization level. The variable is not required.

| Name           | Kind     | Read for                                                                                                                                                                 | Without it      |
| -------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| `RUNNER_LABEL` | variable | the `runs-on` label (one label) of the check, gates, sync, Renovate, registry publish, rollout and GitHub Release (since 1.30.0) jobs and the `compute` job of post-sync | `ubuntu-latest` |

Publishing to npm (`canon-publish.yml`) and the `push` job of post-sync always run on a GitHub-hosted runner. Because the
reusable workflows read `RUNNER_LABEL` themselves, a workflow of your own that calls them gets it too.

The secrets that a caller passes. A canon chooses the names of the repository secrets it takes them from:

| Secret            | Workflows                                                                                                    | What it is                                                                                                               | Without it                                                                                                                                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app-id`          | `canon-rollout.yml`, `renovate-post-sync.yml`, `renovate.yml`, `sync.yml`                                    | the ID of a GitHub App                                                                                                   | sync and rollout fail; the Renovate run fails; a post-sync run with a change to push fails                                                                                                                                                                                             |
| `app-private-key` | `canon-rollout.yml`, `renovate-post-sync.yml`, `renovate.yml`, `sync.yml`                                    | the private key of that App                                                                                              | the same                                                                                                                                                                                                                                                                               |
| `registry-token`  | `canon-publish-registry.yml`, `check.yml`, `gates.yml`, `renovate-post-sync.yml`, `renovate.yml`, `sync.yml` | a token of the private registry: one that may write for `canon-publish-registry.yml`, one that only reads for the others | needed only with a private registry. Without it `canon-publish-registry.yml` sends the GitHub token of the run (`packages: write`) to the host in `registry`: enough for GitHub Packages, while for any other registry the secret must be set (see [Secrets](canon-author.md#secrets)) |
| `token`           | `renovate.yml`                                                                                               | not used, see [Renovate](#renovate)                                                                                      | nothing changes                                                                                                                                                                                                                                                                        |

## History in pull requests

In a `pull_request` job the reusable `check.yml` fetches the history of the base branch itself
(`git fetch --filter=blob:none --unshallow`) when the config file (input `config`) names `"repo-rules"` or `"guardrails"`
in quotes, which is how a group is switched on: commits and trees at once, file contents on demand. The `repo-rules`
group reads it for its `diff`, the `guardrails` group for the [commits](rules.md#commits-of-a-pull-request) that
gitleaks scans. The step needs the credentials that `actions/checkout` leaves in place by default, for the fetch and for
the later on-demand downloads. Without either group, on other events, and in a checkout that already has the whole
history, nothing is fetched. If the base branch cannot be fetched, the job fails at that step. A workflow that calls
`stack check` itself, without `check.yml`, provides the history itself: `fetch-depth: 0`, or `--base <ref>` naming a ref
that exists in the clone.

## Secret scanning

The reusable `alxwlw/keepcanon/.github/workflows/check.yml@v1` accepts `gitleaks: true`: it scans the whole history
(`fetch-depth: 0`) with `gitleaks git`, which reads the .gitleaks.toml of the repository and uses gitleaks' default rules
without one. It is off by default: a history that was never cleaned would turn the check red on the day of the change.

A check workflow that a canon writes whole, as the one from `keepcanon create` is, shows any other `with:` entry as
drift. Enable the input from your own workflow that calls `check.yml`, or run a separate job: `actions/checkout` with
`fetch-depth: 0` → `alxwlw/keepcanon/.github/actions/setup@v1` with `install: false` → `gitleaks git --redact --no-banner .`.

The input scans the whole history, beyond what the [`guardrails`](rules.md#guardrails) group scans (the files and the
commits of the pull request). With both on, the commits of a pull request are scanned twice: that is a double scan, not a
conflict.

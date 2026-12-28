# Stack canon

The vocabulary of the toolchain canon and its `stack` CLI: what a repo adopts, what drifts, and how the canon travels out to repos.

## Language

### Canon and consumers

**Canon**:
The one shared set of toolchain files and pinned dependency versions, shipped by a **Canon package** (`@alxwlw/stack`). Read from disk once per run, in `runCommand` (`packages/engine/src/command.ts`), by `readCanonSource` (`packages/engine/src/canon.ts`) from the canon package the command input carries (`readCanonPackage`, `packages/engine/src/canon-package.ts`: the package's `canon/` directory and its `package.json`); each command then narrows that value per repo with `canonFor`, the pure step of profile and `with` selection, group check and pins; its sources are the `canon/` directory of that package; the owner's canon package is in `alxwlw/canon`.
_Avoid_: template, boilerplate, preset

**Engine**:
The package `@alxwlw/stack-engine` (`packages/engine`, a working name): the rules, the groups, the readers, the command function, the process wrapper (`main`, `packages/engine/src/main.ts`) and the node entry that starts Bun (`start`, `packages/engine/src/start.mjs`). It knows mechanisms and not one value of a canon: everything about the canon comes from the **Canon package** it is handed. For a canon of someone else, the engine and `@alxwlw/repo-rules` are third-party packages.
_Avoid_: core, runtime, framework

**Canon package**:
The package that carries a canon: `canon/` (files, catalogs, bundles, the manifest, the **Canon settings**), the config schema and the entry of the command, a short `.mjs` file that calls the engine's `start` with the directory of the package. `@alxwlw/stack`, released from `alxwlw/canon`, is the owner's canon package; its scope dependencies (the engine, `repo-rules`) are first-level **Own packages**, at an exact version.
_Avoid_: preset package, config package

**Canon repository**:
The repository a canon is developed and released from: its **Canon package** under `packages/*` and the workflows that check, publish and roll it out. `stack-engine create` writes one (`packages/engine/src/create.ts`, `packages/engine/template/`); the owner's is `alxwlw/canon`. [The author's guide](docs/canon-author.md) covers it.
_Avoid_: canon (the files themselves), fork

**Consumer**:
A repository that adopts the canon and is kept in line with it by `stack sync` and `stack check` (for example `acme/app`). It states how in its config file, named by the canon, .stack.jsonc for the owner's (`readStackConfig`, `packages/engine/src/config.ts`). Loaded once per command as a value by `loadRepo` (`packages/engine/src/repo.ts`): the content of the files it could read, and which paths exist. An unreadable or unparsable `package.json` (root or nested), `pnpm-workspace.yaml`, Renovate config, moon's toolchain or workspace config, or **Peer baseline** becomes exactly one `unreadable-file` finding; the rules are pure functions of that value and the canon. The shape of that file is declared once, by `CONFIG_KEYS`, the profiles of the canon's settings, `EXCEPTION_SHAPES` and the canon's group names (`knownGroups`): `readStackConfig` rejects any other key or shape, `canonFor` rejects an unknown group, and the schema file of the canon package must equal what `stackConfigSchema` builds from them.
_Avoid_: client, downstream, target repo

**Profile**:
The kind of repository a consumer declares, one of the names the canon lists in its Canon settings (`node`, `contracts` or `infra` in the owner's canon); it decides which canon files apply. `profiles` in `canon/settings.json`, `appliesTo` in `canon/manifest.json`.
_Avoid_: preset, flavour, template

**Group**:
A named opt-in slice of the canon, switched on through `with` in `.stack.jsonc`. There are four kinds: a **file group** (the `group` field of a manifest entry), a **catalog group** (a key of `canon/catalogs.json` other than `dev`, which every consumer gets), a **rule group** (switches on a rule of `stack check` rather than a file or a catalog: the canon offers them in `groups` of its settings, from the names `RULE_GROUPS` in `packages/engine/src/rule-settings.ts` knows, enabled ones in `Canon.rules`; the owner's canon offers three: `peers`, `repo-rules` and `guardrails`) and a **deprecated group** (accepted for old configs, enables nothing; `deprecatedGroups` of the canon's settings names it with the reason the schema prints). File and catalog group names come from `CanonSource.groups` in `packages/engine/src/canon.ts`; `knownGroups` takes all four kinds from the source. A rule group is one function of the run context and its port that returns findings and notes (`RuleGroupModule` in `packages/engine/src/rule-group.ts`); `checkRepo` walks the enabled ones through `RULE_GROUP_MODULES` (`packages/engine/src/check.ts`), keyed by `RULE_GROUPS`, so a name without an entry does not compile.
_Avoid_: feature, module, flag

**Rule**:
A built-in rule of `stack check` outside a **Group**; its name is the code of its findings. The canon switches rules on by name through the `rules` key of its Canon settings, with the parameters the rule takes (`renovate-preset` takes `preset`, the address of the canon's Renovate preset, and optionally `moved`, a map from each former preset address to the one `sync` writes instead); a name the engine does not know, and a rule without a parameter it needs, is a defect of the canon package. What the engine can do is `RULE_MODULES` in `packages/engine/src/check.ts`, keyed by `RULE_NAMES` (`packages/engine/src/rule-settings.ts`), so a name without an entry does not compile; the findings come in the order of `RULE_NAMES`, not in the order of the settings. Files and catalogs are not rules: they are the canon itself.
_Avoid_: check, policy, group (a **Group** is a slice a consumer switches on)

### What the canon holds

**Canon settings**:
The names and texts a canon declares as data: its profile names, the name of the consumer config file, the command name, the own-package patterns, the rule groups and rules it offers, and the sync-PR texts. `canon/settings.json`, checked where it is read (`checkSettings`, `packages/engine/src/canon-settings.ts`); a violation is a defect of the canon package, not a finding.
_Avoid_: canon config, canon options

**Canon file**:
A file the canon places at a path (`dest`) in a consumer, listed in `canon/manifest.json` and stored under `canon/files/`. Its strategy is either **verbatim** (the consumer's copy must equal the canon's byte for byte) or **seed** (`create-if-absent`: written once, then owned by the consumer, and only its absence is drift; not the seed of a **Fixture**, which holds no canon file). A seed may name `satisfiedBy` paths, other legitimate names that already close the seeding. Three seeds — the gitleaks seed, `.oxlintrc.json` and `tsconfig.options.json` — have to keep extending the canon file or preset they are created with, and so do the oxlint seed's other names, .oxlintrc.jsonc and `oxlint.config.{ts,mts}`: present without that link, such a file is a `canon-not-extended` finding, which `sync` does not fix and an exception on the file holds (the seeds are named in the canon's settings under `rules.canon-not-extended.seeds` — each entry is keyed by a seed's `dest` or `satisfiedBy` path and is of one of three kinds: `gitleaks`, built in; `json-extends`, the preset's package and the finding text; `module-import`, the package the module has to import statically and the finding text; `checkSeedExtends` in `packages/engine/src/seed-extends.ts`). The Renovate seed is under its own rule, `renovate-preset`, which no exception holds. The manifest is checked where it is read (`readCanonSource`): a profile outside the settings' `profiles`, a strategy outside `SYNC_STRATEGIES`, `satisfiedBy` on a verbatim file, an unknown key of an entry, or a `dest` listed twice for one profile is an error of the package, not a finding. `CanonFile`, `SyncStrategy`, `SYNC_STRATEGIES` in `packages/engine/src/canon.ts`; `planFiles` in `packages/engine/src/files.ts`.
_Avoid_: template (for a verbatim file), config file

**Environment branch**:
`env/production` or `env/staging`, the branch that points at the commit deployed to that environment, while the floating tag of each image points at the image of that commit; the tags are moved first and the branch is pushed after them. The **Canon file** that moves both is the deploy script of the owner's canon (group `deploy`), in `alxwlw/canon`.
_Avoid_: deploy branch, release branch

**Readiness key**:
`sg:service:healthy:<name>`, the Redis key that says a service is ready while it exists; the service writes it with an expiry, and the container healthcheck only asks for it. The **Canon file** that asks is the healthcheck script of the owner's canon (group `healthcheck`), in `alxwlw/canon`.
_Avoid_: heartbeat, health key

**Catalog**:
A set of pinned dependency versions for a consumer's `pnpm-workspace.yaml#catalogs`, one catalog for `dev` (every consumer) and one per catalog group enabled in `with`; only its **Needed entries** land there. `CanonCatalogs` in `packages/engine/src/canon.ts`, `planCatalogs` in `packages/engine/src/catalogs.ts`.
_Avoid_: version list, lockfile

**Catalog entry**:
One package name with its pinned version inside a catalog; the unit that drifts, is deleted when it is not a **Needed entry**, or is held by an exception.
_Avoid_: dependency line

**Needed entry**:
A Catalog entry of the Canon that the repository takes: a `catalog:<catalog>` reference to it stands in `dependencies`, `devDependencies`, `peerDependencies` or `optionalDependencies` of a `package.json`, in `overrides` of `pnpm-workspace.yaml` or in `pnpm.overrides` of the root `package.json`. References are counted as the same `sync` leaves them, after the moves of the rule `catalog-source` (see **Catalog source**), for `check`, `sync` and the image tag of `toolchain-pin` alike. Only a needed entry can be `catalog-missing` or `catalog-drift`; an entry the repository has without a reference is `catalog-unused`, and `sync` deletes it. While a `package.json` does not parse, an entry without a found reference is neither: whether it is needed is unknown. In a catalog that is a YAML alias `sync` writes and deletes nothing: a needed entry there is reported without a fix (`checkCatalogs`). `catalogRefs` and `refsKnown` in `packages/engine/src/catalog-refs.ts`, `planCatalogs` in `packages/engine/src/catalogs.ts`; what `sync` can delete is decided by `deletable` in `packages/engine/src/yaml-delete.ts`.
_Avoid_: used entry, live entry

**Catalog source**:
Where a repository takes a package of the Canon from: the catalog a `catalog:` reference in a `package.json` points at, the catalog of `pnpm-workspace.yaml` that holds an entry of the package, or an `overrides` entry for the package in `pnpm-workspace.yaml` or in `pnpm.overrides` of the root `package.json`. The rule `catalog-source` reports a source other than a catalog the Canon keeps the package in, as a Finding whose address is that other catalog (`default` for `catalog:`), so an Exception on it does not hold the drift of the Canon's own entry; an `overrides` entry is addressed by its file, because it changes the version for the whole graph. An `overrides` entry is not reported when it is `catalog:<the Canon's catalog of that package>`, the version the Canon pins, `workspace:…`, or `$<same name>` resolving to one of those through the root `package.json` (`optionalDependencies`, `dependencies`, `devDependencies`, in that order). References are read in `dependencies`, `devDependencies`, `peerDependencies` and `optionalDependencies`. The references to one package from one other catalog and its entry there are a pair: `sync` moves the whole pair to the Canon's catalog (`planCatalogMoves` in `packages/engine/src/catalog-moves.ts`) when the entry is in the Canon's major (`sameLine`: for `0.x` in its minor too), can be deleted, is not taken by `overrides`, the Canon keeps the package in one catalog only, the Canon's entry can be written, and every `package.json` parses; any other pair, and every `overrides` entry, is only reported (`checkCatalogSource` in `packages/engine/src/catalog-source.ts`).
_Avoid_: catalog origin

**Bundle**:
A set of catalog entries that pin each other exactly and must move together: the Renovate of the canon repository bumps them in one branch, major and minor alike, and inside each version group they share one version within each catalog. A bundle is a record of the bundle list in the canon package of `alxwlw/canon`: the glob patterns it matches (as in Renovate's `matchPackageNames`, no negation or regex), the names every catalog holding the bundle must have, and the groups of patterns with one version. Only the tests of the canon read it, against its catalogs and the Renovate config of its repository; it is not part of `Canon`.
_Avoid_: group (a **Group** is a slice switched on through `with`), package family

**Pin**:
A tool version fixed in the consumer's `.prototools` (node, pnpm and the other proto-managed tools); the canon's own pins are in `canon/files/prototools`, and `canonFor` returns them as `Canon.pins`. A canon whose manifest writes no `.prototools` has no pins and cannot enable a rule or offer a group that needs them: `RULE_PINS` and `GROUP_PINS` in `packages/engine/src/rule-settings.ts` name what each needs (`engines-node` needs `node`, `package-manager` needs `pnpm`), and `readCanonSource` checks it for every profile.
_Avoid_: lock, freeze

**Pin copy**:
A version of a pinned tool (node, bun, pnpm, proto) repeated outside `.prototools`: the tag of a `node` or `oven/bun` image in a Dockerfile's `FROM`, a `pnpm@<version>` literal in a Dockerfile, or a `proto-version`, `node-version` or `bun-version` input directly under a `with` in a workflow or a composite action. It is compared with the Pin at its own precision (`24` against `26.13.1` differs, `1.4` against `1.4.4` does not); a file with a copy that differs is one `toolchain-pin` Finding — a Drift whose Change rewrites every copy in the file and keeps the precision and the tag suffix (the hash after a pnpm version that changes is dropped). The Pin is the canon's, or the consumer's own when an Exception holds `.prototools`. The canon's `toolchain-pin` parameters (`sites`, `images`, `latest`) add places of their own, read with the places above (`sites`: a `<package>@<version>` literal in a Dockerfile, an input of a named action's step, a version after `--` behind an installer URL in a `run` line; `latest`: the value `latest` in these places is a copy of a tool whose Pin is N.N.N, and the Change writes the whole Pin; `images`: the tag of a named image in a Dockerfile `FROM`, `<tagPrefix><version>` with an optional suffix, follows a Catalog entry instead of a Pin, and an Exception `{ catalog, name }` on that entry holds it); a tool or catalog entry they name must exist in the canon. The finding names the tag of an image apart from the Pin copies. `pinCopies`, `pinEdits` in `packages/engine/src/toolchain-pins.ts`, `planToolchainPins` in `packages/engine/src/toolchain-pins-rule.ts`.
_Avoid_: duplicate pin, hardcoded version, pin site

**Action input pin**:
An input of a named action's step (`uses` before its first `@`) that the canon's settings keep on one version, `<prefix><version>`, for a tool that has no Pin in `.prototools`: the version lives in the `action-input-pin` parameters of the canon settings (`pins`: `tool`, `action`, `input`, `prefix`, `version`), while the version a Pin copy follows lives in `.prototools`. A workflow or composite action file whose input differs and can be replaced in place is one `action-input-pin` Finding — a Drift whose Change is a list of insertions by offsets, so the quotes and comments stay as they were and the edits merge with those of the Pin copy rule in the same file; a step without the input or with a value that cannot be replaced (an expression, a block scalar, a value or a `with` that has a YAML anchor or is taken by an alias) is one more Finding of the file with no Change, fixed by hand. `inputMismatches` in `packages/engine/src/action-input-pins.ts`, `planActionInputPins`, `checkActionInputPins` in `packages/engine/src/action-input-pins-rule.ts`.
_Avoid_: tool version input, action pin

**Own package**:
A package that reaches a Consumer with the Canon and matches an own-package pattern of the Canon settings (`@alxwlw/` in the owner's canon): a Catalog entry of the dev Catalog, or a dependency of the canon package. Sync keeps each in `minimumReleaseAgeExclude`, at its version (the `dev` Catalog entry, else the exact version in the dependencies of the canon package, else the canon's version) and the versions the lock file still holds, once `minimumReleaseAge` is above zero or the rule `release-age` writes it in the same run, and `stack sync-pr` waits for each in the registry. `ownPackages` in `packages/engine/src/own-packages.ts`.
_Avoid_: internal package, scoped package

**Release age**:
The key `minimumReleaseAge` of `pnpm-workspace.yaml`, in minutes. The rule `release-age` requires it to be set and at least `minutes`, a parameter of the canon settings; an absent or empty key is one Finding whose Change writes the number (`yaml-set`), a smaller value or one that is not a whole number of minutes is one Finding with no Change, fixed by hand or held by an Exception on the file. An explicit key makes pnpm, by default, refuse a version younger than the age that `minimumReleaseAgeExclude` does not cover, so the run that writes the key also plans the entries of the Own packages (`release-age-exclude`), unless an Exception holds the write. `releaseAge`, `planReleaseAge`, `checkReleaseAge` in `packages/engine/src/release-age.ts`.
_Avoid_: release delay, cooldown, quarantine

### Verdicts

**Finding**:
One statement that a consumer departs from the canon, with a `code` (`FindingCode`, such as `file-drift` or `inline-version`) and a `target` (the file, or the catalog entry, it is about). `Finding` in `packages/engine/src/findings.ts`.
_Avoid_: violation, error, issue

**Drift**:
A finding that `stack sync` can close, because it carries a `Change` (an edit of one file as data) that `applyChanges` writes, one write per file. A held drift drops its change and the rest still apply. The changes of one moved `catalog-source` pair (the references, the deletion of the old entry, the write of the canon's entry) are valid only together: one Exception address holds the references and the old entry, and a pair whose canon entry an Exception holds is not moved. A finding without a change, such as `engines-node`, is only reported. `Drift`, `Change`, `isDrift` in `packages/engine/src/findings.ts`; `applyChanges` in `packages/engine/src/apply.ts`.
_Avoid_: diff, mismatch

**Exception**:
A recorded reason, in the config file of the canon, why a consumer deliberately differs from the canon. It names an **address** (a `file`, or a `catalog` plus `name`) and covers the findings at that address; a covered finding is **held** (reported as suppressed, and left unapplied by `sync`). A **narrowed exception** also carries `rule`, the code of one finding, and covers only the findings of that code at its address (any other finding there stays open); `SUPPRESSIBLE` lists the codes an exception can hold, and `holdsItem` tells whether a set of exceptions holds a file or a catalog entry itself, which the pin-copy rule asks before it compares with the repo's own pins or with the canon's. An exception that covers nothing any more is itself a `stale-exception` finding. An exception on a `catalog` plus `name` also holds the `inline-version` finding of the same package in any `package.json`. `Exception`, `EXCEPTION_SHAPES`, `EXCEPTION_KEYS`, `exceptionProblem`, `exceptionSchema`, `covers`, `resolve`, `SUPPRESSIBLE`, `holdsItem` in `packages/engine/src/exceptions.ts`; `held` in `SyncResult`, `packages/engine/src/check.ts`.
_Avoid_: ignore, override, waiver

**Peer baseline**:
The peer-dependency issues a consumer with the `peers` group already has, recorded in the file `.<command>-peers-baseline.json` (`peersBaselineFile`: `command` from the canon's settings; for the owner's canon, `stack`), at the consumer's root, as `PeerEntry` records: importer, peer, kind (`unmet`, `missing`, `conflict`), the package that declares the peer, and for `unmet` the line of the version found (`versionLine`: the major, `0.minor`, or `0.0.patch`). Check compares what `pnpm peers check --lockfile-only --json` reports (`peersOutcome`, read through the `PeersReader` port) with it (`comparePeers`): an issue not recorded is a `peer-dependency` finding, a record no longer reported is `stale-peer-baseline`, and no lockfile or no usable pnpm answer is `peers-unavailable`. None of the three is held by an exception: the baseline plays that part. `packages/engine/src/peers.ts`, `readPeers` and `checkPeers` in `packages/engine/src/peers-rule.ts`.
_Avoid_: allowlist, snapshot, exceptions list

**Note**:
A line of Check's output saying that part of a rule group was skipped or accepted (the `diff` part outside a pull request, a `Tests-Removed` trailer, the result of a **Guardrails** tool), or a hint under a finding (the `Tests-Removed` hint under a removed-assertions violation); it never changes the exit code and no exception applies to it. `CheckReport.notes` in `packages/engine/src/check.ts`, `repoRulesNotes` in `packages/engine/src/repo-rules-rule.ts`.
_Avoid_: warning, info finding

**Repo rules**:
The rules of `@alxwlw/repo-rules` that Check runs in process for a consumer with the `repo-rules` group, at the version the engine depends on. A violation (repo-rules' own word for a place that breaks a rule) is a `repo-rules-violation` finding, an entry higher than reality is `stale-repo-rules-baseline`, and a call that did not run or whose answer cannot be read is `repo-rules-unavailable`. None of the three is held by an exception: the baseline of repo-rules plays that part. `stack sync-pr` lowers the fixed entries of that baseline before its commit and records no growth (`repoRulesDropFixedCall`, `repoRulesDropFixed`). `RepoRulesReader`, `readRepoRules` in `packages/engine/src/repo-rules.ts`, `checkRepoRules` and `repoRulesGroup` in `packages/engine/src/repo-rules-rule.ts`.
_Avoid_: lint, policy

**Guardrails**:
The group that checks the workflow files (see **Workflow hygiene**) and runs the six tools of the canon (actionlint, shellcheck, gitleaks, hadolint, markdownlint-cli2 and yamllint) on the files git tracks (gitleaks, hadolint, markdownlint-cli2 and yamllint run in a temporary copy of them, gitleaks also on the commits of a pull request) and turns their violations into findings: a violation at or above the threshold is a `guardrails-violation`, a tool that did not run or whose answer cannot be read is `guardrails-unavailable`. The version of actionlint, shellcheck, gitleaks and hadolint is the pin in the repo's `.prototools`, of markdownlint-cli2 the dependency of `@alxwlw/stack-engine`, of yamllint a constant in the engine, run through the pinned uv. No finding of the group is held by an exception. `GuardrailToolModule` in `packages/engine/src/guardrails-tool.ts` (each tool is one record), `GUARDRAIL_TOOLS` in `packages/engine/src/guardrails-list.ts` (the order of notes and findings), `walkGuardrails` in `packages/engine/src/guardrails-walk.ts` (one walk for all of them), `checkGuardrails` and `guardrailsGroup` in `packages/engine/src/guardrails-rule.ts`, `prBase` in `packages/engine/src/pr-base.ts`.
_Avoid_: lint, linters

**Workflow hygiene**:
The part of Guardrails that requires every workflow file directly under `.github/workflows` to declare `timeout-minutes` (in each job that runs on a runner), `permissions` and `concurrency` (at the top level or in each job; a workflow triggered only by `workflow_call` needs no `concurrency`). It checks that a key is present, not its value, and reports one `workflow-hygiene` finding per file. `checkWorkflowHygiene` in `packages/engine/src/workflow-hygiene.ts`.
_Avoid_: workflow lint, CI policy

**Sidecar**:
A container that a job starts next to itself (Postgres, Redis, MinIO) through the sidecar action, which waits until it is ready and removes it at the end of the job. It joins the network of a runner whose container the same Docker runs on a network of its own; for a runner on the machine of that Docker, or in its container on the `host` network, the port is published on `127.0.0.1`. Its label `stack.sidecar` names the repository, the run and the job. `.github/actions/sidecar/`.
_Avoid_: service, helper container

### Commands

**Check**:
Reports every finding of a consumer and fails when any is not held by an exception; it also returns notes (`CheckReport`), which do not change the exit code. The findings of the rule groups pass the same `resolve` as the others. `stack check` is the `check` entry of `COMMANDS` in `packages/engine/src/command.ts`; it calls `checkRepo` in `packages/engine/src/check.ts`. Its lines and exit code are assembled by `checkOutput` in `packages/engine/src/output.ts`, the one module that turns a finding into a line.
_Avoid_: lint, audit, verify

**Sync**:
Applies every drift the exceptions do not hold, so a following check has nothing left among the drifts. `stack sync` is the `sync` entry of `COMMANDS` in `packages/engine/src/command.ts`; it calls `syncRepo` in `packages/engine/src/check.ts`. Its lines are assembled by `syncOutput` in `packages/engine/src/output.ts`.
_Avoid_: update, apply, fix

**Peer baseline update**:
The only writer of the **Peer baseline**: `--init` records every current issue in a new file, no flag drops fixed records and refuses new ones, `--allow-grow` records the current set; `stack sync-pr` runs it as `drop-fixed`, which only drops fixed records and stays silent otherwise. A baseline that does not parse is never overwritten. `stack peers-baseline` is the `peers-baseline` entry of `COMMANDS` in `packages/engine/src/command.ts`; it calls `peersBaseline` in `packages/engine/src/peers-baseline.ts`.
_Avoid_: regenerate, refresh

### Releasing

**Lockstep version**:
The one version number that all published packages of a repository share, a row of its own per repository: here `@alxwlw/stack-engine` and `@alxwlw/repo-rules`, in `alxwlw/canon` the canon package and its presets. A dependency of one package on another of the same repository carries the same exact version; in a repository with a canon package, `setVersion` also writes it into every catalog entry of that package that names a package of the repository. `setVersion` in `packages/engine/src/release.ts`.
_Avoid_: unified version, monorepo version

**Floating major tag**:
The git tag `v1`, moved to the latest `v1.x.y` release so others can pin a major. In `alxwlw/stack` it holds the reusable workflows, the setup action, the sidecar action and the files that forward the former addresses of the Renovate presets to `alxwlw/canon`, whose own `v1` holds the presets themselves. The workflows and actions are referenced as `@v1` by the canon workflow files of the owner's canon (which call `check.yml`, `sync.yml`, `renovate.yml` and `renovate-post-sync.yml`), by the workflow of a consumer that calls `gates.yml` or the sidecar action, by a **Canon repository** written by `stack-engine create` (its `ci.yml`, `publish.yml` and `rollout.yml` call the setup action, `canon-publish.yml` or `canon-publish-registry.yml`, and `canon-rollout.yml`; the check and sync files of its canon call `check.yml` and `sync.yml`), and by `check.yml`, `gates.yml`, `sync.yml` and `renovate-post-sync.yml` themselves (which call the setup action). The presets are referenced as `#v1` in their paths.
_Avoid_: latest tag, alias tag

**Rollout**:
The push of a release of a canon out to its consumers: after its publish, `stack-engine rollout`, run by the reusable `canon-rollout.yml`, dispatches the sync workflow of the canon, `<command>-sync.yml`, in each consumer (a repository of an App installation with that workflow active), which runs `stack sync` and opens a PR. The consumer half ships in the package as `stack sync-pr` and closes the sync-PRs of older versions (`packages/engine/src/sync-pr.ts`); the sync workflow only calls that version of the package. A release of the engine rolls out nothing. `packages/engine/src/rollout.ts`, `.github/workflows/canon-rollout.yml`.
_Avoid_: deploy, propagation

**Post-sync hook**:
The `<command>:post-sync` script in a consumer's root `package.json`, where `<command>` is the canon's command (`stack:post-sync` for the owner's canon): the repository's own finishing step over what a version bump changed. `stack sync-pr` runs it for a sync PR (`packages/engine/src/sync-pr.ts`, with `VERSION` set); on `renovate/**` branches the reusable `renovate-post-sync.yml` runs it for a consumer with the group `renovate-post-sync`, without `VERSION` (its input `command` names the script, `stack` by default).
_Avoid_: postinstall, post-upgrade task

### Tests of the canon

**Fixture**:
A term of the tests of the owner's canon, which live in `alxwlw/canon`: a minimal consumer holding only its seed, which contains no canon file at all, seed-strategy ones included (typically a config file, a `package.json` and a workspace file without catalogs). Tests copy it and run a sync to obtain what a real consumer would have.
_Avoid_: snapshot, example repo

**Dogfood test**:
A term of the tests of the owner's canon: a test asserting that the root files of `alxwlw/canon` stay equal to the canon's, because that repository does not run `stack sync` on itself.
_Avoid_: self-check

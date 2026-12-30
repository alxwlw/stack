import { checkActionInputPins, planActionInputPins } from './action-input-pins-rule.ts';
import { applyChanges } from './apply.ts';
import type { Canon } from './canon.ts';
import { planCatalogMoves } from './catalog-moves.ts';
import { checkCatalogSource } from './catalog-source.ts';
import { checkCatalogs, planCatalogs } from './catalogs.ts';
import {
	checkDependabot,
	checkEnginesNode,
	checkInlineVersions,
	checkRenovatePreset,
} from './deps.ts';
import { type Exception, type Held, isHeld, resolve } from './exceptions.ts';
import { checkBlocks, planFiles } from './files.ts';
import type { Drift, Finding } from './findings.ts';
import { guardrailsGroup } from './guardrails-rule.ts';
import { checkMoonToolchains, checkMoonV1Toolchain } from './moon-toolchains.ts';
import { checkMoonDefaultBranch, planMoonDefaultBranch } from './moon-workspace.ts';
import { planPackageManager } from './package-manager.ts';
import { peersGroup } from './peers-rule.ts';
import { prBase } from './pr-base.ts';
import { checkReleaseAge, planReleaseAge, planReleaseAgeExcludes } from './release-age.ts';
import { movesFor, planRenovateMoves } from './renovate-moves.ts';
import { loadRepo, type Repo } from './repo.ts';
import { repoRulesGroup } from './repo-rules-rule.ts';
import { planRules, reportRules, type RuleTable } from './rule.ts';
import { type GroupPorts, type RuleGroupModule, runGroups } from './rule-group.ts';
import type { RuleGroup } from './rule-settings.ts';
import { checkSeedExtends } from './seed-extends.ts';
import { planToolchainPins } from './toolchain-pins-rule.ts';

/** Table of the rules outside groups: a name from RULE_NAMES → module; a name without an entry does not compile. */
export const RULE_MODULES = {
	'release-age': {
		plan: (repo, _canon, params) => planReleaseAge(repo, params.minutes),
		report: (repo, _canon, params) => checkReleaseAge(repo, params.minutes),
	},
	'release-age-exclude': {
		plan: (repo, canon, _params, exceptions) => planReleaseAgeExcludes(repo, canon, exceptions),
	},
	'package-manager': { plan: (repo, canon) => planPackageManager(repo, canon) },
	'inline-version': { report: (repo, canon) => checkInlineVersions(repo, canon) },
	'catalog-source': {
		plan: (repo, canon, _params, exceptions) => planCatalogMoves(repo, canon, exceptions),
		report: (repo, canon, _params, exceptions) => checkCatalogSource(repo, canon, exceptions),
	},
	'engines-node': { report: (repo, canon) => checkEnginesNode(repo, canon) },
	'renovate-preset': {
		plan: (repo, canon, params) => planRenovateMoves(repo, movesFor(repo, canon, params.moved)),
		report: (repo, canon, params) => checkRenovatePreset(repo, canon, params),
	},
	'dependabot-config': { report: (repo) => checkDependabot(repo) },
	'canon-not-extended': {
		report: (repo, canon, params) => checkSeedExtends(repo, canon, params.seeds),
	},
	'moon-toolchain-version': { report: (repo, canon) => checkMoonToolchains(repo, canon) },
	'moon-v1-toolchain': { report: (repo) => checkMoonV1Toolchain(repo) },
	'moon-default-branch': {
		plan: (repo, _canon, params) => planMoonDefaultBranch(repo, params.branch),
		report: (repo, _canon, params) => checkMoonDefaultBranch(repo, params.branch, params.reason),
	},
	'toolchain-pin': {
		plan: (repo, canon, params, exceptions) => planToolchainPins(repo, canon, params, exceptions),
	},
	'action-input-pin': {
		plan: (repo, canon, params) => planActionInputPins(repo, canon, params),
		report: (repo, canon, params) => checkActionInputPins(repo, canon, params),
	},
} satisfies RuleTable;

// The drift plan: everything sync can close — files, catalogs, then the edits of the enabled rules in RULE_NAMES order
// (release-age, release-age-exclude, packageManager, moving references to the canon catalog, former addresses of the
// Renovate presets, the moon default branch, copies of toolchain pins, action inputs). Order does not affect the
// result: planCatalogs counts needed entries by the references after the move, so a second sync changes nothing.
// Insertions of different rules into one file do not depend on each other: sync merges them into one list by offsets
// and they do not overlap — the rules do not edit the same value (input names in the canon settings do not coincide,
// and the action input rule does not replace a literal under an anchor or behind a reference). The insertion rules do
// not edit the files the canon writes whole (for the Renovate config see movesFor), so a canon write never collides
// with insertions. sync applies the edits the exceptions left; the edits of one catalog-source pair share one exception
// address and are not held separately. Exceptions are needed by those whose plan depends on what is held: catalogs
// (references of a held pair stay on the old catalog), moving references (a pair is not moved onto a held canon entry),
// pin copies (a held .prototools changes which pins they are compared with) and release-age-exclude entries (a held
// minimumReleaseAge key will not be written, so it needs no entries); resolve suppresses the findings themselves.
export function plan(repo: Repo, canon: Canon, exceptions: readonly Exception[] = []): Drift[] {
	return [
		...planFiles(repo, canon),
		...planCatalogs(repo, canon, exceptions),
		...planRules(RULE_MODULES, repo, canon, exceptions),
	];
}

// Findings over the repository snapshot in this order: the plan, the loader's unreadable files, canon blocks without an
// edit, catalog entries without an edit, the report-only findings of the enabled rules in RULE_NAMES order. checkRepo
// adds the findings of the rule groups; all of them together pass through the exceptions, then come the stale
// exceptions.
export function check(repo: Repo, canon: Canon, exceptions: Exception[]): Finding[] {
	return resolveWith(repo, canon, exceptions, []);
}

function resolveWith(
	repo: Repo,
	canon: Canon,
	exceptions: Exception[],
	groupFindings: Finding[],
): Finding[] {
	const r = resolve(
		[
			...plan(repo, canon, exceptions),
			...repo.unreadable,
			...checkBlocks(repo, canon),
			...checkCatalogs(repo, canon, exceptions),
			...reportRules(RULE_MODULES, repo, canon, exceptions),
			...groupFindings,
		],
		exceptions,
	);
	return [...r.findings, ...r.stale];
}

/** Table of the rule groups: a name from RULE_GROUPS → the group function; a name without an entry does not compile. */
export const RULE_GROUP_MODULES = {
	peers: peersGroup,
	'repo-rules': repoRulesGroup,
	guardrails: guardrailsGroup,
} satisfies Record<RuleGroup, RuleGroupModule<never>>;
/** Ports of `checkRepo`: a group's port is derived from its function, only an enabled group needs it. */
export type CheckPorts = GroupPorts<typeof RULE_GROUP_MODULES>;
/** Run inputs for the rule groups: ports, environment and the value of --base. */
export interface CheckInputs {
	ports: CheckPorts;
	env: NodeJS.ProcessEnv;
	base?: string;
}
/** Result of check: findings (they block unless held) and notes (they do not change the exit code). */
export interface CheckReport {
	findings: Finding[];
	notes: string[];
}

// runGroups walks the groups in canon.rules order: each reads its port and returns findings and notes;
// an enabled group without a port is an error. Group findings pass the same resolve as the snapshot rules.
export function checkRepo(
	repoRoot: string,
	canon: Canon,
	exceptions: Exception[],
	inputs: CheckInputs = { ports: {}, env: {} },
): CheckReport {
	const repo = loadRepo(repoRoot, canon);
	// The PR base is one value per run: the groups read it ready-made.
	const ctx = { repoRoot, repo, env: inputs.env, prBase: prBase(inputs.base, inputs.env), canon };
	const groups = runGroups(RULE_GROUP_MODULES, canon.rules, ctx, inputs.ports);
	return {
		findings: resolveWith(repo, canon, exceptions, groups.findings),
		notes: groups.notes,
	};
}

export interface SyncResult {
	applied: Drift[];
	held: Held<Drift>[];
}

// sync is the same plan, but what an exception holds is not applied (why — see resolve):
// an exception holds both check and sync, they match the same way. The disk is read once, by the loader:
// the applier takes the current content from the same snapshot.
export function syncRepo(repoRoot: string, canon: Canon, exceptions: Exception[]): SyncResult {
	const repo = loadRepo(repoRoot, canon);
	const result: SyncResult = { applied: [], held: [] };
	for (const d of resolve(plan(repo, canon, exceptions), exceptions).findings) {
		if (isHeld(d)) result.held.push(d);
		else result.applied.push(d);
	}
	// Edits are collected per file: the applier writes a file at most once.
	applyChanges(
		repoRoot,
		result.applied.map((d) => d.change),
		repo.files,
	);
	return result;
}

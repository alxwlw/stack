import type { Canon } from './canon.ts';
import type { Exception } from './exceptions.ts';
import type { Drift, Finding } from './findings.ts';
import type { Repo } from './repo.ts';
import { RULE_NAMES, type RuleName, type RuleParams } from './rule-settings.ts';

/** A built-in rule outside groups: an edit sync can close (`plan`) and/or report-only findings (`report`). */
export interface RuleModule<P> {
	plan?: (repo: Repo, canon: Canon, params: P, exceptions: readonly Exception[]) => Drift[];
	report?: (repo: Repo, canon: Canon, params: P, exceptions: readonly Exception[]) => Finding[];
}

/** Rule table: a name from RULE_NAMES → module; a name without an entry does not compile. */
export type RuleTable = { [K in RuleName]: RuleModule<RuleParams[K]> };

type AnyModule = RuleModule<RuleParams[RuleName]>;

// The walk goes over RULE_NAMES, not the settings keys: the order of findings does not depend on the order in JSON.
// A rule that is not in canon.settings.rules is off.
function walk<T>(
	table: RuleTable,
	canon: Canon,
	run: (mod: AnyModule, params: RuleParams[RuleName]) => T[] | undefined,
): T[] {
	const out: T[] = [];
	for (const name of RULE_NAMES) {
		const params = canon.settings.rules[name];
		if (params === undefined) continue;
		// TS does not tie the name to the parameter type of its entry (a correlated union): params is taken from settings
		// by the same name, so it belongs to exactly this rule.
		out.push(...(run(table[name] as AnyModule, params) ?? []));
	}
	return out;
}

export function planRules(
	table: RuleTable,
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Drift[] {
	return walk(table, canon, (mod, params) => mod.plan?.(repo, canon, params, exceptions));
}

export function reportRules(
	table: RuleTable,
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Finding[] {
	return walk(table, canon, (mod, params) => mod.report?.(repo, canon, params, exceptions));
}

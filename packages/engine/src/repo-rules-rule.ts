// The rule of the repo-rules group: findings and notes from the outcome of two repo-rules calls (pure functions over
// values) and the repoRulesGroup group itself — through the port it calls repo-rules up to two times (check and
// diff from the PR base) in readRepoRules; output parsing is repo-rules.ts.

import type { Finding } from './findings.ts';
import {
	readRepoRules,
	type RepoRulesOutcome,
	type RepoRulesPart,
	type RepoRulesReader,
} from './repo-rules.ts';
import type { RuleGroupModule } from './rule-group.ts';

const TRAILER_HINT =
	'repo-rules diff: intended? add a commit trailer "Tests-Removed: <reason>" in the range';

function partFindings(
	part: RepoRulesPart | { skipped: string },
	target: string,
	command: string,
): Finding[] {
	if ('skipped' in part) return [];
	if ('unavailable' in part) {
		return [{ code: 'repo-rules-unavailable', target, message: part.unavailable }];
	}
	return [
		...part.violations.map((v): Finding => ({
			code: 'repo-rules-violation',
			target: v.line > 0 ? `${v.path}:${v.line}` : v.path,
			message: `${v.rule}: ${v.message}`,
		})),
		...part.stale.map((s): Finding => ({
			code: 'stale-repo-rules-baseline',
			target: s.path,
			message: `${s.rule}: recorded ${s.baseline}, now ${s.actual}; lower it with: ${command} repo-rules baseline`,
		})),
	];
}

export function checkRepoRules(outcome: RepoRulesOutcome, command: string): Finding[] {
	return [
		...partFindings(outcome.check, 'repo-rules check', command),
		...partFindings(outcome.diff, 'repo-rules diff', command),
	];
}

// A note is a part of the check that was skipped or is worth knowing; it does not change the exit code.
export function repoRulesNotes(outcome: RepoRulesOutcome): string[] {
	const notes: string[] = [];
	if (!('unavailable' in outcome.check)) {
		for (const n of outcome.check.notes) notes.push(`repo-rules check: ${n}`);
	}
	const diff = outcome.diff;
	if ('skipped' in diff) notes.push(`repo-rules diff: skipped (${diff.skipped})`);
	else if (!('unavailable' in diff)) {
		for (const n of diff.notes) notes.push(`repo-rules diff: ${n}`);
		if (diff.violations.length > 0) notes.push(TRAILER_HINT);
	}
	return notes;
}

// The repo-rules group: up to two calls through the port (check and diff from the PR base); the reader gets the
// run env.
export const repoRulesGroup: RuleGroupModule<RepoRulesReader> = (ctx, read) => {
	const outcome = readRepoRules(ctx.repoRoot, read, ctx.env, ctx.prBase);
	return {
		findings: checkRepoRules(outcome, ctx.canon.settings.command),
		notes: repoRulesNotes(outcome),
	};
};

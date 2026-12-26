// The port of the repo-rules group: one call of `main` from the repo-rules package with captured output, which calls
// to make and how to read their outcome. The group's rule is repo-rules-rule.ts; here are only values and parsing.

import type { PrBase } from './pr-base.ts';

/** One call of `main` of repo-rules: the exit code and the captured lines, joined with `\n`. */
export interface RepoRulesRun {
	code: number;
	out: string;
	err: string;
}
/** Port: a repo-rules call in process. A repo-rules failure is not an exception but code 2 in the answer. */
export type RepoRulesReader = (argv: string[], env: NodeJS.ProcessEnv) => RepoRulesRun;

export interface RepoRulesViolation {
	rule: string;
	path: string;
	line: number;
	message: string;
}
export interface RepoRulesStale {
	rule: string;
	path: string;
	baseline: number;
	actual: number;
}
export interface RepoRulesReport {
	violations: RepoRulesViolation[];
	stale: RepoRulesStale[];
	notes: string[];
}
export type RepoRulesPart = RepoRulesReport | { unavailable: string };
export interface RepoRulesOutcome {
	check: RepoRulesPart;
	// skipped — the reason from PrBase, without the word "skipped"
	diff: RepoRulesPart | { skipped: string };
}

const ERROR_PREFIX = 'repo-rules: ';

/** Arguments of the repo-rules mode "remove fixed entries from the baseline": sync-pr calls it. */
export function repoRulesDropFixedCall(repoRoot: string): string[] {
	return ['-C', repoRoot, 'baseline', '--drop-fixed'];
}

// The failure reason: the first non-empty stderr line without the repo-rules prefix; if stderr is empty, the exit code.
function failureReason(run: RepoRulesRun): string {
	const first = run.err.split('\n').find((l) => l.trim() !== '');
	if (first === undefined) return `exited with ${run.code}`;
	return first.startsWith(ERROR_PREFIX) ? first.slice(ERROR_PREFIX.length) : first;
}

/** What sync-pr prints for the outcome of the mode: the repo-rules lines on code 0, else the failure reason. */
export interface RepoRulesDropFixed {
	out: string[];
	err: string[];
}

export function repoRulesDropFixed(run: RepoRulesRun): RepoRulesDropFixed {
	if (run.code === 0) return { out: run.out.split('\n').filter((l) => l.trim() !== ''), err: [] };
	return { out: [], err: [failureReason(run)] };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

function violationOf(v: unknown): RepoRulesViolation | undefined {
	if (!isRecord(v)) return undefined;
	const { rule, path, line, message } = v;
	if (typeof rule !== 'string' || typeof path !== 'string') return undefined;
	if (typeof line !== 'number' || typeof message !== 'string') return undefined;
	return { rule, path, line, message };
}

function staleOf(v: unknown): RepoRulesStale | undefined {
	if (!isRecord(v)) return undefined;
	const { rule, path, baseline, actual } = v;
	if (typeof rule !== 'string' || typeof path !== 'string') return undefined;
	if (typeof baseline !== 'number' || typeof actual !== 'number') return undefined;
	return { rule, path, baseline, actual };
}

// The whole list or undefined: one bad item makes the whole answer bad.
function listOf<T>(v: unknown, one: (x: unknown) => T | undefined): T[] | undefined {
	if (!Array.isArray(v)) return undefined;
	const out: T[] = [];
	for (const x of v) {
		const item = one(x);
		if (item === undefined) return undefined;
		out.push(item);
	}
	return out;
}

const noteOf = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);

export function repoRulesPart(run: RepoRulesRun): RepoRulesPart {
	if (run.code !== 0 && run.code !== 1) {
		return { unavailable: failureReason(run) };
	}
	let data: unknown;
	try {
		data = JSON.parse(run.out);
	} catch {
		return { unavailable: 'output is not JSON' };
	}
	if (!isRecord(data)) return { unavailable: 'output has an unexpected shape: not an object' };
	const violations = listOf(data.violations, violationOf);
	if (violations === undefined)
		return { unavailable: 'output has an unexpected shape: violations' };
	const stale = listOf(data.stale, staleOf);
	if (stale === undefined) return { unavailable: 'output has an unexpected shape: stale' };
	const notes = listOf(data.notes, noteOf);
	if (notes === undefined) return { unavailable: 'output has an unexpected shape: notes' };
	// Code 1 with no violations and no stale entries is an answer that cannot be trusted as "clean".
	if (run.code === 1 && violations.length === 0 && stale.length === 0) {
		return { unavailable: 'exited with 1 and reported nothing' };
	}
	return { violations, stale, notes };
}

export function readRepoRules(
	repoRoot: string,
	read: RepoRulesReader,
	env: NodeJS.ProcessEnv,
	pr: PrBase,
): RepoRulesOutcome {
	const check = repoRulesPart(read(['-C', repoRoot, 'check', '--json'], env));
	if (!('base' in pr)) return { check, diff: pr };
	return {
		check,
		diff: repoRulesPart(read(['-C', repoRoot, 'diff', '--json', '--base', pr.base], env)),
	};
}

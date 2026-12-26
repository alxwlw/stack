// The rule of the guardrails group: findings and notes from the outcome of the walk (pure functions over values) and
// the group itself, guardrailsGroup: it calls walkGuardrails over the list of entries — `git ls-files`, the tools
// and the entries' steps go through the run port, the walk itself copies the files into a temporary directory — and
// adds workflow hygiene to the findings.

import type { Finding } from './findings.ts';
import { GUARDRAIL_TOOLS } from './guardrails-list.ts';
import type { GuardrailRunner } from './guardrails-port.ts';
import type { ToolViolation } from './guardrails-tool.ts';
import { type GuardrailsOutcome, walkGuardrails } from './guardrails-walk.ts';
import type { RuleGroupModule } from './rule-group.ts';
import { checkWorkflowHygiene } from './workflow-hygiene.ts';

function byPathThenLine(a: ToolViolation<string>, b: ToolViolation<string>): number {
	if (a.path !== b.path) return a.path < b.path ? -1 : 1;
	return a.line - b.line;
}

function violationFindings(violations: readonly ToolViolation<string>[]): Finding[] {
	return [...violations].sort(byPathThenLine).map((v) => ({
		code: 'guardrails-violation',
		target: v.line > 0 ? `${v.path}:${v.line}` : v.path,
		message: `${v.tool} ${v.rule}: ${v.message}`,
	}));
}

// Order: the tools of the list, inside them path, line; findings of the entries' steps go after all tools.
// Line <= 0 is a target without a number.
export function checkGuardrails<N extends string>(outcome: GuardrailsOutcome<N>): Finding[] {
	if ('unavailable' in outcome) {
		return [
			{ code: 'guardrails-unavailable', target: 'git ls-files', message: outcome.unavailable },
		];
	}
	const findings: Finding[] = [];
	for (const { name, part } of outcome.tools) {
		if ('skipped' in part) continue;
		if ('unavailable' in part) {
			findings.push({ code: 'guardrails-unavailable', target: name, message: part.unavailable });
			continue;
		}
		findings.push(...violationFindings(part.violations));
	}
	for (const { label, part } of outcome.steps) {
		if ('unavailable' in part) {
			findings.push({ code: 'guardrails-unavailable', target: label, message: part.unavailable });
		} else if ('violations' in part) findings.push(...violationFindings(part.violations));
	}
	return findings;
}

// A line per tool in list order, then a line per step; notes do not change the exit code.
export function guardrailsNotes<N extends string>(outcome: GuardrailsOutcome<N>): string[] {
	if ('unavailable' in outcome) return [];
	const lines = outcome.tools.map(({ name, part }) => {
		if ('skipped' in part) return `guardrails ${name}: skipped (no files)`;
		if ('unavailable' in part) return `guardrails ${name}: unavailable`;
		return `guardrails ${name} ${part.version}: ${part.files} file(s), ${part.violations.length} finding(s)`;
	});
	for (const { label, part } of outcome.steps) {
		if ('skipped' in part) lines.push(`guardrails ${label}: skipped (${part.skipped})`);
		else if ('unavailable' in part) lines.push(`guardrails ${label}: unavailable`);
		else {
			lines.push(`guardrails ${label} ${part.heading}: ${part.violations.length} finding(s)`);
		}
	}
	return lines;
}

/** Findings: tools, the entries' steps, then workflow hygiene over ctx.repo.files. */
export const guardrailsGroup: RuleGroupModule<GuardrailRunner> = (ctx, run) => {
	const outcome = walkGuardrails(GUARDRAIL_TOOLS, {
		repoRoot: ctx.repoRoot,
		prototools: ctx.repo.files.get('.prototools'),
		port: { run, env: ctx.env },
		prBase: ctx.prBase,
	});
	return {
		findings: [...checkGuardrails(outcome), ...checkWorkflowHygiene(ctx.repo.files)],
		notes: guardrailsNotes(outcome),
	};
};

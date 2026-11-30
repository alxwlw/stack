// Правило группы guardrails: находки и пометки из исхода обхода (чистые функции над значениями) и
// сама группа guardrailsGroup: она зовёт walkGuardrails над списком записей — через порт run идут
// `git ls-files`, инструменты и шаги записей, копию файлов во временный каталог обход делает сам — и
// добавляет к находкам гигиену workflow.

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

// Порядок: инструменты списка, внутри — путь, строка; находки шагов записей идут после всех инструментов.
// Строка <= 0 — цель без номера.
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

// Строка на инструмент в порядке списка, затем строка на шаг; выход пометки не меняют.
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

/** Находки: инструменты, шаги записей, затем гигиена workflow по ctx.repo.files. */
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

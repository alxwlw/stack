// Переходник к прежней форме читателя: старые тесты читателя проверяют через него обход. Фаза 3
// удаляет этот файл вместе с ними.

import { GUARDRAIL_TOOLS, type GuardrailTool, type GuardrailViolation } from './guardrails-list.ts';
import type { GuardrailsPort } from './guardrails-port.ts';
import { checkGuardrails as checkOutcome, guardrailsNotes as notesOf } from './guardrails-rule.ts';
import type { Unavailable } from './guardrails-tool.ts';
import {
	type GuardrailsOutcome,
	launchEnvironment as launchEnvironmentOf,
	type ToolPart,
	walkGuardrails,
} from './guardrails-walk.ts';
import type { PrBase } from './pr-base.ts';

export type LegacyCommits =
	| { skipped: string }
	| Unavailable
	| { range: string; violations: GuardrailViolation[] };

export type LegacyOutcome =
	| Unavailable
	| { tools: Record<GuardrailTool, ToolPart<GuardrailTool>>; commits: LegacyCommits };

const COMMITS_LABEL = 'gitleaks commits';

export function readGuardrails(
	repoRoot: string,
	prototools: string | undefined,
	port: GuardrailsPort,
	pr: PrBase,
): LegacyOutcome {
	const out = walkGuardrails(GUARDRAIL_TOOLS, { repoRoot, prototools, port, prBase: pr });
	if ('unavailable' in out) return out;
	const step = out.steps.find((s) => s.label === COMMITS_LABEL);
	if (step === undefined) throw new Error(`no step ${COMMITS_LABEL}`);
	const part = step.part;
	return {
		tools: Object.fromEntries(out.tools.map((t) => [t.name, t.part])) as Record<
			GuardrailTool,
			ToolPart<GuardrailTool>
		>,
		commits: 'heading' in part ? { range: part.heading, violations: part.violations } : { ...part },
	};
}

export function launchEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return launchEnvironmentOf(GUARDRAIL_TOOLS, env);
}

// Старый исход в новую форму: части — по списку, коммиты — шаг с меткой коммитов.
function toOutcome(legacy: LegacyOutcome): GuardrailsOutcome<GuardrailTool> {
	if ('unavailable' in legacy) return legacy;
	const { commits } = legacy;
	return {
		tools: GUARDRAIL_TOOLS.map(({ name }) => ({ name, part: legacy.tools[name] })),
		steps: [
			{
				label: COMMITS_LABEL,
				part:
					'range' in commits ? { heading: commits.range, violations: commits.violations } : commits,
			},
		],
	};
}

export const checkGuardrails = (legacy: LegacyOutcome) => checkOutcome(toOutcome(legacy));
export const guardrailsNotes = (legacy: LegacyOutcome) => notesOf(toOutcome(legacy));

import { actionlintTool } from './guardrails-actionlint.ts';
import { gitleaksTool } from './guardrails-gitleaks.ts';
import { hadolintTool } from './guardrails-hadolint.ts';
import { markdownlintTool } from './guardrails-markdownlint.ts';
import { shellcheckTool } from './guardrails-shellcheck.ts';
import type { ToolViolation } from './guardrails-tool.ts';
import { yamllintTool } from './guardrails-yamllint.ts';

// Порядок находок и пометок. Инструмент группы — запись здесь и module рядом.
export const GUARDRAIL_TOOLS = [
	actionlintTool,
	shellcheckTool,
	gitleaksTool,
	hadolintTool,
	markdownlintTool,
	yamllintTool,
] as const;

export type GuardrailTool = (typeof GUARDRAIL_TOOLS)[number]['name'];
export type GuardrailViolation = ToolViolation<GuardrailTool>;

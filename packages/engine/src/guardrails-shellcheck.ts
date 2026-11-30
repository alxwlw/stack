import { shellScripts } from './guardrails-files.ts';
import {
	failureReason,
	type GuardrailRun,
	type GuardrailToolModule,
	type ToolViolation,
	type Unavailable,
} from './guardrails-tool.ts';

// Окружение запуска shellcheck без SHELLCHECK_OPTS: переменная подменяет порог и флаги, и чужая
// настройка из окружения сделала бы прогон другим, чем у соседа. Вход не меняется.
export function shellcheckEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const out = { ...env };
	delete out.SHELLCHECK_OPTS;
	return out;
}

// Уровни ниже порога: `info` и `style` не находка. Общий порог группы: им же пользуется actionlint
// для shellcheck внутри себя. Любой другой уровень (и незнакомый) — находка.
export const QUIET_LEVELS: ReadonlySet<string> = new Set(['info', 'style']);

// Без -x, -S и --norc: решения репозитория (.shellcheckrc, директивы) действуют, порог — в разборе.
// `--` перед путями: файл с именем `-x` или `--norc` в корне не должен читаться как флаг.
export function shellcheckArgv(files: readonly string[]): string[] {
	return ['-f', 'json1', '--', ...files];
}

const SHAPE = 'output has an unexpected shape: comments';

// Разбор json1: код 0 и 1 — вывод, прочее — недоступность. stderr при разобранном выводе не читается.
export function parseShellcheck(run: GuardrailRun): ToolViolation<'shellcheck'>[] | Unavailable {
	if (run.code !== 0 && run.code !== 1) return { unavailable: failureReason(run) };
	let data: unknown;
	try {
		data = JSON.parse(run.out);
	} catch {
		return { unavailable: 'output is not JSON' };
	}
	const comments =
		typeof data === 'object' && data !== null
			? (data as { comments?: unknown }).comments
			: undefined;
	if (!Array.isArray(comments)) return { unavailable: SHAPE };
	const found: ToolViolation<'shellcheck'>[] = [];
	for (const item of comments as unknown[]) {
		if (typeof item !== 'object' || item === null) return { unavailable: SHAPE };
		const c = item as Record<string, unknown>;
		const { file, line, level, code, message } = c;
		if (
			typeof file !== 'string' ||
			typeof line !== 'number' ||
			typeof level !== 'string' ||
			typeof code !== 'number' ||
			typeof message !== 'string'
		) {
			return { unavailable: SHAPE };
		}
		if (QUIET_LEVELS.has(level)) continue;
		found.push({ tool: 'shellcheck', rule: `SC${code}`, path: file, line, message });
	}
	if (run.code === 1 && comments.length === 0) {
		return { unavailable: 'exited with 1 and reported nothing' };
	}
	return found;
}

export const shellcheckTool = {
	name: 'shellcheck',
	files: ({ root, files }) => shellScripts(root, files),
	binary: {
		proto: 'shellcheck',
		versionArgv: ['--version'],
		version: (out) => /^version:\s*(\d+\.\d+\.\d+)\s*$/m.exec(out)?.[1],
	},
	place: 'root',
	environment: shellcheckEnvironment,
	argv: ({ set }) => shellcheckArgv(set),
	parse: parseShellcheck,
} satisfies GuardrailToolModule<'shellcheck'>;

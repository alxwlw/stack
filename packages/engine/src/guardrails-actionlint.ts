import { workflowFiles } from './guardrails-files.ts';
import { QUIET_LEVELS } from './guardrails-shellcheck.ts';
import {
	bareVersion,
	failureReason,
	type GuardrailRun,
	type GuardrailToolModule,
	type ToolViolation,
	type Unavailable,
} from './guardrails-tool.ts';

// Flags before files. shellcheck is the path of the pinned binary or empty (explicitly off: otherwise actionlint
// takes the one found in PATH); pyflakes is not pinned and is always off.
export function actionlintArgv(shellcheck: string | undefined, files: readonly string[]): string[] {
	return ['-format', '{{json .}}', `-shellcheck=${shellcheck ?? ''}`, '-pyflakes=', ...files];
}

const SHAPE = 'output has an unexpected shape: errors';

const SHELLCHECK_MESSAGE =
	/^shellcheck reported issue in this script: SC(\d+):([a-z]+):\d+:\d+: (.*)$/s;

// Parsing `-format '{{json .}}'`: codes 0 and 1 are output, anything else is unavailability. When the output parses,
// stderr is not read. A shellcheck finding inside actionlint is held to the same threshold as shellcheck itself.
export function parseActionlint(run: GuardrailRun): ToolViolation<'actionlint'>[] | Unavailable {
	if (run.code !== 0 && run.code !== 1) return { unavailable: failureReason(run) };
	if (run.code === 0 && run.out.trim() === '') return [];
	let data: unknown;
	try {
		data = JSON.parse(run.out);
	} catch {
		return { unavailable: 'output is not JSON' };
	}
	if (!Array.isArray(data)) return { unavailable: SHAPE };
	const found: ToolViolation<'actionlint'>[] = [];
	for (const item of data as unknown[]) {
		if (typeof item !== 'object' || item === null) return { unavailable: SHAPE };
		const { message, filepath, line, kind } = item as Record<string, unknown>;
		if (
			typeof message !== 'string' ||
			typeof filepath !== 'string' ||
			typeof line !== 'number' ||
			typeof kind !== 'string'
		) {
			return { unavailable: SHAPE };
		}
		if (kind !== 'shellcheck') {
			found.push({ tool: 'actionlint', rule: kind, path: filepath, line, message });
			continue;
		}
		const m = SHELLCHECK_MESSAGE.exec(message);
		if (m === null) {
			found.push({ tool: 'actionlint', rule: 'shellcheck', path: filepath, line, message });
		} else if (!QUIET_LEVELS.has(m[2] ?? '')) {
			found.push({
				tool: 'actionlint',
				rule: `SC${m[1] ?? ''}`,
				path: filepath,
				line,
				message: m[3] ?? '',
			});
		}
	}
	if (run.code === 1 && data.length === 0) {
		return { unavailable: 'exited with 1 and reported nothing' };
	}
	return found;
}

// actionlint takes the pinned shellcheck as a companion: the `shellcheck` entry of the list (companion) gives its path.
export const actionlintTool = {
	name: 'actionlint',
	files: ({ files }) => workflowFiles(files),
	binary: {
		proto: 'actionlint',
		versionArgv: ['-version'],
		version: bareVersion,
	},
	place: 'root',
	companion: 'shellcheck',
	argv: ({ set, companion }) => actionlintArgv(companion, set),
	parse: parseActionlint,
} satisfies GuardrailToolModule<'actionlint'>;

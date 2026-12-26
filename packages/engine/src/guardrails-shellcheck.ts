import { shellScripts } from './guardrails-files.ts';
import {
	failureReason,
	type GuardrailRun,
	type GuardrailToolModule,
	type ToolViolation,
	type Unavailable,
} from './guardrails-tool.ts';

// Environment of a shellcheck run without SHELLCHECK_OPTS: the variable replaces the threshold and flags, and a
// foreign setting from the environment would make the run differ between machines. The input is not modified.
export function shellcheckEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const out = { ...env };
	delete out.SHELLCHECK_OPTS;
	return out;
}

// Levels below the threshold: `info` and `style` are not findings. The common threshold of the group: actionlint uses
// it too for the shellcheck inside it. Any other level (an unknown one too) is a finding.
export const QUIET_LEVELS: ReadonlySet<string> = new Set(['info', 'style']);

// Without -x, -S and --norc: the repository's decisions (.shellcheckrc, directives) apply, the threshold is in parsing.
// `--` before the paths: a file named `-x` or `--norc` in the root must not be read as a flag.
export function shellcheckArgv(files: readonly string[]): string[] {
	return ['-f', 'json1', '--', ...files];
}

const SHAPE = 'output has an unexpected shape: comments';

// Parsing json1: codes 0 and 1 are output, anything else is unavailability. When the output parses, stderr is not read.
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

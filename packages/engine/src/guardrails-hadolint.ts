import { dockerfiles } from './guardrails-files.ts';
import {
	failureReason,
	type GuardrailRun,
	type GuardrailToolModule,
	type ToolViolation,
	type Unavailable,
} from './guardrails-tool.ts';

// Environment of a hadolint run without any HADOLINT_*: they change levels, ignores and the output format, and a
// foreign setting from the environment would make the run differ from the neighbour's. The input is not modified.
export function hadolintEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('HADOLINT_')));
}

// `-f json`: the output is parsed, not read by eye. `--no-fail`: without it code 1 means everything at once
// (findings, a missing file, an unknown flag), and unavailability cannot be told from a finding; with it
// findings and a clean run give code 0 with JSON, and code 1 stays a failure. The threshold is the level from the output,
// not the exit code. `--` before the paths: a file `-x.Dockerfile` must not be read as a flag.
// An empty stderr is required: a broken repository config gives no error, hadolint prints
// `Error parsing your config file` to stderr and goes on with the default config, code 0 (parseHadolint).
export function hadolintArgv(files: readonly string[]): string[] {
	return ['-f', 'json', '--no-fail', '--', ...files];
}

const SHAPE = 'output has an unexpected shape: findings';
const LEVELS: ReadonlySet<string> = new Set(['error', 'warning', 'info', 'style']);
// Below the threshold: `info` and `style` are not findings.
const FINDING_LEVELS: ReadonlySet<string> = new Set(['error', 'warning']);

// The unavailability note is one short line: hadolint prints a config error as one line with
// literal `\n` (backslash and `n`) and a retelling of the parse; the part up to the first such
// literal or line break is taken.
export function shortReason(line: string): string {
	const cut = line.search(/\\n|[\r\n]/);
	return (cut === -1 ? line : line.slice(0, cut)).trim();
}

// Parsing: code 0, empty stderr and a JSON array of the right shape; otherwise unavailability. A finding is `error` and
// `warning` (DL1000, "does not parse", is `error` too).
export function parseHadolint(run: GuardrailRun): ToolViolation<'hadolint'>[] | Unavailable {
	if (run.code !== 0) return { unavailable: shortReason(failureReason(run)) };
	if (run.err.trim() !== '') {
		const first = run.err
			.split('\n')
			.map((l) => l.trim())
			.find((l) => l !== '');
		return { unavailable: shortReason(first ?? run.err.trim()) };
	}
	let data: unknown;
	try {
		data = JSON.parse(run.out);
	} catch {
		return { unavailable: 'output is not JSON' };
	}
	if (!Array.isArray(data)) return { unavailable: SHAPE };
	const found: ToolViolation<'hadolint'>[] = [];
	for (const item of data as unknown[]) {
		if (typeof item !== 'object' || item === null) return { unavailable: SHAPE };
		const { code, file, level, line, message } = item as Record<string, unknown>;
		if (
			typeof code !== 'string' ||
			typeof file !== 'string' ||
			typeof level !== 'string' ||
			typeof message !== 'string' ||
			typeof line !== 'number' ||
			!LEVELS.has(level)
		) {
			return { unavailable: SHAPE };
		}
		if (!FINDING_LEVELS.has(level)) continue;
		found.push({ tool: 'hadolint', rule: code, path: file, line, message });
	}
	return found;
}

export const hadolintTool = {
	name: 'hadolint',
	files: ({ files }) => dockerfiles(files),
	binary: {
		proto: 'hadolint',
		versionArgv: ['--version'],
		version: (out) =>
			/^Haskell Dockerfile Linter (\d+\.\d+\.\d+)$/.exec(out.split('\n')[0] ?? '')?.[1],
	},
	place: 'copy',
	emptyHome: true,
	environment: hadolintEnvironment,
	argv: ({ set }) => hadolintArgv(set),
	parse: parseHadolint,
} satisfies GuardrailToolModule<'hadolint'>;

import { yamlFiles } from './guardrails-files.ts';
import {
	failureReason,
	type GuardrailRun,
	type GuardrailToolModule,
	type ToolViolation,
	type Unavailable,
} from './guardrails-tool.ts';

// Environment of a yamllint run without YAMLLINT_CONFIG_FILE: the variable substitutes a foreign config, and the run
// would differ from the neighbour's. UV_* are not touched: uv's proxies, mirrors and cache are needed in CI. The input is
// not modified.
export function yamllintEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const out = { ...env };
	delete out.YAMLLINT_CONFIG_FILE;
	return out;
}

// The yamllint version: exact, like pins. Renovate's customManagers reads the line: do not move it or
// change its form without editing the Renovate rule.
export const YAMLLINT_VERSION = '1.38.0';

// yamllint's dependencies, pinned the same way: without them uv takes the newest at the moment of the run, and the
// tool's output depends on the day. Renovate's customManagers reads the lines, the same rule.
export const PYYAML_VERSION = '6.0.5';
export const PATHSPEC_VERSION = '1.1.1';

// Order of the config search among the tracked files.
export const YAMLLINT_CONFIG_FILES = ['.yamllint', '.yamllint.yaml', '.yamllint.yml'] as const;

// The first of YAMLLINT_CONFIG_FILES that is in files.
export function yamllintConfig(files: readonly string[]): string | undefined {
	return YAMLLINT_CONFIG_FILES.find((name) => files.includes(name));
}

// uv installs and runs yamllint of exactly YAMLLINT_VERSION, and its dependencies pyyaml and pathspec of exactly
// PYYAML_VERSION and PATHSPEC_VERSION (`==`: uv itself holds the exact version; a version outside yamllint's range or a
// nonexistent one is a uv failure, that is, unavailability). The Python interpreter is not pinned.
// The run is in the copy of the tracked files (cwd), `.` is the whole copy, the config's `yaml-files` narrows the set.
// `-c` is mandatory: without it yamllint looks for a config upward from cwd and in the home directory, and it could come
// across an untracked one. `-q` removes the `Installed N packages` line from stderr: a non-empty stderr
// means a failure (parseYamllint). `--strict` is not passed: its code 2 would coincide with the code of an unknown
// flag, and warnings are parsed as findings without it anyway.
export function yamllintArgv(config: string): string[] {
	return [
		'tool',
		'run',
		'-q',
		'--from',
		`yamllint==${YAMLLINT_VERSION}`,
		'--with',
		`pyyaml==${PYYAML_VERSION}`,
		'--with',
		`pathspec==${PATHSPEC_VERSION}`,
		'yamllint',
		'-f',
		'parsable',
		'-c',
		config,
		'.',
	];
}

const LINE = /^(.+):(\d+):(\d+): \[(error|warning)\] (.*) \(([^()]+)\)$/;

// The failure reason: a uv error (`error: …`), otherwise the last non-empty line of stderr (a Python traceback ends
// with the exception line), otherwise the exit code.
function reason(run: GuardrailRun): string {
	const lines = run.err
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l !== '');
	return lines.find((l) => l.startsWith('error: ')) ?? lines.at(-1) ?? failureReason(run);
}

// Parsing: code 0 or 1 and an empty stderr; otherwise unavailability. Every non-empty line of stdout is a finding
// (`[error]` and `[warning]`); code 1 happens if and only if there is an `[error]`.
export function parseYamllint(run: GuardrailRun): ToolViolation<'yamllint'>[] | Unavailable {
	if (run.err.trim() !== '' || (run.code !== 0 && run.code !== 1)) {
		return { unavailable: reason(run) };
	}
	const found: ToolViolation<'yamllint'>[] = [];
	let errors = 0;
	for (const text of run.out.split('\n')) {
		if (text.trim() === '') continue;
		const m = LINE.exec(text);
		if (m === null) return { unavailable: 'output has an unexpected shape: lines' };
		const [, path = '', line = '', , level, message = '', rule = ''] = m;
		if (level === 'error') errors += 1;
		found.push({
			tool: 'yamllint',
			rule,
			path: path.startsWith('./') ? path.slice(2) : path,
			line: Number(line),
			message,
		});
	}
	if (run.code === 1 && errors === 0) return { unavailable: 'exited with 1 and reported no error' };
	if (run.code === 0 && errors > 0) return { unavailable: 'exited with 0 and reported an error' };
	return found;
}

// Run through uv from the pin: the binary is uv, the version in the note is the constant YAMLLINT_VERSION.
export const yamllintTool = {
	name: 'yamllint',
	files: ({ files }) => yamlFiles(files),
	binary: {
		proto: 'uv',
		versionArgv: ['--version'],
		version: (out) => /^uv (\d+\.\d+\.\d+)\b/.exec(out.split('\n')[0] ?? '')?.[1],
		reportedVersion: YAMLLINT_VERSION,
	},
	// The set of YAML is non-empty and there is no config among the tracked files: already reported as unavailability.
	precondition: (files) =>
		yamllintConfig(files) === undefined
			? { unavailable: `no yamllint config among tracked files (${YAMLLINT_CONFIG_FILES[0]})` }
			: undefined,
	place: 'copy',
	environment: yamllintEnvironment,
	argv: ({ files }) => {
		const config = yamllintConfig(files);
		if (config === undefined)
			throw new Error('yamllint config is missing: check precondition first');
		return yamllintArgv(config);
	},
	parse: parseYamllint,
} satisfies GuardrailToolModule<'yamllint'>;

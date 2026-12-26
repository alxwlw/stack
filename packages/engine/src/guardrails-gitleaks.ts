import {
	bareVersion,
	failureReason,
	type GuardrailRun,
	type GuardrailToolModule,
	type ToolViolation,
	type Unavailable,
} from './guardrails-tool.ts';

// Exit code for "found a secret". In gitleaks `--exit-code N` changes only this one: a clean scan gives 0, and a
// fatal error (broken config, no target) gives 1 with any N. Code 3 separates a finding from a failure.
export const GITLEAKS_LEAKS_EXIT = 3;

// The seeded settings file in the repository root: gitleaks finds it itself, and `git` gets it through `--config`.
export const GITLEAKS_CONFIG_FILE = '.gitleaks.toml';

// Common flags. `--report-path -` — the JSON report goes to stdout, the banner and the log stay in stderr, parsing
// does not depend on a file on disk. `--redact` — the secret value gets neither into the report nor into the log.
// Log level `info` and NEVER `trace`: at `trace`, even with `--redact`, stderr prints the secrets of
// suppressed findings (`gitleaks:allow`, stopwords).
const COMMON = [
	'--redact',
	'--no-banner',
	'--no-color',
	'--log-level',
	'info',
	'--exit-code',
	String(GITLEAKS_LEAKS_EXIT),
	'--report-format',
	'json',
	'--report-path',
	'-',
];

// Environment of a gitleaks run: without GITLEAKS_CONFIG and GITLEAKS_CONFIG_TOML (they replace the config as a whole,
// bypassing the repository's seeded config and its `[extend]`) and with neutral git keys.
// The output of `git log` inside `gitleaks git` depends on the git config of the user or the repository, and
// gitleaks parses it as is. With color.ui or color.diff = always escape codes are printed: gitleaks does not parse the
// diff, exits with 0 and `[]` without an ERR line, and a secret in a PR commit is missed.
// With format.pretty = oneline, raw or format:… and log.date = relative a finding arrives with an empty
// Commit, with log.abbrevCommit = true with a shortened one: the message `(commit )` and the fingerprint for the
// ignore line differ from CI. The git config is not switched off entirely (in CI it holds safe.directory),
// so the keys are set neutrally as GIT_CONFIG_* pairs appended to those already set.
// The other keys were checked on gitleaks 8.30.1 and do not change the findings: diff.noprefix,
// diff.mnemonicPrefix, log.showSignature. The input is not modified.
export function gitleaksEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const out = { ...env };
	delete out.GITLEAKS_CONFIG;
	delete out.GITLEAKS_CONFIG_TOML;
	const count = Number.parseInt(out.GIT_CONFIG_COUNT ?? '', 10);
	const n = Number.isInteger(count) && count >= 0 ? count : 0;
	const neutral: [string, string][] = [
		['color.ui', 'never'],
		['color.diff', 'never'],
		['format.pretty', 'medium'],
		['log.date', 'default'],
		['log.abbrevCommit', 'false'],
	];
	out.GIT_CONFIG_COUNT = String(n + neutral.length);
	neutral.forEach(([key, value], i) => {
		out[`GIT_CONFIG_KEY_${n + i}`] = key;
		out[`GIT_CONFIG_VALUE_${n + i}`] = value;
	});
	return out;
}

// Scan of the files of the current directory (cwd is a copy of the tracked files, see copyTracked).
export function gitleaksDirArgv(): string[] {
	return ['dir', ...COMMON, '.'];
}

// Scan of the commits of a range: `--log-opts` replaces the default git log arguments. cwd is the copy of the
// files, `root` is the repository; the config is passed explicitly so that from cwd its `[extend]` resolves
// the same way as for `dir`.
export function gitleaksGitArgv(root: string, range: string, withConfig: boolean): string[] {
	return [
		'git',
		...COMMON,
		`--log-opts=${range}`,
		...(withConfig ? ['--config', GITLEAKS_CONFIG_FILE] : []),
		root,
	];
}

export interface GitleaksLeak {
	rule: string;
	path: string;
	line: number;
	commit: string;
	description: string;
}

// oxlint-disable-next-line no-control-regex -- ESC in ANSI color codes: FTL lines are colored despite `--no-color`
const ANSI = /\x1b\[[0-9;]*m/g;
const LOG_LINE = /^\d{1,2}:\d{2}(?:AM|PM) (ERR|FTL) (.*)$/;
const SHAPE = 'output has an unexpected shape: findings';

// Parsing the report. Only RuleID, File, StartLine, Description and Commit are read: Secret, Match and
// Message — the secret value — are copied nowhere. stdout does not get into the unavailability reason.
export function parseGitleaks(run: GuardrailRun): GitleaksLeak[] | Unavailable {
	const err = run.err.replace(ANSI, '');
	for (const line of err.split('\n')) {
		const m = LOG_LINE.exec(line.trimEnd());
		// A git failure inside `gitleaks git` is code 0 and `[]`: the only sign is an ERR line in stderr.
		if (m) return { unavailable: `${m[1]} ${m[2]}` };
	}
	if (run.code !== 0 && run.code !== GITLEAKS_LEAKS_EXIT) {
		const panic = err.split('\n').find((l) => l.startsWith('panic: '));
		return { unavailable: panic?.trimEnd() ?? failureReason({ ...run, err }) };
	}
	let data: unknown;
	try {
		data = JSON.parse(run.out.trim());
	} catch {
		return { unavailable: 'output is not JSON' };
	}
	if (!Array.isArray(data)) return { unavailable: SHAPE };
	const leaks: GitleaksLeak[] = [];
	for (const item of data as unknown[]) {
		if (typeof item !== 'object' || item === null) return { unavailable: SHAPE };
		const f = item as Record<string, unknown>;
		if (
			typeof f.RuleID !== 'string' ||
			typeof f.File !== 'string' ||
			typeof f.Description !== 'string' ||
			typeof f.Commit !== 'string' ||
			typeof f.StartLine !== 'number'
		) {
			return { unavailable: SHAPE };
		}
		leaks.push({
			rule: f.RuleID,
			path: f.File,
			line: f.StartLine,
			commit: f.Commit,
			description: f.Description,
		});
	}
	if (run.code === 0 && leaks.length > 0) {
		return { unavailable: 'exited with 0 and reported findings' };
	}
	if (run.code === GITLEAKS_LEAKS_EXIT && leaks.length === 0) {
		return { unavailable: `exited with ${GITLEAKS_LEAKS_EXIT} and reported nothing` };
	}
	return leaks;
}

export function mergeBaseArgv(base: string): string[] {
	return ['merge-base', base, 'HEAD'];
}

const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

export function mergeBase(run: GuardrailRun, base: string): string | Unavailable {
	if (run.code !== 0) return { unavailable: `git merge-base ${base} HEAD: ${failureReason(run)}` };
	const sha = run.out.trim();
	if (!COMMIT.test(sha)) return { unavailable: `git merge-base ${base} HEAD printed no commit` };
	return sha;
}

export function leakViolation(leak: GitleaksLeak, suffix = ''): ToolViolation<'gitleaks'> {
	return {
		tool: 'gitleaks',
		rule: leak.rule,
		path: leak.path,
		line: leak.line,
		message: `${leak.description || 'secret detected'}${suffix}`,
	};
}

export const gitleaksTool = {
	name: 'gitleaks',
	files: ({ files }) => [...files],
	// The probe is `version`: the output of `--version` differs (`gitleaks version 8.x`), and the probe does not accept
	// it.
	binary: { proto: 'gitleaks', versionArgv: ['version'], version: bareVersion },
	place: 'copy',
	environment: gitleaksEnvironment,
	argv: () => gitleaksDirArgv(),
	parse: (run) => {
		const parsed = parseGitleaks(run);
		return Array.isArray(parsed) ? parsed.map((leak) => leakViolation(leak)) : parsed;
	},
	// PR commits: the range from the merge base of the PR base to HEAD; scanned in the copy, merge-base in the root.
	follow: {
		label: 'gitleaks commits',
		run: ({ root, files, prBase, bin, launch, launchAtRoot }) => {
			if (!('base' in prBase)) return prBase;
			const mb = mergeBase(launchAtRoot('git', mergeBaseArgv(prBase.base)), prBase.base);
			if (typeof mb !== 'string') return mb;
			const parsed = parseGitleaks(
				launch(bin, gitleaksGitArgv(root, `${mb}..HEAD`, files.includes(GITLEAKS_CONFIG_FILE))),
			);
			if (!Array.isArray(parsed)) return parsed;
			return {
				heading: `${mb.slice(0, 12)}..HEAD`,
				violations: parsed.map((leak) =>
					leakViolation(leak, ` (commit ${leak.commit.slice(0, 12)})`),
				),
			};
		},
	},
} satisfies GuardrailToolModule<'gitleaks'>;

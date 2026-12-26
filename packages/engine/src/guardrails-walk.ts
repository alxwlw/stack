// The common walk of the guardrails group: one pass over the list entries instead of a branch per tool.
// The entries (`GuardrailToolModule`) say what to look for and how to read it; the walk — how to search, when to copy
// and in what order to run. There are no tool names here. Everything external goes through the port.

import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { locateTool, repoPins } from './guardrails-bin.ts';
import { regularFiles, TRACKED_FILES_ARGV, trackedFiles } from './guardrails-files.ts';
import type { GuardrailLaunch, GuardrailsPort } from './guardrails-port.ts';
import { tmpRoot } from './guardrails-tmp.ts';
import type {
	FollowPart,
	GuardrailRun,
	GuardrailToolModule,
	ToolViolation,
	Unavailable,
} from './guardrails-tool.ts';
import type { PrBase } from './pr-base.ts';

export type ToolPart<N extends string> =
	| { skipped: 'no files' }
	| Unavailable
	| { version: string; files: number; violations: ToolViolation<N>[] };

export type GuardrailsOutcome<N extends string> =
	| Unavailable
	| {
			tools: { name: N; part: ToolPart<N> }[];
			steps: { label: string; part: FollowPart<N> }[];
	  };

export interface GuardrailsInput {
	repoRoot: string;
	prototools: string | undefined;
	port: GuardrailsPort;
	prBase: PrBase;
}

// The environment of the group's launches: the run environment with the corrections of the list entries in list order.
// The input is not modified.
export function launchEnvironment(
	tools: readonly GuardrailToolModule[],
	env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
	return tools.reduce((acc, tool) => tool.environment?.(acc) ?? acc, env);
}

// A copy of the files into a new directory at the same relative paths: a tool that needs one directory as input gets it
// whole, and cwd decides where it looks for its settings files. On failure the directory is removed and `unavailable` is returned;
// the caller removes the directory. Paths are joined to the copy directory without a check that they stay inside
// it: the input is only the output of regularFiles.
export function copyTracked(
	root: string,
	files: readonly string[],
	env: NodeJS.ProcessEnv,
): { dir: string } | Unavailable {
	let dir: string;
	try {
		dir = mkdtempSync(join(tmpRoot(env), 'stack-gitleaks-'));
	} catch (e) {
		// There is no directory, nothing to remove: TMPDIR is missing or inaccessible — unavailability, not an exception.
		return { unavailable: `copy: ${e instanceof Error ? e.message : String(e)}` };
	}
	for (const path of files) {
		try {
			const dst = join(dir, path);
			mkdirSync(dirname(dst), { recursive: true });
			copyFileSync(join(root, path), dst);
		} catch (e) {
			rmSync(dir, { recursive: true, force: true });
			return { unavailable: `copy ${path}: ${e instanceof Error ? e.message : String(e)}` };
		}
	}
	return { dir };
}

// The unavailability note about the copy names repository paths: `<copy>/` and `<realpath(copy)>/` are removed, a
// remaining directory name is `.`. The long form first: on macOS the copy `/tmp/X` is part of the path
// `/private/tmp/X`, and the short one first would distort the long one.
export function inRepoTerms(reason: string, copy: string): string {
	let real = copy;
	try {
		real = realpathSync(copy);
	} catch {
		// the directory is gone — the form `dir` remains
	}
	const forms = [...new Set([real, copy])].sort((a, b) => b.length - a.length);
	let out = reason;
	for (const f of forms) out = out.split(`${f}/`).join('');
	for (const f of forms) out = out.split(f).join('.');
	return out;
}

function isUnavailable(v: object): v is Unavailable {
	return 'unavailable' in v;
}

// The entry's binary as found; a runner's version comes only from parsing.
interface Found {
	bin: string;
	version: string | undefined;
}

export function walkGuardrails<N extends string>(
	tools: readonly GuardrailToolModule<N>[],
	input: GuardrailsInput,
): GuardrailsOutcome<N> {
	const names = new Set<string>(tools.map((t) => t.name));
	for (const tool of tools) {
		if (tool.companion !== undefined && !names.has(tool.companion)) {
			throw new Error(
				`guardrails tool ${tool.name}: companion ${tool.companion} is not in the list`,
			);
		}
	}

	// The commit scan runs with cwd = the copy and calls `git -C <root>`: a relative root cannot be found from there.
	const root = resolve(input.repoRoot);
	const env = launchEnvironment(tools, input.port.env);
	const launch: GuardrailLaunch = (cmd, argv, cwd, extra) =>
		input.port.run(cmd, argv, cwd, extra === undefined ? env : { ...env, ...extra });

	const tracked = trackedFiles(launch('git', [...TRACKED_FILES_ARGV]));
	if (isUnavailable(tracked)) return tracked;
	const files = regularFiles(root, tracked);

	const noFiles = { skipped: 'no files' } as const;
	if (files.length === 0) {
		return {
			tools: tools.map((t) => ({ name: t.name, part: noFiles })),
			steps: tools.flatMap((t) =>
				t.follow === undefined ? [] : [{ label: t.follow.label, part: noFiles }],
			),
		};
	}

	const sets = tools.map((t) => t.files({ root, files }));
	// An entry is needed if its set is non-empty or the set of an entry that named it as companion is.
	const needed = tools.map(
		(t, i) =>
			(sets[i]?.length ?? 0) > 0 ||
			tools.some((o, j) => o.companion === t.name && (sets[j]?.length ?? 0) > 0),
	);

	const pins = repoPins(input.prototools);
	const located = new Map<string, Found | Unavailable>();
	tools.forEach((t, i) => {
		if (!needed[i]) return;
		const precondition = t.precondition?.(files);
		if (precondition !== undefined) {
			located.set(t.name, precondition);
			return;
		}
		if ('command' in t.binary) {
			located.set(t.name, { bin: t.binary.command(), version: undefined });
			return;
		}
		located.set(t.name, locateTool(t.binary, pins, input.port.env, launch));
	});

	const isReady = (t: GuardrailToolModule<N>, i: number): boolean => {
		const found = located.get(t.name);
		return (sets[i]?.length ?? 0) > 0 && found !== undefined && !isUnavailable(found);
	};

	// One copy per run, and only when a ready entry with place copy needs it.
	const copy = tools.some((t, i) => t.place === 'copy' && isReady(t, i))
		? copyTracked(root, files, input.port.env)
		: undefined;
	const copyDir = copy !== undefined && !isUnavailable(copy) ? copy.dir : undefined;
	try {
		// Unavailability of parts and steps on the copy names repository paths, not those of the copy (it is removed).
		const inRepoPaths = <T extends object>(t: GuardrailToolModule<N>, part: T): T | Unavailable =>
			copyDir !== undefined && t.place === 'copy' && isUnavailable(part)
				? { unavailable: inRepoTerms(part.unavailable, copyDir) }
				: part;

		const runTool = (t: GuardrailToolModule<N>, i: number, found: Found): ToolPart<N> => {
			const set = sets[i] ?? [];
			let home: string | undefined;
			if (t.emptyHome === true) {
				// The tool looks for a config in cwd, then in XDG_CONFIG_HOME and HOME: both point to a new empty
				// directory. As in copyTracked: TMPDIR missing or inaccessible — unavailability, not an exception.
				try {
					home = mkdtempSync(join(tmpRoot(input.port.env), 'stack-home-'));
				} catch (e) {
					return { unavailable: `home: ${e instanceof Error ? e.message : String(e)}` };
				}
			}
			try {
				const companionFound = t.companion === undefined ? undefined : located.get(t.companion);
				const companion =
					companionFound === undefined || isUnavailable(companionFound)
						? undefined
						: companionFound.bin;
				const run: GuardrailRun = launch(
					found.bin,
					t.argv({ set, files, companion }),
					t.place === 'copy' ? copyDir : undefined,
					home === undefined ? undefined : { HOME: home, XDG_CONFIG_HOME: home },
				);
				const parsed = t.parse(run);
				if (Array.isArray(parsed)) {
					const version =
						'proto' in t.binary ? (t.binary.reportedVersion ?? found.version) : undefined;
					if (version === undefined) {
						throw new Error(`guardrails tool ${t.name}: parse reported no version`);
					}
					return { version, files: set.length, violations: parsed };
				}
				if (isUnavailable(parsed)) return parsed;
				return { version: parsed.version, files: set.length, violations: parsed.violations };
			} finally {
				if (home !== undefined) rmSync(home, { recursive: true, force: true });
			}
		};

		const parts = tools.map((t, i): ToolPart<N> => {
			const found = located.get(t.name);
			if (found === undefined) return noFiles;
			if (isUnavailable(found)) return inRepoPaths(t, found);
			if ((sets[i]?.length ?? 0) === 0) return noFiles;
			if (t.place === 'copy' && copy !== undefined && isUnavailable(copy)) return { ...copy };
			return inRepoPaths(t, runTool(t, i, found));
		});

		const steps = tools.flatMap((t, i) => {
			if (t.follow === undefined) return [];
			const part = parts[i] ?? noFiles;
			const found = located.get(t.name);
			let result: FollowPart<N>;
			if ('version' in part && found !== undefined && !isUnavailable(found)) {
				const cwd = t.place === 'copy' ? copyDir : undefined;
				result = inRepoPaths(
					t,
					t.follow.run({
						root,
						files,
						prBase: input.prBase,
						bin: found.bin,
						launch: (cmd, argv) => launch(cmd, argv, cwd),
						launchAtRoot: (cmd, argv) => launch(cmd, argv, root),
					}),
				);
			} else if ((sets[i]?.length ?? 0) === 0) {
				result = noFiles;
			} else {
				result = { skipped: `${t.name} unavailable` };
			}
			return [{ label: t.follow.label, part: result }];
		});

		return { tools: tools.map((t, i) => ({ name: t.name, part: parts[i] ?? noFiles })), steps };
	} finally {
		if (copyDir !== undefined) rmSync(copyDir, { recursive: true, force: true });
	}
}

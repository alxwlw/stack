import type { PrBase } from './pr-base.ts';

// An entry of a tool of the guardrails group: everything that distinguishes one tool from another, in one
// object; the walk (verified in one place) reads the entries of the list and knows no tool names.
// All tool modules load this file: it imports no group module as a value —
// `guardrails-port.ts` imports the list as a value, and the reverse import gives a cycle.

export interface GuardrailRun {
	code: number;
	out: string;
	err: string;
}

export interface Unavailable {
	unavailable: string;
}

// The first non-empty line of stderr (trimmed), otherwise `exited with <code>`.
export function failureReason(run: GuardrailRun): string {
	const first = run.err
		.split('\n')
		.map((l) => l.trim())
		.find((l) => l !== '');
	return first ?? `exited with ${run.code}`;
}

export interface ToolViolation<N extends string> {
	tool: N;
	rule: string;
	path: string;
	line: number;
	message: string;
}

// The first output line is exactly `x.y.z`: the version probe of the tools that print a bare version.
export function bareVersion(out: string): string | undefined {
	const first = out.split('\n')[0]?.trim() ?? '';
	return /^\d+\.\d+\.\d+$/.test(first) ? first : undefined;
}

export interface ProtoBinary {
	proto: string; // the pin name in .prototools and <NAME>_BIN
	versionArgv: readonly string[];
	version(out: string): string | undefined;
	reportedVersion?: string; // the version in the note, if not the binary's version
}

// The runner's binary: no lookup and no probe.
export interface RunnerBinary {
	command(): string;
}

export type FollowLaunch = (cmd: string, argv: string[]) => GuardrailRun;

export type FollowPart<N extends string> =
	| { skipped: string }
	| Unavailable
	| { heading: string; violations: ToolViolation<N>[] };

export interface FollowStep<N extends string> {
	label: string; // target of the unavailability finding and the start of the note line
	run(input: {
		root: string;
		files: readonly string[];
		prBase: PrBase;
		bin: string;
		launch: FollowLaunch; // the tool's cwd (the copy), the group's environment
		launchAtRoot: FollowLaunch; // cwd is the root as a string
	}): FollowPart<N>;
}

export interface GuardrailToolModule<N extends string = string> {
	name: N;
	files(input: { root: string; files: readonly string[] }): string[];
	binary: ProtoBinary | RunnerBinary;
	precondition?(files: readonly string[]): Unavailable | undefined;
	place: 'root' | 'copy';
	emptyHome?: true;
	environment?(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
	companion?: string;
	argv(input: {
		set: readonly string[];
		files: readonly string[];
		companion: string | undefined;
	}): string[];
	parse(
		run: GuardrailRun,
	): ToolViolation<N>[] | { version: string; violations: ToolViolation<N>[] } | Unavailable;
	follow?: FollowStep<N>;
}

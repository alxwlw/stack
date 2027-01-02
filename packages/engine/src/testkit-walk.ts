import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { parsePins } from './canon.ts';
import { binVar } from './guardrails-bin.ts';
import { type GuardrailRunner, spawnRunner } from './guardrails-port.ts';
import {
	bareVersion,
	type GuardrailRun,
	type GuardrailToolModule,
	type ProtoBinary,
	type ToolViolation,
} from './guardrails-tool.ts';
import { type GuardrailsOutcome, walkGuardrails } from './guardrails-walk.ts';
import { type PrBase, prBase } from './pr-base.ts';
import {
	fakeGuardrailRunner,
	type GuardrailCall,
	type GuardrailRow,
	protoBin,
	repoDir,
	ROOT,
	testEnv,
	withTmpRoot,
} from './testkit.ts';

// Shared by the tests of the guardrails walk: fake entries and a table port (`walk`), the real binaries of the pins of
// the root (`walkReal`).

export const made: string[] = [];
export function cleanMade(): void {
	for (const d of made) rmSync(d, { recursive: true, force: true });
}

export const OK = (out = '[]'): GuardrailRun => ({ code: 0, out, err: '' });

interface Finding {
	rule: string;
	path: string;
	line: number;
	message: string;
}

// A fake entry: the binary is the proto pin under its own name, the files are picked by the extension `.<name>`,
// argv is the set as it is, parsing reads a JSON array of findings.
export function fakeTool(
	name: string,
	over: Partial<GuardrailToolModule<string>> = {},
): GuardrailToolModule<string> {
	return {
		name,
		files: ({ files }) => files.filter((f) => f.endsWith(`.${name}`)),
		binary: { proto: name, versionArgv: ['--version'], version: bareVersion },
		place: 'root',
		argv: ({ set }) => [...set],
		parse: (run) =>
			(JSON.parse(run.out) as Finding[]).map((f): ToolViolation<string> => ({ tool: name, ...f })),
		...over,
	};
}

// The output of `shellcheck -f json1`: one SC2086 warning in the script `a` (.sh) for each line number given, code 1 when there are findings.
export const shellcheckJson = (...lines: number[]): GuardrailRun => ({
	code: lines.length > 0 ? 1 : 0,
	err: '',
	out: JSON.stringify({
		comments: lines.map((line) => ({
			file: 'a.sh',
			line,
			endLine: line,
			column: 1,
			endColumn: 2,
			level: 'warning',
			code: 2086,
			message: `quote at ${line}`,
			fix: null,
		})),
	}),
});

export const ok = (name: string, files: number) => ({
	name,
	part: { version: '1.2.3', files, violations: [] },
});

export const names = (...tools: string[]): string => tools.map((t) => `${t} = "1.2.3"`).join('\n');

export interface Setup {
	files: Record<string, string>;
	tools: GuardrailToolModule<string>[];
	pins?: string[]; // pin names; by default the pins of all proto entries
	prototools?: string; // the whole .prototools; by default — the pins of `pins` at version 1.2.3
	// Table rows; the function gets the repository directory that `walk` creates itself (the argv of `gitleaks git` holds the root).
	rows?: Record<string, GuardrailRow> | ((dir: string) => Record<string, GuardrailRow>);
	env?: NodeJS.ProcessEnv;
	prBase?: PrBase;
	// The output of the version probe by pin name; '1.2.3\n' by default.
	probes?: Record<string, string>;
}

// The row key of the fake port table: the command and argv joined by spaces. Tests build keys with it only.
export const rowKey = (cmd: string, argv: readonly string[]): string => [cmd, ...argv].join(' ');

function protoOf(tool: GuardrailToolModule<string>): ProtoBinary | undefined {
	return 'proto' in tool.binary ? tool.binary : undefined;
}

// A run of the walk in a private temporary root: TMPDIR is the root, the rest of the environment is up to the test.
// The version probe of a pin uses the versionArgv of the entry whose binary this pin is (no entry — `--version`).
export function walk(
	o: Setup,
	check: (r: {
		out: ReturnType<typeof walkGuardrails<string>>;
		calls: GuardrailCall[];
		tmp: string;
		dir: string;
		env: NodeJS.ProcessEnv;
	}) => void,
): void {
	const dir = repoDir(o.files);
	made.push(dir);
	withTmpRoot((tmp) => {
		const env: NodeJS.ProcessEnv = { TMPDIR: tmp, ...o.env };
		const probes: Record<string, GuardrailRow> = {};
		const pins = o.pins ?? o.tools.flatMap((t) => protoOf(t)?.proto ?? []);
		for (const p of pins) {
			const versionArgv = o.tools.map(protoOf).find((b) => b?.proto === p)?.versionArgv;
			probes[rowKey('proto', ['bin', p])] = OK(`/bin/${p}\n`);
			probes[rowKey(`/bin/${p}`, versionArgv ?? ['--version'])] = OK(o.probes?.[p] ?? '1.2.3\n');
		}
		const table = {
			'git ls-files -z': OK(`${Object.keys(o.files).join('\0')}\0`),
			...probes,
			...(typeof o.rows === 'function' ? o.rows(dir) : o.rows),
		};
		const fake = fakeGuardrailRunner(table);
		const out = walkGuardrails(o.tools, {
			repoRoot: dir,
			prototools: o.prototools ?? names(...pins),
			port: { run: fake.run, env },
			prBase: o.prBase ?? { base: 'origin/main' },
		});
		check({ out, calls: fake.calls, tmp, dir, env });
	});
}

export const keyOf = (c: GuardrailCall): string => rowKey(c.cmd, c.argv);

const ROOT_PROTOTOOLS = readFileSync(join(ROOT, '.prototools'), 'utf8');

// The pins of the root of this repository: protoBin finds the binaries by them, and the walk on them expects them.
export const ROOT_PINS: Record<string, string> = parsePins(ROOT_PROTOTOOLS);

// protoBin is a proto process per call: the path of a pin is read once per test process.
const bins = new Map<string, string>();
function rootBin(proto: string): string {
	let bin = bins.get(proto);
	if (bin === undefined) {
		bin = protoBin(proto);
		bins.set(proto, bin);
	}
	return bin;
}

// A run of the port as the process saw it: code, stdout and stderr, which the outcome of the walk does not show.
export interface RealRun {
	cmd: string;
	argv: string[];
	code: number;
	out: string;
	err: string;
}

// A walk on the real binaries in the repository dir (git, the files are committed): the port is spawnRunner(dir), the
// pins are the .prototools of the root of this repository (or o.prototools), the environment is testEnv() + the TMPDIR of a private
// root + <NAME>_BIN = protoBin(proto) of every proto entry of the list + o.env on top. A temporary repository does not
// find the root pins through proto bin (without .prototools proto has no vendored plugins, with a copy of it the
// plugins are untrusted), so the path comes from a variable, and the version probe is the walk's.
// leftovers — the content of the private root after the walk (expected []); runs — the runs of the port in order.
export function walkReal<N extends string>(
	tools: readonly GuardrailToolModule<N>[],
	dir: string,
	o: { env?: Record<string, string>; prBase?: PrBase; prototools?: string } = {},
): { out: GuardrailsOutcome<N>; leftovers: string[]; runs: RealRun[] } {
	const vars: Record<string, string> = {};
	for (const t of tools) {
		const proto = protoOf(t)?.proto;
		if (proto !== undefined) vars[binVar(proto)] = rootBin(proto);
	}
	const spawn = spawnRunner(dir);
	const runs: RealRun[] = [];
	const run: GuardrailRunner = (cmd, argv, cwd, env) => {
		const r = spawn(cmd, argv, cwd, env);
		runs.push({ cmd, argv, code: r.code, out: r.out, err: r.err });
		return r;
	};
	return withTmpRoot((tmp) => {
		const out = walkGuardrails(tools, {
			repoRoot: dir,
			prototools: o.prototools ?? ROOT_PROTOTOOLS,
			port: { run, env: { ...testEnv(), TMPDIR: tmp, ...vars, ...o.env } },
			prBase: o.prBase ?? prBase(undefined, {}),
		});
		return { out, leftovers: readdirSync(tmp), runs };
	});
}

export function parts(out: ReturnType<typeof walkGuardrails<string>>) {
	if ('unavailable' in out) throw new Error(out.unavailable);
	return out;
}

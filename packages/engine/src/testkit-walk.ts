import { rmSync } from 'node:fs';

import {
	bareVersion,
	type GuardrailRun,
	type GuardrailToolModule,
	type ToolViolation,
} from './guardrails-tool.ts';
import { walkGuardrails } from './guardrails-walk.ts';
import {
	fakeGuardrailRunner,
	type GuardrailCall,
	type GuardrailRow,
	repoDir,
	withTmpRoot,
} from './testkit.ts';

// Общее для тестов обхода guardrails на подставных записях.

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

// Подставная запись: бинарник — пин proto под своим именем, файлы — по расширению `.<name>`,
// argv — набор как есть, разбор — JSON-массив находок.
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

export const ok = (name: string, files: number) => ({
	name,
	part: { version: '1.2.3', files, violations: [] },
});

export const names = (...tools: string[]): string => tools.map((t) => `${t} = "1.2.3"`).join('\n');

export interface Setup {
	files: Record<string, string>;
	tools: GuardrailToolModule<string>[];
	pins?: string[]; // имена пинов; по умолчанию пины всех proto-записей
	prototools?: string; // .prototools целиком; по умолчанию — пины pins версии 1.2.3
	rows?: Record<string, GuardrailRow>;
	env?: NodeJS.ProcessEnv;
	prBase?: { base: string };
}

// Прогон обхода в приватном временном корне: TMPDIR — корень, остальное окружение — по желанию теста.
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
		const pins = o.pins ?? o.tools.flatMap((t) => ('proto' in t.binary ? [t.binary.proto] : []));
		for (const p of pins) {
			probes[`proto bin ${p}`] = OK(`/bin/${p}\n`);
			probes[`/bin/${p} --version`] = OK('1.2.3\n');
		}
		const table = {
			'git ls-files -z': OK(`${Object.keys(o.files).join('\0')}\0`),
			...probes,
			...o.rows,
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

export const keyOf = (c: GuardrailCall): string => [c.cmd, ...c.argv].join(' ');

export function parts(out: ReturnType<typeof walkGuardrails<string>>) {
	if ('unavailable' in out) throw new Error(out.unavailable);
	return out;
}

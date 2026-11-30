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

// Общее для тестов обхода guardrails: подставные записи и порт-таблица (`walk`), настоящие бинарники
// пинов корня (`walkReal`).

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

// Вывод `shellcheck -f json1`: по одному warning SC2086 в a.sh на каждую строку, код 1 при находках.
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
	pins?: string[]; // имена пинов; по умолчанию пины всех proto-записей
	prototools?: string; // .prototools целиком; по умолчанию — пины pins версии 1.2.3
	// Строки таблицы; функция получает каталог репозитория, который `walk` создаёт сам (argv `gitleaks git` держит корень).
	rows?: Record<string, GuardrailRow> | ((dir: string) => Record<string, GuardrailRow>);
	env?: NodeJS.ProcessEnv;
	prBase?: PrBase;
	// Вывод пробы версии по имени пина; по умолчанию '1.2.3\n'.
	probes?: Record<string, string>;
}

// Ключ строки таблицы подставного порта: команда и argv через пробел. Тесты строят ключи только им.
export const rowKey = (cmd: string, argv: readonly string[]): string => [cmd, ...argv].join(' ');

function protoOf(tool: GuardrailToolModule<string>): ProtoBinary | undefined {
	return 'proto' in tool.binary ? tool.binary : undefined;
}

// Прогон обхода в приватном временном корне: TMPDIR — корень, остальное окружение — по желанию теста.
// Проба версии пина — с versionArgv записи, чей бинарник этот пин (записи нет — `--version`).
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

// Пины корня репозитория stack: по ним protoBin находит бинарники, их же ждёт обход на них.
export const ROOT_PINS: Record<string, string> = parsePins(ROOT_PROTOTOOLS);

// protoBin — процесс proto на каждый вызов: путь пина читается один раз за процесс тестов.
const bins = new Map<string, string>();
function rootBin(proto: string): string {
	let bin = bins.get(proto);
	if (bin === undefined) {
		bin = protoBin(proto);
		bins.set(proto, bin);
	}
	return bin;
}

// Запуск порта, как его увидел процесс: код, stdout и stderr, которых исход обхода не показывает.
export interface RealRun {
	cmd: string;
	argv: string[];
	code: number;
	out: string;
	err: string;
}

// Обход на настоящих бинарниках в репозитории dir (git, файлы закоммичены): порт — spawnRunner(dir),
// пины — .prototools корня stack (или o.prototools), окружение — testEnv() + TMPDIR приватного корня
// + <NAME>_BIN = protoBin(proto) каждой proto-записи списка + o.env поверх. Временный репозиторий
// пинов корня через proto bin не находит (без .prototools у proto нет вендорных плагинов, с его копией
// плагины недоверенные), поэтому путь — из переменной, а проба версии — обхода.
// leftovers — содержимое приватного корня после обхода (ожидается []); runs — запуски порта по порядку.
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

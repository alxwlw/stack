import type { PrBase } from './pr-base.ts';

// Запись инструмента группы guardrails: всё, что отличает один инструмент от другого, в одном
// объекте; обход (проверенный в одном месте) читает записи списка, имён инструментов не знает.
// Этот файл грузят все modules инструментов: значением он не импортирует ни одного module группы —
// `guardrails-port.ts` импортирует список значением, и обратный импорт даёт цикл.

export interface GuardrailRun {
	code: number;
	out: string;
	err: string;
}

export interface Unavailable {
	unavailable: string;
}

// Первая непустая строка stderr (обрезанная), иначе `exited with <code>`.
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

// Первая строка вывода — ровно `x.y.z`: проба версии у инструментов, что печатают голую версию.
export function bareVersion(out: string): string | undefined {
	const first = out.split('\n')[0]?.trim() ?? '';
	return /^\d+\.\d+\.\d+$/.test(first) ? first : undefined;
}

export interface ProtoBinary {
	proto: string; // имя пина в .prototools и <NAME>_BIN
	versionArgv: readonly string[];
	version(out: string): string | undefined;
	reportedVersion?: string; // версия в пометке, если не версия бинарника
}

// Бинарник раннера: без поиска и пробы.
export interface RunnerBinary {
	command(): string;
}

export type FollowLaunch = (cmd: string, argv: string[]) => GuardrailRun;

export type FollowPart<N extends string> =
	| { skipped: string }
	| Unavailable
	| { heading: string; violations: ToolViolation<N>[] };

export interface FollowStep<N extends string> {
	label: string; // цель находки недоступности и начало строки пометки
	run(input: {
		root: string;
		files: readonly string[];
		prBase: PrBase;
		bin: string;
		launch: FollowLaunch; // cwd инструмента (копия), окружение группы
		launchAtRoot: FollowLaunch; // cwd — корень строкой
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

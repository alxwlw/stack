import { yamlFiles } from './guardrails-files.ts';
import {
	failureReason,
	type GuardrailRun,
	type GuardrailToolModule,
	type ToolViolation,
	type Unavailable,
} from './guardrails-tool.ts';

// Окружение запуска yamllint без YAMLLINT_CONFIG_FILE: переменная подставляет чужой конфиг, и прогон
// стал бы другим, чем у соседа. UV_* не трогаются: прокси, зеркала и кэш uv нужны в CI. Вход не
// меняется.
export function yamllintEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const out = { ...env };
	delete out.YAMLLINT_CONFIG_FILE;
	return out;
}

// Версия yamllint: точная, как пины. Строку читает customManagers Renovate: не переносить и не
// менять её вид без правки правила Renovate.
export const YAMLLINT_VERSION = '1.38.0';

// Зависимости yamllint, закреплённые так же: без них uv берёт свежие в момент запуска, и вывод
// инструмента зависит от дня. Строки читает customManagers Renovate, правило то же.
export const PYYAML_VERSION = '6.0.4';
export const PATHSPEC_VERSION = '1.1.1';

// Порядок поиска конфига среди отслеживаемых файлов.
export const YAMLLINT_CONFIG_FILES = ['.yamllint', '.yamllint.yaml', '.yamllint.yml'] as const;

// Первый из YAMLLINT_CONFIG_FILES, что есть в files.
export function yamllintConfig(files: readonly string[]): string | undefined {
	return YAMLLINT_CONFIG_FILES.find((name) => files.includes(name));
}

// uv ставит и запускает yamllint ровно версии YAMLLINT_VERSION, а его зависимости pyyaml и pathspec —
// ровно PYYAML_VERSION и PATHSPEC_VERSION (`==`: точную версию держит сам uv; версия вне диапазона
// yamllint или несуществующая — сбой uv, то есть недоступность). Интерпретатор Python не закрепляется.
// Запуск идёт в копии отслеживаемых файлов (cwd), `.` — вся копия, набор сужает `yaml-files` конфига.
// `-c` обязателен: без него yamllint ищет конфиг вверх от cwd и в домашнем каталоге, и ему мог бы
// попасться неотслеживаемый. `-q` убирает из stderr строку `Installed N packages`: непустой stderr
// значит сбой (parseYamllint). `--strict` не передаётся: его код 2 совпал бы с кодом неизвестного
// флага, а предупреждения и без него разбираются как находки.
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

// Причина сбоя: ошибка uv (`error: …`), иначе последняя непустая строка stderr (traceback Python
// кончается строкой исключения), иначе код выхода.
function reason(run: GuardrailRun): string {
	const lines = run.err
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l !== '');
	return lines.find((l) => l.startsWith('error: ')) ?? lines.at(-1) ?? failureReason(run);
}

// Разбор: код 0 или 1 и пустой stderr; иначе недоступность. Каждая непустая строка stdout — находка
// (`[error]` и `[warning]`); код 1 есть тогда и только тогда, когда есть `[error]`.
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

// Запускается через uv из пина: бинарник — uv, версия в пометке — константа YAMLLINT_VERSION.
export const yamllintTool = {
	name: 'yamllint',
	files: ({ files }) => yamlFiles(files),
	binary: {
		proto: 'uv',
		versionArgv: ['--version'],
		version: (out) => /^uv (\d+\.\d+\.\d+)\b/.exec(out.split('\n')[0] ?? '')?.[1],
		reportedVersion: YAMLLINT_VERSION,
	},
	// Набор YAML непуст, а конфига среди отслеживаемых файлов нет: уже сказано как недоступность.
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

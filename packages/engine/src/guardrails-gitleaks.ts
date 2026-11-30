import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { tmpRoot } from './guardrails-tmp.ts';
import {
	bareVersion,
	failureReason,
	type GuardrailRun,
	type GuardrailToolModule,
	type ToolViolation,
	type Unavailable,
} from './guardrails-tool.ts';

// Код выхода «нашёл секрет». У gitleaks `--exit-code N` меняет только его: чистый скан даёт 0, а
// фатальная ошибка (битый конфиг, нет цели) — 1 при любом N. Код 3 отделяет находку от сбоя.
export const GITLEAKS_LEAKS_EXIT = 3;

// Файл настроек засева в корне репозитория: gitleaks ищет его сам, а для `git` его передаёт `--config`.
export const GITLEAKS_CONFIG_FILE = '.gitleaks.toml';

// Общие флаги. `--report-path -` — отчёт JSON на stdout, а баннер и лог остаются в stderr, разбор
// не зависит от файла на диске. `--redact` — значение секрета не попадает ни в отчёт, ни в лог.
// Уровень лога `info` и НИКОГДА `trace`: на `trace` даже с `--redact` stderr печатает секреты
// подавленных находок (`gitleaks:allow`, stopwords).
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

// Окружение запуска gitleaks: без GITLEAKS_CONFIG и GITLEAKS_CONFIG_TOML (они подменяют конфиг
// целиком, в обход конфига засева репозитория и его `[extend]`) и с нейтральными ключами git.
// Вывод `git log` внутри `gitleaks git` зависит от конфига git пользователя или репозитория, и
// gitleaks разбирает его как есть. При color.ui или color.diff = always печатаются escape-коды:
// gitleaks не разбирает дифф, выходит с 0 и `[]` без строки ERR, и секрет в коммите PR пропущен.
// При format.pretty = oneline, raw или format:… и log.date = relative находка приходит с пустым
// Commit, при log.abbrevCommit = true — с сокращённым: сообщение `(commit )` и отпечаток для
// ignore-строки расходятся с CI. Конфиг git не отключается целиком (в CI в нём safe.directory),
// поэтому ключи заданы нейтрально парами GIT_CONFIG_*, дописанными к уже заданным.
// Остальные ключи проверены на gitleaks 8.30.1 и находок не меняют: diff.noprefix,
// diff.mnemonicPrefix, log.showSignature. Вход не меняется.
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

// Скан файлов текущего каталога (cwd — копия отслеживаемых файлов, см. copyTracked).
export function gitleaksDirArgv(): string[] {
	return ['dir', ...COMMON, '.'];
}

// Скан коммитов диапазона: `--log-opts` заменяет аргументы git log по умолчанию. cwd — копия
// файлов, `root` — репозиторий; конфиг передаётся явно, потому что от cwd его `[extend]` разрешается
// так же, как у `dir`.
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

// oxlint-disable-next-line no-control-regex -- ESC в цветовых кодах ANSI: строки FTL окрашены вопреки `--no-color`
const ANSI = /\x1b\[[0-9;]*m/g;
const LOG_LINE = /^\d{1,2}:\d{2}(?:AM|PM) (ERR|FTL) (.*)$/;
const SHAPE = 'output has an unexpected shape: findings';

// Разбор отчёта. Читаются только RuleID, File, StartLine, Description и Commit: Secret, Match и
// Message — значение секрета — не копируются никуда. stdout в причину недоступности не попадает.
export function parseGitleaks(run: GuardrailRun): GitleaksLeak[] | Unavailable {
	const err = run.err.replace(ANSI, '');
	for (const line of err.split('\n')) {
		const m = LOG_LINE.exec(line.trimEnd());
		// Сбой git внутри `gitleaks git` — код 0 и `[]`: признак только строка ERR в stderr.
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

// Копия файлов в новый каталог по тем же относительным путям: gitleaks `dir` берёт один путь, а cwd
// решает, где искать конфиг засева, `[extend]` и файл игнора. Сбой — каталог удалён и `unavailable`;
// каталог удаляет вызывающий.
export function copyTracked(
	root: string,
	files: readonly string[],
	env: NodeJS.ProcessEnv,
): { dir: string } | Unavailable {
	let dir: string;
	try {
		dir = mkdtempSync(join(tmpRoot(env), 'stack-gitleaks-'));
	} catch (e) {
		// Каталога нет, удалять нечего: нет или недоступен TMPDIR — недоступность, а не исключение.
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
	// Проба — `version`: вывод `--version` другой (`gitleaks version 8.x`), и его проба не принимает.
	binary: { proto: 'gitleaks', versionArgv: ['version'], version: bareVersion },
	place: 'copy',
	environment: gitleaksEnvironment,
	argv: () => gitleaksDirArgv(),
	parse: (run) => {
		const parsed = parseGitleaks(run);
		return Array.isArray(parsed) ? parsed.map((leak) => leakViolation(leak)) : parsed;
	},
	// Коммиты PR: диапазон от merge-base базы PR до HEAD; сканируются в копии, merge-base — в корне.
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

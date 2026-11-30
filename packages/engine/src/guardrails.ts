// Читатель группы guardrails: отслеживаемые файлы, бинарники ровно версии пина, запуск actionlint,
// shellcheck, gitleaks, hadolint, markdownlint-cli2 и yamllint за прогон; gitleaks запускается дважды
// (файлы и коммиты PR), когда скан коммитов идёт. Всё внешнее идёт через порт; правило и пометки —
// guardrails-rule.ts.

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { actionlintArgv, parseActionlint } from './guardrails-actionlint.ts';
import { locateTool, repoPins } from './guardrails-bin.ts';
import { type CommitsPart, mergeBase, mergeBaseArgv } from './guardrails-commits.ts';
import {
	dockerfiles,
	markdownFiles,
	regularFiles,
	shellScripts,
	TRACKED_FILES_ARGV,
	trackedFiles,
	workflowFiles,
	yamlFiles,
} from './guardrails-files.ts';
import {
	copyTracked,
	GITLEAKS_CONFIG_FILE,
	gitleaksDirArgv,
	gitleaksEnvironment,
	gitleaksGitArgv,
	type GitleaksLeak,
	parseGitleaks,
} from './guardrails-gitleaks.ts';
import { hadolintArgv, hadolintEnvironment, parseHadolint } from './guardrails-hadolint.ts';
import { markdownlintCommand, parseMarkdownlint } from './guardrails-markdownlint.ts';
import {
	type GuardrailLaunch,
	type GuardrailsPort,
	type GuardrailTool,
	type GuardrailViolation,
	type Unavailable,
} from './guardrails-port.ts';
import { parseShellcheck, shellcheckArgv, shellcheckEnvironment } from './guardrails-shellcheck.ts';
import { tmpRoot } from './guardrails-tmp.ts';
import {
	parseYamllint,
	YAMLLINT_CONFIG_FILES,
	YAMLLINT_VERSION,
	yamllintArgv,
	yamllintConfig,
	yamllintEnvironment,
} from './guardrails-yamllint.ts';
import type { PrBase } from './pr-base.ts';

export type ToolPart =
	| { skipped: 'no files' }
	| Unavailable
	| { version: string; files: number; violations: GuardrailViolation[] };

export type GuardrailsOutcome =
	| Unavailable
	| { tools: Record<GuardrailTool, ToolPart>; commits: CommitsPart };

function isUnavailable(v: object): v is Unavailable {
	return 'unavailable' in v;
}

// Бинарник найден, файлы есть — инструмент запущен на них; разбор — parse. cwd и env — каталог и
// переопределения окружения процесса (launch: корень репозитория и окружение группы без них).
function runPart(
	located: { bin: string; version: string },
	argv: string[],
	files: number,
	launch: GuardrailLaunch,
	parse: (run: ReturnType<GuardrailLaunch>) => GuardrailViolation[] | Unavailable,
	cwd?: string,
	env?: Readonly<Record<string, string>>,
): ToolPart {
	const parsed = parse(launch(located.bin, argv, cwd, env));
	if (!Array.isArray(parsed)) return parsed;
	return { version: located.version, files, violations: parsed };
}

// Копия отслеживаемых обычных файлов на время fn; каталог удаляется при любом исходе. Вход — только
// вывод regularFiles: copyTracked не проверяет, что пути остаются внутри каталога. Единственное
// место копии и её уборки: за прогон одна копия, и в ней идут оба прогона gitleaks (файлы и коммиты
// PR), hadolint, markdownlint-cli2 и yamllint.
function withTrackedCopy<T>(
	root: string,
	files: readonly string[],
	env: NodeJS.ProcessEnv,
	fn: (dir: string) => T,
): T | Unavailable {
	const copy = copyTracked(root, files, env);
	if (isUnavailable(copy)) return copy;
	try {
		return fn(copy.dir);
	} finally {
		rmSync(copy.dir, { recursive: true, force: true });
	}
}

// Пометка недоступности по копии называет пути репозитория: `<copy>/` и `<realpath(copy)>/` убраны,
// оставшееся имя каталога — `.`. Длинная форма первой: на macOS копия `/tmp/X` — часть пути
// `/private/tmp/X`, и короткая первой исказила бы длинную.
export function inRepoTerms(reason: string, copy: string): string {
	let real = copy;
	try {
		real = realpathSync(copy);
	} catch {
		// каталога нет — остаётся форма `dir`
	}
	const forms = [...new Set([real, copy])].sort((a, b) => b.length - a.length);
	let out = reason;
	for (const f of forms) out = out.split(`${f}/`).join('');
	for (const f of forms) out = out.split(f).join('.');
	return out;
}

function inRepo<T extends object>(part: T, copy: string): T | Unavailable {
	return 'unavailable' in part && typeof part.unavailable === 'string'
		? { unavailable: inRepoTerms(part.unavailable, copy) }
		: part;
}

function toViolation(leak: GitleaksLeak, suffix = ''): GuardrailViolation {
	return {
		tool: 'gitleaks',
		rule: leak.rule,
		path: leak.path,
		line: leak.line,
		message: `${leak.description || 'secret detected'}${suffix}`,
	};
}

// Часть gitleaks и часть коммитов; обе идут в копии файлов dir (cwd обоих запусков).
function readGitleaks(
	root: string,
	files: readonly string[],
	gitleaks: { bin: string; version: string },
	dir: string,
	launch: GuardrailLaunch,
	pr: PrBase,
): { part: ToolPart; commits: CommitsPart } {
	const parsed = parseGitleaks(launch(gitleaks.bin, gitleaksDirArgv(), dir));
	if (!Array.isArray(parsed)) return { part: parsed, commits: { skipped: 'gitleaks unavailable' } };
	return {
		part: {
			version: gitleaks.version,
			files: files.length,
			violations: parsed.map((leak) => toViolation(leak)),
		},
		commits: readCommits(root, files, gitleaks.bin, dir, launch, pr),
	};
}

// hadolint ищет конфиг в cwd, затем в XDG_CONFIG_HOME и HOME: оба указывают на новый пустой каталог,
// поэтому действует только отслеживаемый конфиг hadolint копии, иначе встроенный.
function readHadolint(
	set: readonly string[],
	hadolint: { bin: string; version: string },
	dir: string,
	launch: GuardrailLaunch,
	env: NodeJS.ProcessEnv,
): ToolPart {
	let home: string;
	try {
		home = mkdtempSync(join(tmpRoot(env), 'stack-home-'));
	} catch (e) {
		// Как в copyTracked: нет или недоступен TMPDIR — недоступность, а не исключение из читателя.
		return { unavailable: `home: ${e instanceof Error ? e.message : String(e)}` };
	}
	try {
		return runPart(hadolint, hadolintArgv(set), set.length, launch, parseHadolint, dir, {
			HOME: home,
			XDG_CONFIG_HOME: home,
		});
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

// yamllint запускается через uv из пина в копии: версия yamllint — константа, а не версия uv.
function readYamllint(
	set: readonly string[],
	config: string,
	uv: { bin: string },
	dir: string,
	launch: GuardrailLaunch,
): ToolPart {
	return runPart(
		{ bin: uv.bin, version: YAMLLINT_VERSION },
		yamllintArgv(config),
		set.length,
		launch,
		parseYamllint,
		dir,
	);
}

// markdownlint-cli2 идёт раннером stack под bun в копии: версия — из отчёта раннера (точная
// зависимость stack), число в пометке — число кандидатов (*.md, *.mdx), а не файлов после игноров.
function readMarkdownlint(set: readonly string[], dir: string, launch: GuardrailLaunch): ToolPart {
	const { cmd, argv } = markdownlintCommand();
	const parsed = parseMarkdownlint(launch(cmd, argv, dir));
	if ('unavailable' in parsed) return parsed;
	return { version: parsed.version, files: set.length, violations: parsed.violations };
}

function readCommits(
	root: string,
	files: readonly string[],
	bin: string,
	dir: string,
	launch: GuardrailLaunch,
	pr: PrBase,
): CommitsPart {
	if (!('base' in pr)) return pr;
	const mb = mergeBase(launch('git', mergeBaseArgv(pr.base), root), pr.base);
	if (typeof mb !== 'string') return mb;
	const range = `${mb}..HEAD`;
	const parsed = parseGitleaks(
		launch(bin, gitleaksGitArgv(root, range, files.includes(GITLEAKS_CONFIG_FILE)), dir),
	);
	if (!Array.isArray(parsed)) return parsed;
	return {
		range: `${mb.slice(0, 12)}..HEAD`,
		violations: parsed.map((leak) => toViolation(leak, ` (commit ${leak.commit.slice(0, 12)})`)),
	};
}

// Окружение запуска группы: окружение прогона с поправками инструментов в порядке GUARDRAIL_TOOLS.
// Вход не меняется. До фазы 2 список поправок — константа.
export function launchEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return [
		shellcheckEnvironment,
		gitleaksEnvironment,
		hadolintEnvironment,
		yamllintEnvironment,
	].reduce((acc, correct) => correct(acc), env);
}

export function readGuardrails(
	repoRoot: string,
	prototools: string | undefined,
	port: GuardrailsPort,
	pr: PrBase,
): GuardrailsOutcome {
	// Скан коммитов идёт с cwd = копия и зовёт `git -C <корень>`: относительный корень там не найти.
	const root = resolve(repoRoot);
	const env = launchEnvironment(port.env);
	const launch: GuardrailLaunch = (cmd, argv, cwd, extra) =>
		port.run(cmd, argv, cwd, extra === undefined ? env : { ...env, ...extra });
	const tracked = trackedFiles(launch('git', [...TRACKED_FILES_ARGV]));
	if (isUnavailable(tracked)) return tracked;
	const files = regularFiles(root, tracked);
	const workflows = workflowFiles(files);
	const scripts = shellScripts(root, files);

	const none: ToolPart = { skipped: 'no files' };
	if (files.length === 0) {
		return {
			tools: {
				actionlint: none,
				shellcheck: none,
				gitleaks: none,
				hadolint: none,
				'markdownlint-cli2': none,
				yamllint: none,
			},
			commits: { skipped: 'no files' },
		};
	}

	const pins = repoPins(prototools);
	// shellcheck нужен обоим наборам: скриптам — как инструмент, workflow — как пиненный бинарник actionlint.
	const needShellcheck = workflows.length > 0 || scripts.length > 0;
	const shellcheck = needShellcheck ? locateTool('shellcheck', pins, port.env, launch) : undefined;
	let shellcheckPart: ToolPart = none;
	if (shellcheck !== undefined && isUnavailable(shellcheck)) shellcheckPart = shellcheck;
	else if (shellcheck !== undefined && scripts.length > 0) {
		shellcheckPart = runPart(
			shellcheck,
			shellcheckArgv(scripts),
			scripts.length,
			launch,
			parseShellcheck,
		);
	}

	let actionlintPart: ToolPart = none;
	if (workflows.length > 0) {
		const actionlint = locateTool('actionlint', pins, port.env, launch);
		actionlintPart = isUnavailable(actionlint)
			? actionlint
			: runPart(
					actionlint,
					actionlintArgv(
						shellcheck === undefined || isUnavailable(shellcheck) ? undefined : shellcheck.bin,
						workflows,
					),
					workflows.length,
					launch,
					parseActionlint,
				);
	}

	// Одна копия на прогон: в ней gitleaks, hadolint, markdownlint-cli2 и yamllint. Бинарники ищутся до
	// копии; она создаётся, когда её нужно найденному бинарнику или непустому набору Markdown.
	// Копия файлов всегда непуста (files.length > 0), поэтому gitleaks ищется всегда;
	// hadolint — только при Dockerfile среди файлов, markdownlint-cli2 — только при Markdown (бинарника
	// нет: раннер — скрипт stack), yamllint — только при YAML и конфиге среди них (иначе uv не ищется).
	const gitleaks = locateTool('gitleaks', pins, port.env, launch);
	const dockerSet = dockerfiles(files);
	const hadolint =
		dockerSet.length > 0 ? locateTool('hadolint', pins, port.env, launch) : undefined;
	const markdownSet = markdownFiles(files);
	const yamlSet = yamlFiles(files);
	const yamlConfig = yamllintConfig(files);
	const uv =
		yamlSet.length > 0 && yamlConfig !== undefined
			? locateTool('uv', pins, port.env, launch)
			: undefined;
	let gitleaksPart: ToolPart = isUnavailable(gitleaks) ? gitleaks : none;
	let hadolintPart: ToolPart =
		hadolint === undefined ? none : isUnavailable(hadolint) ? hadolint : none;
	let markdownlintPart: ToolPart = none;
	let yamllintPart: ToolPart = none;
	if (yamlSet.length > 0) {
		if (yamlConfig === undefined) {
			yamllintPart = {
				unavailable: `no yamllint config among tracked files (${YAMLLINT_CONFIG_FILES[0]})`,
			};
		} else if (uv !== undefined && isUnavailable(uv)) yamllintPart = uv;
	}
	let commits: CommitsPart = { skipped: 'gitleaks unavailable' };
	const gitleaksReady = isUnavailable(gitleaks) ? undefined : gitleaks;
	const hadolintReady = hadolint === undefined || isUnavailable(hadolint) ? undefined : hadolint;
	const uvReady = uv === undefined || isUnavailable(uv) ? undefined : uv;
	if (
		gitleaksReady !== undefined ||
		hadolintReady !== undefined ||
		markdownSet.length > 0 ||
		uvReady !== undefined
	) {
		const copied = withTrackedCopy(root, files, port.env, (dir) => {
			if (gitleaksReady !== undefined) {
				({ part: gitleaksPart, commits } = readGitleaks(
					root,
					files,
					gitleaksReady,
					dir,
					launch,
					pr,
				));
			}
			if (hadolintReady !== undefined) {
				hadolintPart = readHadolint(dockerSet, hadolintReady, dir, launch, port.env);
			}
			if (markdownSet.length > 0) {
				markdownlintPart = readMarkdownlint(markdownSet, dir, launch);
			}
			if (uvReady !== undefined && yamlConfig !== undefined) {
				yamllintPart = readYamllint(yamlSet, yamlConfig, uvReady, dir, launch);
			}
			// Недоступность частей, шедших по копии, — пути репозитория, а не копии (она удаляется).
			gitleaksPart = inRepo(gitleaksPart, dir);
			commits = inRepo(commits, dir);
			hadolintPart = inRepo(hadolintPart, dir);
			markdownlintPart = inRepo(markdownlintPart, dir);
			yamllintPart = inRepo(yamllintPart, dir);
			return null;
		});
		// Сбой копии — недоступность у каждой части, которая в копии шла бы.
		if (copied !== null) {
			if (gitleaksReady !== undefined) gitleaksPart = { ...copied };
			if (hadolintReady !== undefined) hadolintPart = { ...copied };
			if (markdownSet.length > 0) markdownlintPart = { ...copied };
			if (uvReady !== undefined) yamllintPart = { ...copied };
		}
	}
	return {
		tools: {
			actionlint: actionlintPart,
			shellcheck: shellcheckPart,
			gitleaks: gitleaksPart,
			hadolint: hadolintPart,
			'markdownlint-cli2': markdownlintPart,
			yamllint: yamllintPart,
		},
		commits,
	};
}

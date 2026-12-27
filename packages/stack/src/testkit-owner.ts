import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	type Canon,
	canonFor,
	type CanonSource,
	readCanonSource,
} from '@alxwlw/stack-engine/internal/canon.ts';
import {
	type CanonPackage,
	readCanonPackage,
} from '@alxwlw/stack-engine/internal/canon-package.ts';
import type { Profile, StackConfig } from '@alxwlw/stack-engine/internal/config.ts';
import { parse as parseYaml } from 'yaml';

import { runStep } from './testkit-owner-step.ts';

// Канон владельца как пакет: корень packages/stack, откуда читаются canon/ и package.json.
export const OWNER_PACKAGE: string = join(import.meta.dir, '..');
export const OWNER_CANON: CanonPackage = readCanonPackage(OWNER_PACKAGE);

// Канон владельца под конфигурацию потребителя: чтение пакета и чистый выбор canonFor.
export function loadCanon(cfg: StackConfig): Canon {
	return canonFor(readCanonSource(OWNER_CANON), cfg);
}

// Не канон-файл: схема конфигурации лежит рядом с пакетом, а не в canon/.
export const SCHEMA_PATH = join(import.meta.dir, '..', 'schema.json');

// Настоящий канон, прочитанный один раз на загрузку модуля.
export const OWNER_SOURCE: CanonSource = readCanonSource(OWNER_CANON);

// Содержимое канон-файла по его dest, как его видит loadCanon: все группы включены. Тесты, сверяющие
// канон с корнем репозитория или с самим собой, берут файл здесь, а не по пути в canon/files.
export function canonFile(dest: string, profile: Profile = 'node'): string {
	const g = OWNER_SOURCE.groups;
	const canon = canonFor(OWNER_SOURCE, {
		profile,
		with: [...g.files, ...g.catalogs],
		exceptions: [],
	});
	const file = canon.files.find((f) => f.dest === dest);
	if (!file) throw new Error(`no canon file ${dest} for profile ${profile}`);
	return file.content;
}

// Файл reusable, если ключ workflow_call есть в любой из форм `on`: пустой `workflow_call:` (null), `{}`,
// строка `on: workflow_call`, список `on: [workflow_call]`. Проверка значения на null их теряет.
export function declaresWorkflowCall(on: unknown): boolean {
	if (typeof on === 'string') return on === 'workflow_call';
	if (Array.isArray(on)) return on.includes('workflow_call');
	return typeof on === 'object' && on !== null && Object.hasOwn(on, 'workflow_call');
}

export function matchesAny(patterns: readonly string[], name: string): boolean {
	return patterns.some((p) => new Bun.Glob(p).match(name));
}

// Связка (Bundle в GLOSSARY): запись canon/bundles.json.
export type Bundle = { match: string[]; required: string[]; sameVersion: string[][] };

const BUNDLE_KEYS = ['match', 'required', 'sameVersion'];
const isStrings = (v: unknown): v is string[] =>
	Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'string' && s !== '');

// Читатель формы bundles.json: опечатка в ключе записи иначе молча сделала бы сверку пустой.
// Шаблоны читает Bun.Glob, поэтому синтаксис Renovate, который он читает иначе, отклоняется.
export function parseBundles(text: string, file: string): Record<string, Bundle> {
	const data: unknown = JSON.parse(text);
	if (typeof data !== 'object' || data === null || Array.isArray(data)) {
		throw new Error(`${file}: верх — не объект «имя → запись»`);
	}
	const names = Object.keys(data);
	if (names.length === 0) throw new Error(`${file}: ни одной записи`);
	const out: Record<string, Bundle> = {};
	for (const name of names) {
		const at = `${file}: ${name}`;
		// out[name] с именем __proto__ задаёт прототип out, и запись молча выпала бы из всех сверок.
		if (name === '__proto__') throw new Error(`${at}: имя записи занято прототипом объекта`);
		const entry: unknown = (data as Record<string, unknown>)[name];
		if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
			throw new Error(`${at}: запись — не объект`);
		}
		const rec = entry as Record<string, unknown>;
		for (const key of Object.keys(rec)) {
			if (!BUNDLE_KEYS.includes(key)) throw new Error(`${at}: лишний ключ ${key}`);
		}
		for (const key of BUNDLE_KEYS) {
			if (!(key in rec)) throw new Error(`${at}: нет ключа ${key}`);
		}
		if (!isStrings(rec.match)) throw new Error(`${at}: match — непустой массив непустых строк`);
		if (!isStrings(rec.required)) {
			throw new Error(`${at}: required — непустой массив непустых строк`);
		}
		const groups = rec.sameVersion;
		if (!Array.isArray(groups) || groups.length === 0 || !groups.every(isStrings)) {
			throw new Error(`${at}: sameVersion — непустой массив непустых массивов непустых строк`);
		}
		for (const p of [...rec.match, ...groups.flat()]) {
			if (p.startsWith('!') || p.startsWith('/')) {
				throw new Error(
					`${at}: шаблон ${p} — отрицание или regex Renovate, Bun.Glob читает их иначе`,
				);
			}
		}
		for (const n of rec.required) {
			if (/[*?[\]{}!]/.test(n)) throw new Error(`${at}: required ${n} — точное имя, а не шаблон`);
		}
		out[name] = { match: rec.match, required: rec.required, sameVersion: groups };
	}
	return out;
}

// Связки читают только тесты, в Canon они не попадают (решение 11 индекса).
export function canonBundles(): Record<string, Bundle> {
	return parseBundles(
		readFileSync(join(OWNER_CANON.dir, 'bundles.json'), 'utf8'),
		'canon/bundles.json',
	);
}

// Шаг history из check.yml, запущенный в корне checkout потребителя. config — значение входа config.
export function historyStep(
	cwd: string,
	baseRef = 'main',
	config = '.stack.jsonc',
): { code: number | null; err: string } {
	const wf = parseYaml(
		readFileSync(join(import.meta.dir, '../../../.github/workflows/check.yml'), 'utf8'),
	) as { jobs: Record<string, { steps: { id?: string; run?: string }[] }> };
	const step = Object.values(wf.jobs)
		.flatMap((j) => j.steps)
		.find((s) => s.id === 'history');
	const r = runStep(step, {
		cwd,
		env: { ...process.env, GITHUB_BASE_REF: baseRef, CONFIG: config },
	});
	return { code: r.status, err: r.stderr };
}

export const CLI = join(import.meta.dir, 'cli.mjs');

export async function runCli(args: string[], cwd: string, env: Record<string, string> = {}) {
	const proc = Bun.spawn(['bun', CLI, ...args, '--repo', cwd], {
		stdout: 'pipe',
		stderr: 'pipe',
		env: { ...process.env, ...env },
	});
	const [out, err] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	return { code: await proc.exited, out, err };
}

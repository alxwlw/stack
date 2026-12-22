import { type Document, isAlias, isMap, isScalar, isSeq } from 'yaml';

import type { Canon } from './canon.ts';
import { type Exception, isHeld, resolve } from './exceptions.ts';
import type { Drift, Finding } from './findings.ts';
import { LOCKFILE, type Repo, WORKSPACE_FILE } from './repo.ts';

const KEY = 'minimumReleaseAgeExclude';
const AGE_KEY = 'minimumReleaseAge';

// Покрывает ли строка исключения версию пакета: голое имя, `<образец>*` (образец канона — префикс,
// с которого начинается имя) или `<имя>@<список через ||>`.
function covers(
	entry: string,
	name: string,
	version: string,
	patterns: readonly string[],
): boolean {
	const e = entry.trim();
	if (e === name) return true;
	if (patterns.some((p) => p.endsWith('/') && e === `${p}*` && name.startsWith(p))) return true;
	if (!e.startsWith(`${name}@`)) return false;
	return e
		.slice(name.length + 1)
		.split('||')
		.some((v) => v.trim() === version);
}

// Ключ пакета в pnpm-lock.yaml: `  '@scope/name@1.2.3':` или `  name@1.2.3:`; в snapshots за версией идут peers в скобках.
// Версия не из реестра (file:, https:) с цифры не начинается.
const LOCK_KEY = /^ {2}'?(@?[^@'\s]+)@(\d[^'():\s]*)/gm;

// Версии пакета, которые сейчас стоят в локе, по одному разу и в его порядке; лока нет — пусто.
function lockedVersions(repo: Repo, name: string): string[] {
	const keys = (repo.files.get(LOCKFILE) ?? '').matchAll(LOCK_KEY);
	return [...new Set([...keys].filter((m) => m[1] === name).map((m) => m[2] as string))];
}

// Пока в pnpm-workspace.yaml включён minimumReleaseAge, свежий свой пакет канона (каталог dev и
// зависимости пакета канона) pnpm install отвергает в день публикации: sync держит версии канона в
// minimumReleaseAgeExclude. Чужие записи и их порядок не трогаются. Своя запись, не покрывающая
// версию, приводится к версиям лока и текущей (список не растёт от релиза к релизу: прежние версии, которых в локе
// уже нет, уходят); запись, которая версию уже покрывает, не трогается; нет записи — новая в конец.
// Версии лока нужны, потому что pnpm сверяет с возрастом старый лок раньше, чем его обновит: без них релиз, вышедший
// раньше чем через сутки после прошлого, роняет `pnpm install` сразу после sync.
// Записи нужны и тогда, когда ключа ещё нет, но этот же проход `sync` его запишет (правило release-age
// включено в каноне и находку не удержало исключение репозитория): без записей `pnpm install` того же
// прохода отверг бы свежие пакеты канона. Запишет ли, решает resolve над планом planReleaseAge, поля
// исключения здесь не сравниваются.
// Правило называет намерение: позицию новой записи и создание списка (ключа нет, ключ без значения)
// решает применитель, поэтому находки не зависят друг от друга и любую из них можно удержать.
export function planReleaseAgeExcludes(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Drift[] {
	const doc = repo.workspace;
	if (doc === undefined) return [];
	const age = releaseAge(doc);
	if (!(age !== undefined && age > 0) && !writesAgeKey(repo, canon, exceptions)) return [];
	const existing = doc.get(KEY);
	// Не последовательность (скаляр, map): структуру руками не ломаем.
	if (existing != null && !isSeq(existing)) return [];
	const items: (string | undefined)[] = (existing?.items ?? []).map((n) =>
		isScalar(n) && typeof n.value === 'string' ? n.value : undefined,
	);
	const plan: Drift[] = [];
	for (const { name, version } of canon.ownPackages) {
		if (items.some((s) => s !== undefined && covers(s, name, version, canon.settings.ownPackages)))
			continue;
		// Существующие элементы не сдвигаются, новые идут в конец: индекс своей записи верен при любом
		// подмножестве применённых правок.
		const own = items.findIndex((s) => s !== undefined && s.trim().startsWith(`${name}@`));
		const locked = lockedVersions(repo, name).filter((v) => v !== version);
		const entry = `${name}@${[...locked, version].join(' || ')}`;
		plan.push({
			code: 'release-age-exclude',
			target: `${KEY}.${name}`,
			message: `${KEY} does not cover ${name}@${version}`,
			name,
			fix: `${KEY}: ${entry}`,
			change:
				own >= 0
					? {
							kind: 'yaml-set',
							file: WORKSPACE_FILE,
							path: [KEY, own],
							value: entry,
						}
					: { kind: 'yaml-append', file: WORKSPACE_FILE, path: [KEY], value: entry },
		});
	}
	return plan;
}

// Запишет ли этот проход ключ: правило включено и в плане есть находка, которую исключения не удержали.
function writesAgeKey(repo: Repo, canon: Canon, exceptions: readonly Exception[]): boolean {
	const params = canon.settings.rules['release-age'];
	if (params === undefined) return false;
	return resolve(planReleaseAge(repo, params.minutes), exceptions).findings.some((d) => !isHeld(d));
}

/**
 * Минуты minimumReleaseAge: undefined — не задан (нет ключа, пустое значение, `~`); NaN — не целое число минут.
 * Ссылка на якорь снимается; pnpm читает целое без знака, в том числе в кавычках и шестнадцатеричное;
 * `60.0` и `1e3` yaml от целого не отличает, а pnpm 12 их отвергает.
 */
export function releaseAge(doc: Document): number | undefined {
	let node = doc.get(AGE_KEY, true);
	if (isAlias(node)) node = node.resolve(doc);
	if (node == null) return undefined;
	if (!isScalar(node)) return Number.NaN;
	const { value } = node;
	if (value === null || value === undefined) return undefined;
	const n =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim() !== ''
				? Number(value)
				: Number.NaN;
	return Number.isSafeInteger(n) && n >= 0 ? n : Number.NaN;
}

const ageTarget = `${WORKSPACE_FILE}:${AGE_KEY}`;

// Правило молчит без pnpm-workspace.yaml и на документе, верх которого не словарь (пустой — не помеха):
// setIn на такой узел бросает.
function topIsMap(doc: Document): boolean {
	return doc.contents == null || isMap(doc.contents);
}

// Ключа нет (или он пуст) — одна правка: число на место, комментарии файла остаются. Меньше или не число
// правка не чинит: решает человек.
export function planReleaseAge(repo: Repo, minutes: number): Drift[] {
	const doc = repo.workspace;
	if (doc === undefined || !topIsMap(doc) || releaseAge(doc) !== undefined) return [];
	return [
		{
			code: 'release-age',
			target: ageTarget,
			file: WORKSPACE_FILE,
			message: `${AGE_KEY} is not set, the canon requires at least ${minutes} minutes`,
			fix: `${WORKSPACE_FILE} ${AGE_KEY}: — → ${minutes}`,
			change: { file: WORKSPACE_FILE, kind: 'yaml-set', path: [AGE_KEY], value: minutes },
		},
	];
}

export function checkReleaseAge(repo: Repo, minutes: number): Finding[] {
	const doc = repo.workspace;
	if (doc === undefined || !topIsMap(doc)) return [];
	const age = releaseAge(doc);
	if (age === undefined || age >= minutes) return [];
	const message = Number.isNaN(age)
		? `${AGE_KEY} is not a whole number of minutes, the canon requires at least ${minutes}: set it by hand`
		: `${AGE_KEY} is ${age}, below the canon's ${minutes} minutes: raise it by hand`;
	return [{ code: 'release-age', target: ageTarget, file: WORKSPACE_FILE, message }];
}

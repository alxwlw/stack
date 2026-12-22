// Пары «чужой каталог + пакет канона»: ссылки package.json на пакет из каталога, в котором канон его не держит, и запись
// пакета там. sync переводит пару в каталог канона целиком (все ссылки и запись) или не трогает её: у всех находок
// пары один адрес исключения, поэтому resolve либо удерживает их все, либо ни одной.
import { isScalar, type YAMLMap } from 'yaml';

import type { Canon } from './canon.ts';
import {
	canonGroups,
	catalogEntry,
	type CatalogRef,
	catalogRef,
	catalogRefs,
	mapOf,
	orList,
	overrideEntries,
	overrideName,
	refsKnown,
	rootSpec,
	textOf,
} from './catalog-refs.ts';
import { type Exception, holdsItem, isHeld, resolve } from './exceptions.ts';
import { type Drift, type Finding, isDrift } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';
import { deletable } from './yaml-delete.ts';

// Версия целиком или её начало (`8`, `8.3`), перед ней — `^` или `~`.
const VERSION = /^[\^~]?(\d+)(?:\.(\d+)(?:\.\d+(?:[-+][\w.+-]+)?)?)?$/;

// Линия версии: мажор, у нулевого — вместе с минором; undefined — не версия, другой диапазон или `0` без минора.
function lineOf(version: string): string | undefined {
	const [, major, minor] = VERSION.exec(version) ?? [];
	if (major !== '0') return major;
	return minor === undefined ? undefined : `0.${minor}`;
}

/** Тот же мажор; для 0.x — ещё и тот же минор. Не версия и не простой диапазон (`^`, `~`) — false. */
export function sameLine(a: string, b: string): boolean {
	const line = lineOf(a);
	return line !== undefined && line === lineOf(b);
}

// Каталоги pnpm-workspace.yaml с путём к каждому: `catalog` (его имя — `default`), затем `catalogs.<имя>` в порядке
// файла. Документ, верх которого не словарь, каталогов не даёт.
function catalogsOf(repo: Repo): { catalog: string; at: string[]; map: YAMLMap }[] {
	const top = mapOf(repo.workspace?.contents, repo);
	const single = mapOf(top?.get('catalog', true), repo);
	const many = mapOf(top?.get('catalogs', true), repo);
	return [
		...(single === undefined ? [] : [{ catalog: 'default', at: ['catalog'], map: single }]),
		...(many?.items ?? []).flatMap(({ key, value }) => {
			const map = mapOf(value, repo);
			if (map === undefined || !isScalar(key)) return [];
			const catalog = String(key.value);
			return [{ catalog, at: ['catalogs', catalog], map }];
		}),
	];
}

// Запись пакета канона в каталоге, в котором канон его не держит. path — её место в pnpm-workspace.yaml, own —
// группы канона с этим пакетом.
interface ForeignEntry {
	catalog: string;
	name: string;
	version: string;
	path: string[];
	own: readonly string[];
}

function foreignEntries(
	repo: Repo,
	groups: ReadonlyMap<string, readonly string[]>,
): ForeignEntry[] {
	return catalogsOf(repo).flatMap(({ catalog, at, map }) =>
		map.items.flatMap(({ key, value }) => {
			if (!isScalar(key)) return [];
			const name = String(key.value);
			const own = groups.get(name);
			const version = textOf(value, repo);
			if (own === undefined || own.includes(catalog) || version === undefined) return [];
			return [{ catalog, name, version, path: [...at, name], own }];
		}),
	);
}

// Зависит ли от пары `overrides`: он меняет версию у всего графа, и такую пару переводят руками. `$имя` берёт ссылку
// корневого package.json: вместе с ней перевод сменил бы и версию в overrides.
function inOverrides(repo: Repo, { catalog, name }: ForeignEntry): boolean {
	return overrideEntries(repo).some(({ key, value }) => {
		const from = value.startsWith('$') ? value.slice(1) : undefined;
		const spec = from === undefined ? value : rootSpec(repo, from);
		if (spec === undefined || catalogRef(spec) !== catalog) return false;
		return overrideName(key) === name || from === name;
	});
}

// Возьмёт ли переведённая ссылка запись канона. Нет, если каталог канона стоит ссылкой YAML (записать в него нельзя)
// или запись держит исключение: она не появится или останется на своей версии. Исключение, суженное до catalog-drift,
// держит и запись, которой ещё нет: иначе ненужная запись под ним ушла бы как лишняя, и пару перевёл бы второй sync.
function writable(
	repo: Repo,
	catalog: string,
	name: string,
	exceptions: readonly Exception[],
): boolean {
	const { version, shared } = catalogEntry(repo, catalog, name);
	const present = version === undefined ? undefined : true;
	return !shared && !holdsItem(exceptions, { catalog, name, present, needed: true });
}

// Каталог канона, в который sync переводит пару этой записи; undefined — пара остаётся отчётом без правки.
function targetOf(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
	entry: ForeignEntry,
	entries: readonly ForeignEntry[],
): string | undefined {
	const { catalog, name, version, path, own } = entry;
	const [to, second] = own;
	const doc = repo.workspace;
	const text = repo.files.get(WORKSPACE_FILE);
	if (to === undefined || second !== undefined || doc === undefined || text === undefined) {
		return undefined;
	}
	// Каталог `default` пишут двумя ключами: `catalog` и `catalogs.default`.
	const alone = entries.every((e) => e === entry || e.catalog !== catalog || e.name !== name);
	const moves =
		alone &&
		refsKnown(repo) &&
		sameLine(version, String(canon.catalogs[to]?.[name])) &&
		deletable(doc, text, path) &&
		!inOverrides(repo, entry) &&
		writable(repo, to, name, exceptions);
	return moves ? to : undefined;
}

/**
 * Находки всех пар: сначала ссылки, затем записи чужих каталогов. У пары, которую sync переведёт, они с правкой
 * (Drift), у остальных — без.
 */
export function pairFindings(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): (Finding | Drift)[] {
	if (!repo.paths.has(WORKSPACE_FILE)) return [];
	const groups = canonGroups(canon);
	const entries = foreignEntries(repo, groups);
	const moves = entries.map((e) => ({ ...e, to: targetOf(repo, canon, exceptions, e, entries) }));
	const out: (Finding | Drift)[] = [];
	for (const { catalog, name, file, section } of catalogRefs(repo)) {
		const own = groups.get(name);
		if (section === 'overrides' || own === undefined || own.includes(catalog)) continue;
		// Ссылка как написана: `catalog:`, пробелы вокруг имени.
		const spec = String(Reflect.get(repo.packages.get(file)?.[section] as object, name));
		const finding: Finding = {
			code: 'catalog-source',
			target: `${file}:${name}`,
			message: `${name} is declared as "${spec}" instead of ${orList(own.map((g) => `catalog:${g}`))}`,
			catalog,
			name,
		};
		const to = moves.find((m) => m.catalog === catalog && m.name === name)?.to;
		if (to === undefined) out.push(finding);
		else {
			const value = `catalog:${to}`;
			const fix = `${file}: ${name} ${spec} → ${value}`;
			out.push({
				...finding,
				fix,
				change: { kind: 'json-set', file, path: [section, name], value },
			});
		}
	}
	for (const { catalog, name, version, path, own, to } of moves) {
		const finding: Finding = {
			code: 'catalog-source',
			target: `catalogs.${catalog}.${name}`,
			message: `${name} ${version} is also an entry of catalog "${catalog}": the canon keeps it in ${orList(own)}`,
			catalog,
			name,
		};
		if (to === undefined) out.push(finding);
		else {
			const fix = `catalog ${catalog}.${name}: ${version} → —`;
			out.push({ ...finding, fix, change: { kind: 'yaml-delete', file: WORKSPACE_FILE, path } });
		}
	}
	return out;
}

/** Правки всех переводимых пар: ссылки в package.json и удаление записи чужого каталога, код catalog-source. */
export function planCatalogMoves(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Drift[] {
	return pairFindings(repo, canon, exceptions).filter(isDrift);
}

/** catalogRefs(repo) после правок planCatalogMoves, которые исключения не удержали; остальные ссылки прежние. */
export function refsAfterMoves(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): CatalogRef[] {
	const applied = resolve(planCatalogMoves(repo, canon, exceptions), exceptions)
		.findings.filter((d) => !isHeld(d))
		.map((d) => d.change);
	return catalogRefs(repo).map((ref) => {
		for (const c of applied) {
			if (c.kind !== 'json-set' || c.file !== ref.file) continue;
			if (c.path[0] === ref.section && c.path[1] === ref.name) {
				return { ...ref, catalog: catalogRef(c.value) ?? ref.catalog };
			}
		}
		return ref;
	});
}

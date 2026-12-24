// Имена и параметры правил, которые канон называет в своих настройках (canon/settings.json).
// Лист: из других модулей импортирует типы (FindingCode; параметры правил пинов) и таблицу ключей workflow
// toolchain-pins.ts, которая сама не зависит от правил (canon-settings.ts импортирует этот файл, а модули правил — canon.ts).
// Нарушение — дефект пакета канона: обычная Error с тем же префиксом, что у canon-settings.ts.
import type { ActionInputPin, ActionInputPinParams } from './action-input-pins.ts';
import type { FindingCode } from './findings.ts';
import {
	type CatalogImage,
	type PinSite,
	type ToolchainPinParams,
	WORKFLOW_KEYS,
} from './toolchain-pins.ts';

// Группа правила включает правило `stack check`, файлов и каталогов не даёт.
export const RULE_GROUPS = ['peers', 'repo-rules', 'guardrails'] as const;
export type RuleGroup = (typeof RULE_GROUPS)[number];

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

function bad(message: string): never {
	throw new Error(`canon settings: ${message}`);
}

// Предлагаемые группы: порядок настроек сохраняется, порядок находок задаёт RULE_GROUPS.
export function checkGroups(raw: unknown): RuleGroup[] {
	const shape = '"groups" must be an array of rule group names';
	if (!Array.isArray(raw)) return bad(shape);
	const out: RuleGroup[] = [];
	for (const g of raw as unknown[]) {
		if (typeof g !== 'string') return bad(shape);
		if (!(RULE_GROUPS as readonly string[]).includes(g)) {
			bad(
				`"groups" has unknown rule group ${JSON.stringify(g)}, expected one of: ${[...RULE_GROUPS].sort().join(', ')}`,
			);
		}
		if (out.includes(g as RuleGroup)) bad(`"groups" lists ${JSON.stringify(g)} twice`);
		out.push(g as RuleGroup);
	}
	return out;
}

// Устаревшие группы: имя → причина; имя, совпадающее с предлагаемой группой, — дефект канона.
export function checkDeprecatedGroups(
	raw: unknown,
	offered: readonly RuleGroup[],
): Readonly<Record<string, string>> {
	if (!isRecord(raw)) return bad('"deprecatedGroups" must be an object of group name → reason');
	const out: [string, string][] = [];
	for (const [name, reason] of Object.entries(raw)) {
		if (name === '') bad('"deprecatedGroups" has an empty group name');
		if (typeof reason !== 'string' || reason === '') {
			bad(`"deprecatedGroups.${name}" must be a non-empty string`);
		}
		if ((offered as readonly string[]).includes(name)) {
			bad(`"deprecatedGroups" names ${JSON.stringify(name)}, which the canon also offers`);
		}
		out.push([name, reason]);
	}
	// fromEntries определяет собственное свойство: имя __proto__ из JSON не подменяет прототип.
	return Object.fromEntries(out);
}

// Правило вне групп: имя — код его находок. Канон включает правило ключом `rules` своих настроек;
// порядок списка — порядок находок в check.
export const RULE_NAMES = [
	'release-age',
	'release-age-exclude',
	'package-manager',
	'inline-version',
	'catalog-source',
	'engines-node',
	'renovate-preset',
	'dependabot-config',
	'canon-not-extended',
	'moon-toolchain-version',
	'moon-v1-toolchain',
	'moon-default-branch',
	'toolchain-pin',
	'action-input-pin',
] as const satisfies readonly FindingCode[];
export type RuleName = (typeof RULE_NAMES)[number];

// Что правилу нужно от .prototools канона: null — ничего; [] — запись манифеста, которая пишет .prototools;
// непустой список — и эту запись с названными пинами (engines-node: node). Полна по RuleName: правило без записи не компилируется.
export const RULE_PINS: { readonly [K in RuleName]: readonly string[] | null } = {
	'release-age': null,
	'release-age-exclude': null,
	'package-manager': ['pnpm'],
	'inline-version': null,
	'catalog-source': null,
	'engines-node': ['node'],
	'renovate-preset': null,
	'dependabot-config': null,
	'canon-not-extended': null,
	'moon-toolchain-version': [],
	'moon-v1-toolchain': null,
	'moon-default-branch': null,
	'toolchain-pin': [],
	'action-input-pin': null,
};

// То же для групп правил. guardrails — []: инструменты группы ищутся по .prototools, который пишет канон.
export const GROUP_PINS: { readonly [K in RuleGroup]: readonly string[] | null } = {
	peers: null,
	'repo-rules': null,
	guardrails: [],
};

// Имя пакета npm: со scope или без; тем же образцом canon-settings.ts проверяет ownPackages.
export const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/**
 * Засев, который канон просит держать подключённым: gitleaks — встроенный вид, JSON — extends на пакет
 * пресета, модуль — статический импорт этого пакета.
 */
export type SeedSpec =
	| { readonly kind: 'gitleaks' }
	| { readonly kind: 'json-extends'; readonly package: string; readonly message: string }
	| { readonly kind: 'module-import'; readonly package: string; readonly message: string };

export type NoParams = Readonly<Record<string, never>>;

/** Параметры правила по имени; полный по RuleName: имя без записи не компилируется. */
export interface RuleParams {
	'release-age': { readonly minutes: number };
	'release-age-exclude': NoParams;
	'package-manager': NoParams;
	'inline-version': NoParams;
	'catalog-source': NoParams;
	'engines-node': NoParams;
	'renovate-preset': { readonly preset: string };
	'dependabot-config': NoParams;
	'canon-not-extended': { readonly seeds: Readonly<Record<string, SeedSpec>> };
	'moon-toolchain-version': NoParams;
	'moon-v1-toolchain': NoParams;
	'moon-default-branch': { readonly branch: string; readonly reason: string };
	'toolchain-pin': ToolchainPinParams;
	'action-input-pin': ActionInputPinParams;
}

/** Включённые правила канона: имя → его параметры. */
export type RuleSettings = { readonly [K in RuleName]?: RuleParams[K] };

type ParamsCheck = (raw: Record<string, unknown>, at: string) => RuleParams[RuleName];

function onlyKeys(raw: Record<string, unknown>, at: string, allowed: readonly string[]): void {
	for (const key of Object.keys(raw)) {
		if (!allowed.includes(key)) bad(`"${at}" has unknown key ${JSON.stringify(key)}`);
	}
}

const noParams = (raw: Record<string, unknown>, at: string): NoParams => {
	onlyKeys(raw, at, []);
	return {};
};

const SEED_KINDS = ['gitleaks', 'json-extends', 'module-import'] as const;

function checkSeed(raw: unknown, dest: string, at: string): SeedSpec {
	const head = `"${at}" entry ${JSON.stringify(dest)}`;
	if (!isRecord(raw)) return bad(`${head} must be an object`);
	const kind = SEED_KINDS.find((k) => k === raw['kind']);
	if (kind === undefined) return bad(`${head} has "kind" outside: ${SEED_KINDS.join(', ')}`);
	const allowed = kind === 'gitleaks' ? ['kind'] : ['kind', 'package', 'message'];
	for (const key of Object.keys(raw)) {
		if (!allowed.includes(key)) bad(`${head} has unknown key ${JSON.stringify(key)}`);
	}
	if (kind === 'gitleaks') return { kind };
	const { package: pkg, message } = raw;
	if (typeof pkg !== 'string' || !PACKAGE_NAME.test(pkg)) {
		return bad(`${head} has "package" that is not a package name: ${JSON.stringify(pkg)}`);
	}
	if (typeof message !== 'string' || message === '') {
		return bad(`${head} needs a non-empty "message"`);
	}
	return { kind, package: pkg, message };
}

const NO_SPACE = /^\S+$/;
const isWord = (v: unknown): v is string => typeof v === 'string' && NO_SPACE.test(v);

function checkSite(raw: unknown, at: string): PinSite {
	if (!isRecord(raw)) return bad(`"${at}" must be an object`);
	const { kind } = raw;
	if (kind !== 'action-input' && kind !== 'installer' && kind !== 'package-literal') {
		return bad(`"${at}.kind" must be one of: action-input, installer, package-literal`);
	}
	const own = {
		'action-input': ['action', 'input'],
		installer: ['url'],
		'package-literal': ['package'],
	}[kind];
	onlyKeys(raw, at, ['kind', 'tool', ...own]);
	const { tool } = raw;
	if (!isWord(tool)) return bad(`"${at}.tool" must be a non-empty string without whitespace`);
	if (kind === 'package-literal') {
		const { package: pkg } = raw;
		if (typeof pkg !== 'string' || !PACKAGE_NAME.test(pkg)) {
			return bad(`"${at}.package" must be a package name`);
		}
		return { kind, tool, package: pkg };
	}
	if (kind === 'installer') {
		const { url } = raw;
		if (typeof url !== 'string' || !/^https:\/\/\S+$/.test(url)) {
			return bad(`"${at}.url" must be an https:// address without whitespace`);
		}
		return { kind, tool, url };
	}
	const { action, input } = raw;
	if (!isWord(action) || action.includes('@')) {
		return bad(`"${at}.action" must be an action name without a ref: no whitespace, no "@"`);
	}
	if (!isWord(input)) return bad(`"${at}.input" must be a non-empty string without whitespace`);
	return { kind, tool, action, input };
}

function checkImage(raw: unknown, at: string): CatalogImage {
	if (!isRecord(raw)) return bad(`"${at}" must be an object`);
	onlyKeys(raw, at, ['image', 'tagPrefix', 'catalog', 'package']);
	const { image, tagPrefix = '', catalog, package: pkg } = raw;
	if (
		!isWord(image) ||
		image.includes('@') ||
		image.slice(image.lastIndexOf('/') + 1).includes(':')
	) {
		return bad(`"${at}.image" must be an image name without tag or digest`);
	}
	if (!isWord(catalog)) return bad(`"${at}.catalog" must be a non-empty string without whitespace`);
	if (typeof pkg !== 'string' || !PACKAGE_NAME.test(pkg)) {
		return bad(`"${at}.package" must be a package name`);
	}
	if (typeof tagPrefix !== 'string' || /\s/.test(tagPrefix)) {
		return bad(`"${at}.tagPrefix" must be a string without whitespace`);
	}
	return { image, tagPrefix, catalog, package: pkg };
}

function checkList<T>(
	raw: unknown,
	at: string,
	item: (entry: unknown, at: string) => T,
): readonly T[] {
	if (!Array.isArray(raw)) return bad(`"${at}" must be an array of objects`);
	return raw.map((entry, i) => item(entry, `${at}[${i}]`));
}

// Повтор в списке отвергается: вторая запись на то же место или образ молча терялась бы (берётся первая)
// или правила две правки одного тега. Место, повторяющее встроенное, — не повтор: встроенное берётся первым.
function rejectRepeats<T>(list: readonly T[], at: string, key: (entry: T) => string): void {
	const first = new Map<string, number>();
	for (const [i, entry] of list.entries()) {
		const k = key(entry);
		const earlier = first.get(k);
		if (earlier !== undefined) {
			return bad(`"${at}[${i}]" repeats "${at}[${earlier}]": one place or image is named once`);
		}
		first.set(k, i);
	}
}

const siteKey = (site: PinSite): string =>
	JSON.stringify(
		site.kind === 'package-literal'
			? [site.kind, site.package]
			: site.kind === 'installer'
				? [site.kind, site.url]
				: [site.kind, site.action, site.input],
	);

// Ключи не добавляются, пока их нет в настройках: `{}` остаётся `{}`.
function checkToolchainPin(raw: Record<string, unknown>, at: string): ToolchainPinParams {
	onlyKeys(raw, at, ['latest', 'sites', 'images']);
	const out: { latest?: boolean; sites?: readonly PinSite[]; images?: readonly CatalogImage[] } =
		{};
	if (Object.hasOwn(raw, 'latest')) {
		if (typeof raw.latest !== 'boolean') return bad(`"${at}.latest" must be true or false`);
		out.latest = raw.latest;
	}
	if (Object.hasOwn(raw, 'sites')) {
		out.sites = checkList(raw.sites, `${at}.sites`, checkSite);
		rejectRepeats(out.sites, `${at}.sites`, siteKey);
	}
	if (Object.hasOwn(raw, 'images')) {
		out.images = checkList(raw.images, `${at}.images`, checkImage);
		rejectRepeats(out.images, `${at}.images`, (img) => img.image);
	}
	return out;
}

const VERSION = /^\d+\.\d+\.\d+$/;
const PREFIX = /^[\w.-]*$/;

function checkActionInputPin(raw: unknown, at: string): ActionInputPin {
	if (!isRecord(raw)) return bad(`"${at}" must be an object`);
	onlyKeys(raw, at, ['tool', 'action', 'input', 'prefix', 'version']);
	const { tool, action, input, prefix = '', version } = raw;
	if (!isWord(tool)) return bad(`"${at}.tool" must be a non-empty string without whitespace`);
	if (!isWord(action) || action.includes('@')) {
		return bad(`"${at}.action" must be an action name without a ref: no whitespace, no "@"`);
	}
	if (!isWord(input)) return bad(`"${at}.input" must be a non-empty string without whitespace`);
	if (typeof prefix !== 'string' || !PREFIX.test(prefix)) {
		return bad(`"${at}.prefix" must hold only letters, digits, ".", "_" and "-"`);
	}
	if (typeof version !== 'string' || !VERSION.test(version)) {
		return bad(`"${at}.version" must be a version of the form N.N.N`);
	}
	return { tool, action, input, prefix, version };
}

function checkActionInputPins(raw: Record<string, unknown>, at: string): ActionInputPinParams {
	onlyKeys(raw, at, ['pins']);
	if (!Array.isArray(raw.pins) || raw.pins.length === 0) {
		return bad(`"${at}.pins" must be a non-empty array of objects`);
	}
	const pins = checkList(raw.pins, `${at}.pins`, checkActionInputPin);
	rejectRepeats(pins, `${at}.pins`, (pin) => JSON.stringify([pin.action, pin.input]));
	return { pins };
}

// Вход, который читают оба правила, правили бы две вставки в одно место: это ошибка канона.
function rejectSharedInputs(rules: RuleSettings): void {
	const { 'action-input-pin': own, 'toolchain-pin': toolchain } = rules;
	if (own === undefined || toolchain === undefined) return;
	for (const [i, pin] of own.pins.entries()) {
		const shared =
			Object.hasOwn(WORKFLOW_KEYS, pin.input) ||
			(toolchain.sites ?? []).some(
				(s) => s.kind === 'action-input' && s.action === pin.action && s.input === pin.input,
			);
		if (shared) {
			bad(
				`"rules.action-input-pin.pins[${i}]" names the ${JSON.stringify(pin.input)} input, which "rules.toolchain-pin" already reads`,
			);
		}
	}
}

const PARAMS_CHECKS: {
	[K in RuleName]: (raw: Record<string, unknown>, at: string) => RuleParams[K];
} = {
	'release-age': (raw, at) => {
		onlyKeys(raw, at, ['minutes']);
		const { minutes } = raw;
		if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes <= 0) {
			return bad(`"${at}.minutes" must be a whole number of minutes above zero`);
		}
		return { minutes };
	},
	'release-age-exclude': noParams,
	'package-manager': noParams,
	'inline-version': noParams,
	'catalog-source': noParams,
	'engines-node': noParams,
	'renovate-preset': (raw, at) => {
		onlyKeys(raw, at, ['preset']);
		const { preset } = raw;
		if (typeof preset !== 'string' || preset === '') {
			return bad(`"${at}.preset" must be a non-empty string`);
		}
		return { preset };
	},
	'dependabot-config': noParams,
	'canon-not-extended': (raw, at) => {
		onlyKeys(raw, at, ['seeds']);
		const seedsAt = `${at}.seeds`;
		const { seeds } = raw;
		if (!isRecord(seeds) || Object.keys(seeds).length === 0) {
			return bad(`"${seedsAt}" must be a non-empty object of dest → seed`);
		}
		return {
			seeds: Object.fromEntries(
				Object.entries(seeds).map(([dest, spec]) => [dest, checkSeed(spec, dest, seedsAt)]),
			),
		};
	},
	'moon-toolchain-version': noParams,
	'moon-v1-toolchain': noParams,
	'moon-default-branch': (raw, at) => {
		onlyKeys(raw, at, ['branch', 'reason']);
		const { branch, reason } = raw;
		if (typeof branch !== 'string' || branch === '' || /\s/.test(branch)) {
			return bad(`"${at}.branch" must be a branch name: non-empty, without whitespace`);
		}
		if (typeof reason !== 'string' || reason === '') {
			return bad(`"${at}.reason" must be a non-empty string`);
		}
		return { branch, reason };
	},
	'toolchain-pin': checkToolchainPin,
	'action-input-pin': checkActionInputPins,
};

// Включённые правила: имя из RULE_NAMES → объект параметров (пустой законен, если параметров нет).
export function checkRules(raw: unknown): RuleSettings {
	if (!isRecord(raw)) return bad('"rules" must be an object');
	const out: Record<string, unknown> = {};
	for (const [name, params] of Object.entries(raw)) {
		if (!(RULE_NAMES as readonly string[]).includes(name)) {
			bad(
				`"rules" has unknown rule ${JSON.stringify(name)}, expected one of: ${[...RULE_NAMES].sort().join(', ')}`,
			);
		}
		const at = `rules.${name}`;
		if (!isRecord(params)) return bad(`"${at}" must be an object`);
		// TS не связывает ключ таблицы с типом проверки (коррелированный union): имя проверено выше.
		out[name] = (PARAMS_CHECKS[name as RuleName] as ParamsCheck)(params, at);
	}
	rejectSharedInputs(out);
	return out;
}

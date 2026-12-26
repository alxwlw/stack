// Источники канона для тестов: настройки, манифест и литерал CanonSource. Из testkit.ts ничего не берёт.
import type { CanonSource } from './canon.ts';
import type { CanonSettings } from './canon-settings.ts';
import type { StackManifest } from './own-packages.ts';
import {
	GROUP_PINS,
	RULE_NAMES,
	RULE_PINS,
	type RuleName,
	type RuleSettings,
	type SeedSpec,
} from './rule-settings.ts';

// Пресет тестового канона: на нём строятся и TEST_SETTINGS, и репозитории testkit.ts.
export const TEST_RENOVATE_PRESET = 'github>test/stack//renovate/canon.json5#v1';

// Засевы тестового канона: тексты находок записаны литералами.
const OXLINT_JSON: SeedSpec = {
	kind: 'json-extends',
	package: '@test/oxlint-config',
	message:
		'"extends" must include a preset of @test/oxlint-config, such as "./node_modules/@test/oxlint-config/node.jsonc" — without it the canon lint rules do not apply',
};

const OXLINT_MODULE: SeedSpec = {
	kind: 'module-import',
	package: '@test/oxlint-config',
	message:
		'must import a preset of @test/oxlint-config, such as "import { node } from \'@test/oxlint-config\'" — without it the canon lint rules do not apply',
};

export const TEST_SEEDS: Readonly<Record<string, SeedSpec>> = {
	'.gitleaks.toml': { kind: 'gitleaks' },
	'.oxlintrc.json': OXLINT_JSON,
	'.oxlintrc.jsonc': OXLINT_JSON,
	'oxlint.config.ts': OXLINT_MODULE,
	'oxlint.config.mts': OXLINT_MODULE,
	'tsconfig.options.json': {
		kind: 'json-extends',
		package: '@test/tsconfig',
		message:
			'"extends" must name a preset of @test/tsconfig, such as "@test/tsconfig/node.json" — without it the canon compiler options do not apply',
	},
};

// Засев чужого канона: свой пакет пресета и свой текст.
export const ACME_SEEDS: Readonly<Record<string, SeedSpec>> = {
	'.oxlintrc.json': { kind: 'json-extends', package: '@acme/lint', message: 'extend @acme/lint' },
};

// Правила тестового канона — зеркало канона владельца (его проверяет owner-canon.test.ts); порядок ключей — как
// в settings.json: тест сверяет JSON-текст.
const MIRROR_RULES = {
	'release-age': { minutes: 1440 },
	'release-age-exclude': {},
	'package-manager': {},
	'inline-version': {},
	'catalog-source': {},
	'engines-node': {},
	'renovate-preset': { preset: TEST_RENOVATE_PRESET },
	'dependabot-config': {},
	'canon-not-extended': { seeds: TEST_SEEDS },
	'moon-toolchain-version': {},
	'moon-v1-toolchain': {},
	'moon-default-branch': {
		branch: 'main',
		reason: "the branch the canon's stack workflow runs on",
	},
	'toolchain-pin': {
		latest: true,
		sites: [
			{ kind: 'package-literal', tool: 'moon', package: '@moonrepo/cli' },
			{ kind: 'action-input', tool: 'uv', action: 'astral-sh/setup-uv', input: 'version' },
			{ kind: 'installer', tool: 'moon', url: 'https://moonrepo.dev/install/moon.sh' },
		],
		images: [
			{
				image: 'mcr.microsoft.com/playwright',
				tagPrefix: 'v',
				catalog: 'dev',
				package: '@playwright/test',
			},
		],
	},
	'action-input-pin': {
		pins: [
			{
				tool: 'foundry',
				action: 'foundry-rs/foundry-toolchain',
				input: 'version',
				prefix: 'v',
				version: '1.10.1',
			},
		],
	},
} satisfies RuleSettings;

// Имена тестового канона нарочно не имена владельца; configFile, command и тексты sync-PR прежние: они не канон владельца, а настройки.
export const TEST_SETTINGS: CanonSettings = {
	profiles: ['app', 'sol', 'ops'],
	configFile: '.stack.jsonc',
	command: 'stack',
	ownPackages: ['@test/'],
	syncPr: {
		title: 'chore(stack): canon {version}',
		body: 'Canon {version} applied.\n{files}',
		closeComment: 'Superseded by {url} ({version}).',
		upToDateComment: 'Canon {version} is already in {base}.',
	},
	groups: ['peers', 'repo-rules', 'guardrails'],
	deprecatedGroups: { renovate: "Renovate is the canon's dependency bot for every profile." },
	rules: MIRROR_RULES,
};

// Параметры каждого правила движка для тестов: зеркало канона владельца; отдельная константа — место для
// следующего правила, которое канон владельца ещё не включил.
export const TEST_RULES: Required<RuleSettings> = {
	...MIRROR_RULES,
};

// Выборка из TEST_RULES: только названные правила / все, кроме названных.
export function rulesOnly(...names: RuleName[]): RuleSettings {
	return Object.fromEntries(
		RULE_NAMES.filter((n) => names.includes(n)).map((n) => [n, TEST_RULES[n]]),
	);
}
export function rulesWithout(...names: RuleName[]): RuleSettings {
	return rulesOnly(...RULE_NAMES.filter((n) => !names.includes(n)));
}

// Настройки без правил и групп, которым нужны пины: такой канон законен и без записи .prototools.
export function pinFree(settings: CanonSettings): CanonSettings {
	return {
		...settings,
		rules: Object.fromEntries(
			Object.entries(settings.rules).filter(([name]) => RULE_PINS[name as RuleName] === null),
		),
		groups: settings.groups.filter((g) => GROUP_PINS[g] === null),
	};
}

// Чужой канон: доказывает, что настройки действуют.
export const ACME_SETTINGS: CanonSettings = {
	profiles: ['web', 'chain'],
	configFile: '.acme.jsonc',
	command: 'acme',
	ownPackages: ['@acme/', 'acme-engine'],
	syncPr: {
		title: 'chore: acme canon {version}',
		body: 'Canon {version} applied.\n{files}',
		closeComment: 'Superseded by {url} ({version}).',
		upToDateComment: 'Canon {version} is already in {base}.',
	},
	groups: ['repo-rules'],
	deprecatedGroups: {},
	rules: {
		'inline-version': {},
		'dependabot-config': {},
		'moon-v1-toolchain': {},
		'moon-default-branch': { branch: 'trunk', reason: 'the branch acme CI runs on' },
		// Правила, на которых тесты проверяют, что тексты и имена идут из настроек чужого канона.
		'release-age-exclude': {},
		'canon-not-extended': { seeds: ACME_SEEDS },
	},
};

// Чужой канон с пресетом Renovate: acme по умолчанию его не включает.
export const ACME_WITH_PRESET: CanonSettings = {
	...ACME_SETTINGS,
	rules: {
		...ACME_SETTINGS.rules,
		'renovate-preset': { preset: 'github>acme/canon//renovate/canon.json5#v3' },
	},
};

export const ACME_MANIFEST: StackManifest = {
	name: '@acme/canon',
	version: '3.0.0',
	dependencies: { '@acme/utils': '3.0.0', 'left-pad': '^1.3.0' },
};

// package.json пакетов канона для тестов: команда в bin совпадает с `command` настроек.
export const TEST_PACKAGE_JSON = {
	name: '@test/stack',
	version: '0.0.0',
	bin: { stack: 'src/cli.mjs' },
};

export const ACME_PACKAGE_JSON = {
	name: '@acme/canon',
	version: '3.0.0',
	bin: { acme: 'src/cli.mjs' },
	dependencies: { ...ACME_MANIFEST.dependencies, 'acme-engine': '3.0.0' },
};

// Файлы канона acme: записи манифеста с содержимым. .prototools нет, пинов канон не даёт.
export const ACME_FILES: CanonSource['entries'] = [
	{
		src: 'files/editorconfig',
		dest: '.editorconfig',
		appliesTo: ['web', 'chain'],
		content: 'root = true\n\n[*]\nindent_style = tab\n',
	},
	{
		src: 'files/oxlintrc.json',
		dest: '.oxlintrc.json',
		appliesTo: ['web'],
		strategy: 'create-if-absent',
		content: '{ "extends": ["./node_modules/@acme/lint/web.jsonc"] }\n',
	},
];

export function testSource(over: Partial<CanonSource> = {}): CanonSource {
	return {
		settings: TEST_SETTINGS,
		entries: [
			{
				src: 'files/prototools',
				dest: '.prototools',
				appliesTo: ['app', 'sol', 'ops'],
				content: 'node = "25.4.1"\npnpm = "10.99.0"\n',
			},
		],
		catalogs: { dev: {} },
		groups: { files: [], catalogs: [] },
		manifest: { name: '@test/stack', version: '0.0.0' },
		...over,
	};
}

// Чужой канон целиком: настройки и манифест acme, записи ACME_FILES. .prototools у него нет, пинов он не даёт.
export function acmeSource(over: Partial<CanonSource> = {}): CanonSource {
	return {
		settings: ACME_SETTINGS,
		entries: ACME_FILES,
		catalogs: { dev: {} },
		groups: { files: [], catalogs: [] },
		manifest: ACME_MANIFEST,
		...over,
	};
}

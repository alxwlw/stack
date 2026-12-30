// Renovate of this repository itself: own dependencies, toolchain pins and the same pins in the canon repository template.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

import { describe, expect, test } from 'bun:test';
import JSON5 from 'json5';

import { parsePins } from '../packages/engine/src/canon.ts';
import { PROTO_GUARDRAIL_TOOLS } from '../packages/engine/src/guardrails-port.ts';
import {
	PATHSPEC_VERSION,
	PYYAML_VERSION,
	YAMLLINT_VERSION,
} from '../packages/engine/src/guardrails-yamllint.ts';

const ROOT = join(import.meta.dir, '..');
const AUTOMERGE_PRESET = 'github>alxwlw/canon//renovate/automerge.json5#v1';
const TOOLCHAIN_GROUP = 'toolchain pins';

type Manager = {
	customType?: string;
	managerFilePatterns?: string[];
	matchStrings?: string[];
	depNameTemplate?: string;
	datasourceTemplate?: string;
	packageNameTemplate?: string;
	extractVersionTemplate?: string;
};
type Rule = {
	groupName?: string;
	matchFileNames?: string[];
	matchPackageNames?: string[];
	enabled?: boolean;
	allowedVersions?: string;
	minimumReleaseAgeBehaviour?: string;
};

const own = JSON5.parse(readFileSync(join(ROOT, 'renovate.json5'), 'utf8')) as {
	extends?: string[];
	osvVulnerabilityAlerts?: unknown;
	ignorePaths?: string[];
	ignoreDeps?: string[];
	proto?: { managerFilePatterns?: string[] };
	'github-actions'?: { managerFilePatterns?: string[] };
	customManagers?: Manager[];
	packageRules?: Rule[];
};
const rules = own.packageRules ?? [];
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

// Renovate joins the match* of a rule with AND and subtracts exclude*: an extra condition would narrow the rule.
const conditions = (rule: Rule | undefined) =>
	Object.keys(rule ?? {}).filter((k) => /^(match|exclude)/.test(k));

// A Renovate pattern of the form '/regex/' is checked to hit an existing file (catches a rename).
function hits(pattern: string, file: string): boolean {
	const m = /^\/(.*)\/$/.exec(pattern);
	expect(m).not.toBeNull();
	return new RegExp(m?.[1] ?? '').test(file) && existsSync(join(ROOT, file));
}

const toolchain = () => rules.find((r) => r.groupName === TOOLCHAIN_GROUP);
const grouped = (f: string) =>
	(toolchain()?.matchFileNames ?? []).some((g) => new Bun.Glob(g).match(f));

test('extends: config:recommended and the canon automerge, the canon preset is not included', () => {
	expect(own.extends).toStrictEqual(['config:recommended', AUTOMERGE_PRESET]);
});

test('vulnerabilities come from OSV', () => {
	expect(own.osvVulnerabilityAlerts).toBe(true);
});

test('ignorePaths: only node_modules', () => {
	expect(own.ignorePaths).toStrictEqual(['**/node_modules/**']);
});

test('own packages and references to itself and to the canon are disabled by one rule', () => {
	const off = rules.filter((r) => r.enabled === false);
	expect(off).toHaveLength(1);
	// The exact list: a '!name' in it would cancel the disabling.
	expect(off[0]?.matchPackageNames).toStrictEqual([
		'@alxwlw/stack-engine',
		'@alxwlw/repo-rules',
		'alxwlw/stack',
		'alxwlw/canon',
	]);
	expect(conditions(off[0])).toStrictEqual(['matchPackageNames']);
});

// The lint and tsconfig presets come from the registry at an exact version: the bot bumps them.
test.each(['@alxwlw/oxlint-config', '@alxwlw/tsconfig'])('%s is not disabled', (name) => {
	const disabling = rules.filter(
		(r) =>
			r.enabled === false && (r.matchPackageNames ?? []).some((p) => new Bun.Glob(p).match(name)),
	);
	expect(disabling).toStrictEqual([]);
	expect(own.ignoreDeps).toBeUndefined();
});

test('the toolchain pins group: exactly the root and template files, all present', () => {
	const files = [
		'.prototools',
		'pnpm-workspace.yaml',
		'package.json',
		'packages/engine/package.json',
		'packages/engine/src/guardrails-yamllint.ts',
		'packages/engine/template/common/_prototools',
		'packages/engine/template/common/package.json',
		'packages/engine/template/common/packages/canon/canon/catalogs.json',
		'packages/engine/template/common/packages/canon/canon/files/prototools',
	];
	expect(toolchain()?.matchFileNames).toStrictEqual(files);
	for (const f of files) expect(existsSync(join(ROOT, f))).toBe(true);
	expect(conditions(toolchain())).toStrictEqual(['matchFileNames']);
});

// The pins of the canon repository template equal the pins of this repository (tests/template.test.ts), so they move with them
// in one branch. A directory walk finds the files with pins: a new one is checked automatically.
describe('pins of the canon repository template', () => {
	const DIR = 'packages/engine/template';
	const files = readdirSync(join(ROOT, DIR), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(ROOT, join(e.parentPath, e.name)));
	const withPin = (pin: RegExp) => files.filter((f) => pin.test(read(f))).toSorted();
	const seenBy = (patterns: string[] | undefined, f: string) =>
		(patterns ?? []).some((p) => hits(p, f));

	test('tool versions: the proto manager, the toolchain pins group', () => {
		const found = withPin(/^\w+ = "\d/m);
		expect(found).toHaveLength(2);
		for (const f of found) {
			expect({
				f,
				seen: seenBy(own.proto?.managerFilePatterns, f),
				grouped: grouped(f),
			}).toStrictEqual({ f, seen: true, grouped: true });
		}
	});

	test('packageManager: the npm manager sees package.json itself, the toolchain pins group', () => {
		const found = withPin(/"packageManager": "\w+@\d/);
		expect(found).toHaveLength(1);
		for (const f of found) {
			expect({ f, name: basename(f), grouped: grouped(f) }).toStrictEqual({
				f,
				name: 'package.json',
				grouped: true,
			});
		}
	});

	// Renovate knows no catalogs.json: a regex manager reads it, and the group moves it with the root catalog.
	test('the oxlint of the catalog: a regex manager reads it, one branch with the root catalog', () => {
		const file = `${DIR}/common/packages/canon/canon/catalogs.json`;
		const found = (own.customManagers ?? []).filter((c) => c.depNameTemplate === 'oxlint');
		expect(found).toHaveLength(1);
		const [manager] = found;
		expect([manager?.customType, manager?.datasourceTemplate]).toStrictEqual(['regex', 'npm']);
		expect(seenBy(manager?.managerFilePatterns, file)).toBe(true);
		const values = (manager?.matchStrings ?? [])
			.flatMap((m) => [...read(file).matchAll(new RegExp(m, 'g'))])
			.map((m) => m.groups?.currentValue);
		const pin = /^ {4}oxlint: (\S+)$/m.exec(read('pnpm-workspace.yaml'))?.[1];
		expect(pin).toBeDefined();
		expect(values).toStrictEqual([pin]);
		expect([grouped('pnpm-workspace.yaml'), grouped(file)]).toStrictEqual([true, true]);
	});

	// A group of its own for the template would split an action across two branches, both red: the test keeps the versions equal.
	test('third-party actions: the github-actions manager, without a group, as in .github/workflows', () => {
		const found = withPin(/uses: (?!alxwlw\/stack\/|\.\/)\S+@/);
		expect(found.length).toBeGreaterThan(0);
		for (const f of found) {
			expect({
				f,
				seen: seenBy(own['github-actions']?.managerFilePatterns, f),
				grouped: grouped(f),
			}).toStrictEqual({ f, seen: true, grouped: grouped('.github/workflows/ci.yml') });
		}
	});
});

// The tool versions of the guardrails group are moved by its own customManagers: the proto manager skips tools from
// [plugins] (unsupported-datasource). File texts are read from disk, expected values come from parsePins and the constant.
describe('versions of the guardrails tools', () => {
	const managers = (own.customManagers ?? []).filter((c) => c.customType === 'regex');
	// Renovate reads '/regex/' as RE2; the named groups and classes used here are common with JS.
	const valuesIn = (c: Manager | undefined, f: string) =>
		(c?.matchStrings ?? [])
			.flatMap((m) => [...read(f).matchAll(new RegExp(m, 'g'))])
			.map((m) => m.groups?.currentValue);
	const covers = (c: Manager | undefined, f: string) =>
		(c?.managerFilePatterns ?? []).some((p) => hits(p, f));
	const only = (name: string) => {
		const found = managers.filter((c) => c.depNameTemplate === name);
		expect(found).toHaveLength(1);
		return found[0];
	};

	test.each(PROTO_GUARDRAIL_TOOLS)(
		'the %s pin: one regex entry, github-releases, the pin from .prototools',
		(tool) => {
			const c = only(tool);
			expect(c?.datasourceTemplate).toBe('github-releases');
			const plugin = read(`.moon/proto-plugins/${tool}.toml`);
			const gitUrl = /^git-url\s*=\s*"https:\/\/github\.com\/([^"]+)"/m.exec(plugin)?.[1];
			expect(gitUrl).toBeDefined();
			expect(c?.packageNameTemplate).toBe(gitUrl);
			expect(covers(c, '.prototools')).toBe(true);
			const pin = parsePins(read('.prototools'))[tool];
			expect(pin).toBeDefined();
			// Anchors are required: without them the version is cut out of the middle of another tag.
			expect(c?.extractVersionTemplate).toMatch(/^\^v\(\?<version>.+\)\$$/);
			const tag = new RegExp(c?.extractVersionTemplate ?? '(?!)').exec(`v${pin}`);
			expect(tag?.groups?.version).toBe(pin);
			expect(valuesIn(c, '.prototools')).toStrictEqual([pin]);
		},
	);

	test.each([
		['yamllint', YAMLLINT_VERSION],
		['pyyaml', PYYAML_VERSION],
		['pathspec', PATHSPEC_VERSION],
	])('%s: one pypi entry, an engine constant', (name, version) => {
		const c = only(name);
		const file = 'packages/engine/src/guardrails-yamllint.ts';
		expect(c?.datasourceTemplate).toBe('pypi');
		expect(covers(c, file)).toBe(true);
		expect(valuesIn(c, file)).toStrictEqual([version]);
	});
});

test('typescript is not bumped to nightly builds', () => {
	const rule = rules.find(
		(r) => JSON.stringify(r.matchPackageNames) === JSON.stringify(['typescript']),
	);
	expect(rule?.allowedVersions).toBeDefined();
	// allowedVersions of the form '!/regex/': a version that matches the regex is rejected.
	const m = /^!\/(.*)\/$/.exec(rule?.allowedVersions ?? '');
	expect(m).not.toBeNull();
	const night = new RegExp(m?.[1] ?? '');
	expect(night.test('7.1.0-dev.20261104.1')).toBe(true);
	for (const v of ['7.1.0-beta', '7.1.0-rc', '7.1.0', '7.1.1']) expect(night.test(v)).toBe(false);
});

// A Renovate major is a tag of the ghcr.io/renovatebot/renovate image (the renovate-version input). ghcr.io gives no release time,
// and with minimumReleaseAge without timestamp-optional the update stays pending forever: no PR for the new major is opened.
test('a Renovate major does not get stuck without a release time', () => {
	const image = 'ghcr.io/renovatebot/renovate';
	// The image is the default of the action: the rule is needed while renovate.yml sets the version for this action.
	expect(read('.github/workflows/renovate.yml')).toMatch(
		/uses: renovatebot\/github-action@\S+\n {8}with:\n(?: {10}.*\n)*? {10}renovate-version: /,
	);
	const idx = rules.findLastIndex((r) => r.matchPackageNames?.includes(image));
	const rule = rules[idx];
	expect(rule?.minimumReleaseAgeBehaviour).toBe('timestamp-optional');
	// The exact list and no other match*/exclude*: an extra condition or a '!' would narrow the rule.
	expect(rule?.matchPackageNames).toStrictEqual([image]);
	expect(conditions(rule)).toStrictEqual(['matchPackageNames']);
	// No later rule brings back a required release time.
	expect(rules.slice(idx + 1).some((r) => r.minimumReleaseAgeBehaviour !== undefined)).toBe(false);
});

// A renamed or removed file would leave a pattern without a target, and the bot would silently stop moving the version.
describe('the file patterns name what exists in the repository', () => {
	const tracked = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: ROOT })
		.stdout.toString()
		.split('\0')
		.filter((f) => f !== '');
	const patterns = [
		...(own.proto?.managerFilePatterns ?? []),
		...(own['github-actions']?.managerFilePatterns ?? []),
		...(own.customManagers ?? []).flatMap((c) => c.managerFilePatterns ?? []),
	];
	const names = rules.flatMap((r) => r.matchFileNames ?? []);

	test.each(patterns)('managerFilePatterns %s', (pattern) => {
		expect(tracked.filter((f) => hits(pattern, f))).not.toStrictEqual([]);
	});

	test.each(names)('matchFileNames %s', (name) => {
		expect(tracked.filter((f) => new Bun.Glob(name).match(f))).not.toStrictEqual([]);
	});
});

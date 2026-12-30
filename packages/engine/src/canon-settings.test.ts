import { expect, test } from 'bun:test';

import { canonFor, readCanonSource } from './canon.ts';
import { checkSettings, syncPrText } from './canon-settings.ts';
import { StackConfigError } from './config.ts';
import { repoDir } from './testkit.ts';
import { ACME_PACKAGE_JSON, ACME_SETTINGS, TEST_SETTINGS, testSource } from './testkit-sources.ts';

const valid = (): Record<string, unknown> => ({ ...structuredClone(ACME_SETTINGS) });
// The manifest writes .oxlintrc.json: a seed of the foreign canon names it, and without the entry the settings are not read.
const dirWith = (settings: string | null): string =>
	repoDir({
		'manifest.json':
			'{ "files": [{ "src": "files/o", "dest": ".oxlintrc.json", "appliesTo": ["web"] }] }',
		'files/o': '{}',
		'catalogs.json': '{ "dev": {} }',
		...(settings === null ? {} : { 'settings.json': settings }),
	});

test('checkSettings returns valid settings as they are', () => {
	expect(checkSettings(valid())).toStrictEqual(ACME_SETTINGS);
});

test.each([
	['profiles', []],
	['profiles', ['web', 'web']],
	['profiles', ['web', '']],
	['profiles', 'web'],
	['profiles', [7]],
	['configFile', ''],
	['configFile', '../x.jsonc'],
	['configFile', 'a/b.jsonc'],
	['configFile', 'a\\b.jsonc'],
	['configFile', '..'],
	['configFile', '.'],
	['configFile', 7],
	['command', ''],
	['command', 'my stack'],
	['command', null],
	['ownPackages', '@acme/'],
	['ownPackages', ['@acme']],
	['ownPackages', ['']],
	['ownPackages', ['@acme/x/']],
	['syncPr', 'text'],
	['syncPr', null],
])('%s = %j is a canon package error with the key name', (key, value) => {
	expect(() => checkSettings({ ...valid(), [key]: value })).toThrow(`canon settings: "${key}"`);
});

test.each(['a.lock', 'Acme', 'my stack', '1acme', 'a--b', 'toString'])(
	'command %j is not a command name',
	(command) => {
		expect(() => checkSettings({ ...valid(), command })).toThrow(
			new Error(
				`canon settings: "command" must be lower-case letters, digits and single hyphens, starting with a letter: ${JSON.stringify(command)}`,
			),
		);
	},
);

test('command: an empty string keeps the message of a non-empty string', () => {
	expect(() => checkSettings({ ...valid(), command: '' })).toThrow(
		new Error('canon settings: "command" must be a non-empty string'),
	);
});

test.each([
	'profiles',
	'configFile',
	'command',
	'ownPackages',
	'syncPr',
	'groups',
	'deprecatedGroups',
	'rules',
])('a missing key %s gives the same error', (key) => {
	const raw = Object.fromEntries(Object.entries(valid()).filter(([k]) => k !== key));
	expect(() => checkSettings(raw)).toThrow(`canon settings: "${key}"`);
});

test.each(['title', 'body', 'closeComment', 'upToDateComment'])(
	'syncPr.%s: not a string, empty, missing key',
	(key) => {
		for (const bad of [7, '', undefined]) {
			const syncPr = { ...ACME_SETTINGS.syncPr, [key]: bad };
			expect(() => checkSettings({ ...valid(), syncPr })).toThrow(
				`canon settings: "syncPr.${key}"`,
			);
		}
	},
);

test('an extra key is named', () => {
	expect(() => checkSettings({ ...valid(), profile: ['web'] })).toThrow(
		'canon settings: unknown key "profile"',
	);
	const syncPr = { ...ACME_SETTINGS.syncPr, tittle: 'x' };
	expect(() => checkSettings({ ...valid(), syncPr })).toThrow(
		'canon settings: "syncPr" has unknown key "tittle"',
	);
});

test.each([[[]], [null], ['x']])('settings %j are not an object', (raw) => {
	expect(() => checkSettings(raw)).toThrow('canon settings: must be an object');
});

test('a typo in a placeholder is an error with the key and name, so is a placeholder of another template', () => {
	const body = { ...ACME_SETTINGS.syncPr, body: 'Canon {verison}\n{files}' };
	expect(() => checkSettings({ ...valid(), syncPr: body })).toThrow(
		'canon settings: "syncPr.body" has unknown placeholder {verison}, expected one of: {version}, {files}',
	);
	const title = { ...ACME_SETTINGS.syncPr, title: 'canon {url}' };
	expect(() => checkSettings({ ...valid(), syncPr: title })).toThrow(
		'"syncPr.title" has unknown placeholder {url}',
	);
	const upToDate = { ...ACME_SETTINGS.syncPr, upToDateComment: 'Canon {version} is in {url}' };
	expect(() => checkSettings({ ...valid(), syncPr: upToDate })).toThrow(
		'"syncPr.upToDateComment" has unknown placeholder {url}',
	);
});

test('an empty pattern list and curly braces without a placeholder name are valid', () => {
	const syncPr = { ...ACME_SETTINGS.syncPr, title: 'canon {} {1} { version }' };
	expect(checkSettings({ ...valid(), ownPackages: [], syncPr }).ownPackages).toStrictEqual([]);
});

test('syncPrText substitutes the values of its template, a repeated placeholder every time', () => {
	const t = ACME_SETTINGS.syncPr;
	expect(syncPrText(t, 'title', { version: '1.2.3' })).toBe('chore: acme canon 1.2.3');
	expect(syncPrText(t, 'closeComment', { version: '1.2.3', url: 'https://x/pull/9' })).toBe(
		'Superseded by https://x/pull/9 (1.2.3).',
	);
	expect(syncPrText({ ...t, title: 'v{version}, {version}' }, 'title', { version: '2' })).toBe(
		'v2, 2',
	);
});

test('substitution is a single pass: inserted text is not parsed again', () => {
	const t = { ...ACME_SETTINGS.syncPr, body: '{files}|{version}' };
	expect(syncPrText(t, 'body', { version: '9', files: '- {version}/$&.txt\n' })).toBe(
		'- {version}/$&.txt\n|9',
	);
	expect(syncPrText(t, 'body', { files: '- {version}\n', version: '9' })).toBe('- {version}\n|9');
});

test('readCanonSource returns the directory settings, canonFor carries them into Canon', () => {
	expect(
		readCanonSource({
			dir: dirWith(JSON.stringify(ACME_SETTINGS)),
			manifest: ACME_PACKAGE_JSON,
		}).settings,
	).toStrictEqual(ACME_SETTINGS);
	expect(canonFor(testSource(), { profile: 'app', with: [], exceptions: [] }).settings).toBe(
		TEST_SETTINGS,
	);
});

test('a missing or non-JSON settings.json: the error names the file', () => {
	expect(() => readCanonSource({ dir: dirWith(null), manifest: ACME_PACKAGE_JSON })).toThrow(
		/settings\.json/,
	);
	expect(() => readCanonSource({ dir: dirWith('{ nope'), manifest: ACME_PACKAGE_JSON })).toThrow(
		'canon settings: settings.json does not parse as JSON',
	);
});

test('a settings violation is a package error, not a StackConfigError', () => {
	let caught: unknown;
	try {
		readCanonSource({ dir: dirWith('{}'), manifest: ACME_PACKAGE_JSON });
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(Error);
	expect(caught).not.toBeInstanceOf(StackConfigError);
});

test('checkSettings passes the offered groups into the deprecated groups check', () => {
	const raw = { ...valid(), groups: ['repo-rules'], deprecatedGroups: { 'repo-rules': 'x' } };
	expect(() => checkSettings(raw)).toThrow(
		'canon settings: "deprecatedGroups" names "repo-rules", which the canon also offers',
	);
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { Canon } from './canon.ts';
import { checkRepo, syncRepo } from './check.ts';
import { planRenovateMoves, stringLiterals } from './renovate-moves.ts';
import { canonRepoFiles, repoDir, testCanon, testRepo } from './testkit.ts';
import { TEST_SETTINGS } from './testkit-sources.ts';

const at = (repo: string, name: string, ref = '#v1'): string =>
	`github>acme/${repo}//renovate/${name}.json5${ref}`;
const PRESET = at('canon', 'canon');
const MOVED = {
	[at('old', 'canon')]: PRESET,
	[at('old', 'automerge')]: at('canon', 'automerge'),
	[at('old', 'night')]: at('canon', 'night'),
};

const movedCanon = (over: Partial<Canon> = {}): Canon =>
	testCanon({
		settings: {
			...TEST_SETTINGS,
			rules: { ...TEST_SETTINGS.rules, 'renovate-preset': { preset: PRESET, moved: MOVED } },
		},
		...over,
	});

// A repository on disk in line with the canon, with the test's single Renovate config.
function consumer(canon: Canon, path: string, text: string): string {
	const files = Object.fromEntries(canonRepoFiles(canon));
	delete files['renovate.json5'];
	return repoDir({ ...files, [path]: text });
}

// The whole round: sync, then a second sync and check. Returns the text of the config after the first sync.
function synced(path: string, text: string, canon = movedCanon()) {
	const dir = consumer(canon, path, text);
	const applied = syncRepo(dir, canon, []).applied.map((d) => d.code);
	const after = readFileSync(join(dir, path), 'utf8');
	const again = syncRepo(dir, canon, []).applied;
	expect(again).toStrictEqual([]);
	expect(readFileSync(join(dir, path), 'utf8')).toBe(after);
	const left = checkRepo(dir, canon, []).findings.map((f) => [f.code, f.message]);
	return { applied, after, left };
}

const json5Config = (
	canon: string,
	automerge: string,
	night: string,
) => `// formerly (né): ${at('old', 'canon')}
{
    /* and, naïvely, '${at('old', 'automerge')}' */
  extends: [
    'config:recommended',
    '${canon}',
    '${automerge}', // '${at('old', 'night')}'
    '${night}',
  ],
}
`;

test('sync: only the strings change in renovate.json5; comments, indentation and quotes stay', () => {
	const r = synced(
		'renovate.json5',
		json5Config(at('old', 'canon'), at('old', 'automerge'), at('old', 'night')),
	);
	expect(r.applied).toStrictEqual(['renovate-preset']);
	expect(r.after).toBe(json5Config(PRESET, at('canon', 'automerge'), at('canon', 'night')));
	expect(r.left).toStrictEqual([]);
});

const jsonConfig = (canon: string, automerge: string) =>
	`{\n\t"extends": [\n\t\t"config:recommended",\n\t\t"${canon}",\n\t\t"${automerge}"\n\t]\n}\n`;

test('sync: renovate.json in double quotes with tabs', () => {
	const r = synced('renovate.json', jsonConfig(at('old', 'canon'), at('old', 'automerge')));
	expect(r.after).toBe(jsonConfig(PRESET, at('canon', 'automerge')));
	expect(r.left).toStrictEqual([]);
});

const nested = (night: string) =>
	`{ extends: ['${PRESET}'], packageRules: [{ matchDepNames: ['a'], extends: ['${night}'] }] }\n`;

test('sync: a former address only in packageRules[].extends is replaced too', () => {
	const r = synced('renovate.json5', nested(at('old', 'night')));
	expect(r.applied).toStrictEqual(['renovate-preset']);
	expect(r.after).toBe(nested(at('canon', 'night')));
	expect(r.left).toStrictEqual([]);
});

test('sync: a former address next to the new one is replaced, the duplicate stays', () => {
	const r = synced('renovate.json5', `{ extends: ['${at('old', 'canon')}', '${PRESET}'] }\n`);
	expect(r.after).toBe(`{ extends: ['${PRESET}', '${PRESET}'] }\n`);
	expect(r.left).toStrictEqual([]);
});

const mustInclude: string[] = [
	'renovate-preset',
	`"extends" must include "${PRESET}" — without the canon preset the bot fights stack sync`,
];

test.each([
	['another tag', `'${at('old', 'canon', '#v0')}'`],
	['without a tag', `'${at('old', 'canon', '')}'`],
	['part of a longer string', `'see ${at('old', 'canon')}'`],
	['escaping', `"${at('old', 'canon').replace('/', '\\/')}"`],
])('sync: %s leaves the config alone, the "must include" finding stays', (_name, literal) => {
	const text = `{ extends: [${literal}] }\n`;
	const r = synced('renovate.json5', text);
	expect(r.applied).toStrictEqual([]);
	expect(r.after).toBe(text);
	expect(r.left).toStrictEqual([mustInclude]);
});

// The address is looked up among the map's own keys: a name from an object's prototype is not a former address.
test('sync: the strings "constructor" and "toString" are left alone', () => {
	const text = `{ extends: ['${PRESET}'], labels: ['constructor', 'toString'] }\n`;
	const r = synced('renovate.json5', text);
	expect(r.applied).toStrictEqual([]);
	expect(r.after).toBe(text);
	expect(r.left).toStrictEqual([]);
});

test('sync: a former address is replaced, but the canon preset is not among the new ones either: "must include" stays', () => {
	const r = synced('renovate.json5', `{ extends: ['${at('old', 'night')}'] }\n`);
	expect(r.after).toBe(`{ extends: ['${at('canon', 'night')}'] }\n`);
	expect(r.left).toStrictEqual([mustInclude]);
});

test('sync: broken JSON5 with a former address gets no edit, one unreadable-file', () => {
	const text = `{ extends: ['${at('old', 'canon')}' \n`;
	const r = synced('renovate.json5', text);
	expect(r.applied).toStrictEqual([]);
	expect(r.after).toBe(text);
	expect(r.left.map(([code]) => code)).toStrictEqual(['unreadable-file']);
});

test('sync: without moved a former address is not rewritten', () => {
	const canon = testCanon({
		settings: {
			...TEST_SETTINGS,
			rules: { ...TEST_SETTINGS.rules, 'renovate-preset': { preset: PRESET } },
		},
	});
	const text = `{ extends: ['${at('old', 'canon')}'] }\n`;
	const r = synced('renovate.json5', text, canon);
	expect(r.after).toBe(text);
	expect(r.left).toStrictEqual([mustInclude]);
});

const seedOf = (strategy: 'create-if-absent' | 'verbatim') => ({
	dest: 'renovate.json5',
	strategy,
	content: `{ extends: ['${PRESET}'] }\n`,
});

test('sync: a config from a seeded canon file is rewritten string by string, not as a whole', () => {
	const canon = movedCanon({ files: [seedOf('create-if-absent')] });
	const r = synced(
		'renovate.json5',
		`{ extends: ['${at('old', 'canon')}'], labels: ['x'] }\n`,
		canon,
	);
	expect(r.applied).toStrictEqual(['renovate-preset']);
	expect(r.after).toBe(`{ extends: ['${PRESET}'], labels: ['x'] }\n`);
});

test('sync: a config the canon writes as a whole gets no string edits', () => {
	const canon = movedCanon({ files: [seedOf('verbatim')] });
	const text = `{ extends: ['${at('old', 'canon')}'] }\n`;
	const r = synced('renovate.json5', text, canon);
	expect(r.applied).toStrictEqual(['file-drift']);
	expect(r.after).toBe(`{ extends: ['${PRESET}'] }\n`);
	expect(r.left).toStrictEqual([]);
});

test('a whole canon config with a former address inside gives the "must include" finding, not silence', () => {
	const content = `{ extends: ['${at('old', 'canon')}'] }\n`;
	const canon = movedCanon({ files: [{ dest: 'renovate.json5', content }] });
	const files = Object.fromEntries(canonRepoFiles(canon));
	const dir = repoDir(files);
	expect(checkRepo(dir, canon, []).findings.map((f) => [f.code, f.message])).toStrictEqual([
		mustInclude,
	]);
});

test('check: a repository without a Renovate config has nothing to plan', () => {
	const canon = movedCanon();
	const files = Object.fromEntries(canonRepoFiles(canon));
	delete files['renovate.json5'];
	const findings = checkRepo(repoDir(files), canon, []).findings;
	expect(findings.map((f) => [f.code, f.target, 'change' in f])).toStrictEqual([
		['renovate-preset', 'renovate.json5', false],
	]);
});

test('planRenovateMoves: no former addresses in the config means no plan, an empty list', () => {
	const repo = testRepo(movedCanon(), { 'renovate.json5': `{ extends: ['${PRESET}'] }\n` });
	expect(planRenovateMoves(repo, MOVED)).toStrictEqual([]);
});

const raws = (text: string) => stringLiterals(text).map((l) => l.raw);

test('stringLiterals: the positions are inside the quotes', () => {
	expect(stringLiterals(`["ab", 'c', '']`)).toStrictEqual([
		{ start: 2, end: 4, raw: 'ab' },
		{ start: 8, end: 9, raw: 'c' },
		{ start: 13, end: 13, raw: '' },
	]);
});

test.each([
	['quotes of the other kind', `"it's" 'say "x"' 'z'`, ["it's", 'say "x"', 'z']],
	['an escaped quote and backslash', `'a\\'b' "c\\\\" 'd'`, ["a\\'b", 'c\\\\', 'd']],
	['// and /* inside a string', `"h://x" "/*y" 'z'`, ['h://x', '/*y', 'z']],
	['comments', `// 'no'\n'yes' /* "no"\n'no' */ "also"`, ['yes', 'also']],
	['a line comment ends at \\r', `// 'no'\r'yes'`, ['yes']],
	['a line comment ends at U+2028', `// 'no'\u2028'yes'`, ['yes']],
	['a line comment ends at U+2029', `// 'no'\u2029'yes'`, ['yes']],
	['a comment right after a string', `'a'// 'no'\n'b'`, ['a', 'b']],
	['an empty block comment', `/**/ 'a'`, ['a']],
	['a line comment up to the end of the text', `'a' // 'no'`, ['a']],
	['an unclosed block comment', `'a' /* 'no'`, ['a']],
	['/*/ does not close itself', `/*/ 'no' */ 'a'`, ['a']],
	['an unclosed string', `'a' 'open`, ['a']],
	['a backslash at the end of the text', `'a' "open\\`, ['a']],
	['a lone backslash or slash outside a string', `/ 'a' /`, ['a']],
	['a line continuation by a backslash', `'a\\\nb' 'c'`, ['a\\\nb', 'c']],
	['a CRLF continuation by a backslash', `'a\\\r\nb' 'c'`, ['a\\\r\nb', 'c']],
])('stringLiterals: %s', (_name, text, expected) => {
	expect(raws(text)).toStrictEqual(expected);
});

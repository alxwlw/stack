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

// Репозиторий на диске, согласованный с каноном, с одним конфигом Renovate теста.
function consumer(canon: Canon, path: string, text: string): string {
	const files = Object.fromEntries(canonRepoFiles(canon));
	delete files['renovate.json5'];
	return repoDir({ ...files, [path]: text });
}

// Весь круг: sync, затем второй sync и check. Возвращает текст конфига после первого sync.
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
) => `// было: ${at('old', 'canon')}
{
  /* и '${at('old', 'automerge')}' */
  extends: [
    'config:recommended',
    '${canon}',
    '${automerge}', // '${at('old', 'night')}'
    '${night}',
  ],
}
`;

test('sync: в renovate.json5 меняются только строки; комментарии, отступы и кавычки прежние', () => {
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

test('sync: renovate.json в двойных кавычках с табами', () => {
	const r = synced('renovate.json', jsonConfig(at('old', 'canon'), at('old', 'automerge')));
	expect(r.after).toBe(jsonConfig(PRESET, at('canon', 'automerge')));
	expect(r.left).toStrictEqual([]);
});

const nested = (night: string) =>
	`{ extends: ['${PRESET}'], packageRules: [{ matchDepNames: ['a'], extends: ['${night}'] }] }\n`;

test('sync: прежний адрес только в packageRules[].extends тоже заменён', () => {
	const r = synced('renovate.json5', nested(at('old', 'night')));
	expect(r.applied).toStrictEqual(['renovate-preset']);
	expect(r.after).toBe(nested(at('canon', 'night')));
	expect(r.left).toStrictEqual([]);
});

test('sync: прежний адрес рядом с новым заменён, дубль остаётся', () => {
	const r = synced('renovate.json5', `{ extends: ['${at('old', 'canon')}', '${PRESET}'] }\n`);
	expect(r.after).toBe(`{ extends: ['${PRESET}', '${PRESET}'] }\n`);
	expect(r.left).toStrictEqual([]);
});

const mustInclude: string[] = [
	'renovate-preset',
	`"extends" must include "${PRESET}" — without the canon preset the bot fights stack sync`,
];

test.each([
	['другой тег', `'${at('old', 'canon', '#v0')}'`],
	['без тега', `'${at('old', 'canon', '')}'`],
	['часть длинной строки', `'see ${at('old', 'canon')}'`],
	['экранирование', `"${at('old', 'canon').replace('/', '\\/')}"`],
])('sync: %s — конфиг не тронут, находка "must include" прежняя', (_name, literal) => {
	const text = `{ extends: [${literal}] }\n`;
	const r = synced('renovate.json5', text);
	expect(r.applied).toStrictEqual([]);
	expect(r.after).toBe(text);
	expect(r.left).toStrictEqual([mustInclude]);
});

// Адрес ищется среди своих ключей карты: имя из прототипа объекта — не прежний адрес.
test('sync: строки "constructor" и "toString" не трогаются', () => {
	const text = `{ extends: ['${PRESET}'], labels: ['constructor', 'toString'] }\n`;
	const r = synced('renovate.json5', text);
	expect(r.applied).toStrictEqual([]);
	expect(r.after).toBe(text);
	expect(r.left).toStrictEqual([]);
});

test('sync: прежний адрес заменён, а пресета канона нет и среди новых — остаётся "must include"', () => {
	const r = synced('renovate.json5', `{ extends: ['${at('old', 'night')}'] }\n`);
	expect(r.after).toBe(`{ extends: ['${at('canon', 'night')}'] }\n`);
	expect(r.left).toStrictEqual([mustInclude]);
});

test('sync: битый JSON5 с прежним адресом — правки нет, одна unreadable-file', () => {
	const text = `{ extends: ['${at('old', 'canon')}' \n`;
	const r = synced('renovate.json5', text);
	expect(r.applied).toStrictEqual([]);
	expect(r.after).toBe(text);
	expect(r.left.map(([code]) => code)).toStrictEqual(['unreadable-file']);
});

test('sync: без moved прежний адрес не переписывается', () => {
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

test('sync: конфиг из засеянного файла канона переписывается по строкам, а не целиком', () => {
	const canon = movedCanon({ files: [seedOf('create-if-absent')] });
	const r = synced(
		'renovate.json5',
		`{ extends: ['${at('old', 'canon')}'], labels: ['x'] }\n`,
		canon,
	);
	expect(r.applied).toStrictEqual(['renovate-preset']);
	expect(r.after).toBe(`{ extends: ['${PRESET}'], labels: ['x'] }\n`);
});

test('sync: конфиг, который канон пишет целиком, правки по строкам не получает', () => {
	const canon = movedCanon({ files: [seedOf('verbatim')] });
	const text = `{ extends: ['${at('old', 'canon')}'] }\n`;
	const r = synced('renovate.json5', text, canon);
	expect(r.applied).toStrictEqual(['file-drift']);
	expect(r.after).toBe(`{ extends: ['${PRESET}'] }\n`);
	expect(r.left).toStrictEqual([]);
});

test('конфиг канона целиком с прежним адресом внутри — находка "must include", не молчание', () => {
	const content = `{ extends: ['${at('old', 'canon')}'] }\n`;
	const canon = movedCanon({ files: [{ dest: 'renovate.json5', content }] });
	const files = Object.fromEntries(canonRepoFiles(canon));
	const dir = repoDir(files);
	expect(checkRepo(dir, canon, []).findings.map((f) => [f.code, f.message])).toStrictEqual([
		mustInclude,
	]);
});

test('check: у репозитория без конфига Renovate планировать нечего', () => {
	const canon = movedCanon();
	const files = Object.fromEntries(canonRepoFiles(canon));
	delete files['renovate.json5'];
	const findings = checkRepo(repoDir(files), canon, []).findings;
	expect(findings.map((f) => [f.code, f.target, 'change' in f])).toStrictEqual([
		['renovate-preset', 'renovate.json5', false],
	]);
});

test('planRenovateMoves: прежних адресов в конфиге нет — плана нет, пустой список', () => {
	const repo = testRepo(movedCanon(), { 'renovate.json5': `{ extends: ['${PRESET}'] }\n` });
	expect(planRenovateMoves(repo, MOVED)).toStrictEqual([]);
});

const raws = (text: string) => stringLiterals(text).map((l) => l.raw);

test('stringLiterals: позиции — внутри кавычек', () => {
	expect(stringLiterals(`["ab", 'c', '']`)).toStrictEqual([
		{ start: 2, end: 4, raw: 'ab' },
		{ start: 8, end: 9, raw: 'c' },
		{ start: 13, end: 13, raw: '' },
	]);
});

test.each([
	['кавычки другого вида', `"it's" 'say "x"' 'z'`, ["it's", 'say "x"', 'z']],
	['экранированные кавычка и черта', `'a\\'b' "c\\\\" 'd'`, ["a\\'b", 'c\\\\', 'd']],
	['// и /* внутри строки', `"h://x" "/*y" 'z'`, ['h://x', '/*y', 'z']],
	['комментарии', `// 'no'\n'yes' /* "no"\n'no' */ "also"`, ['yes', 'also']],
	['строчный комментарий кончается на \\r', `// 'no'\r'yes'`, ['yes']],
	['строчный комментарий кончается на U+2028', `// 'no'\u2028'yes'`, ['yes']],
	['строчный комментарий кончается на U+2029', `// 'no'\u2029'yes'`, ['yes']],
	['комментарий впритык к строке', `'a'// 'no'\n'b'`, ['a', 'b']],
	['пустой блочный комментарий', `/**/ 'a'`, ['a']],
	['строчный комментарий до конца текста', `'a' // 'no'`, ['a']],
	['блочный комментарий без закрытия', `'a' /* 'no'`, ['a']],
	['/*/ не закрывает сам себя', `/*/ 'no' */ 'a'`, ['a']],
	['строка без закрытия', `'a' 'open`, ['a']],
	['черта в конце текста', `'a' "open\\`, ['a']],
	['одиночная черта вне строки', `/ 'a' /`, ['a']],
	['перенос строки через черту', `'a\\\nb' 'c'`, ['a\\\nb', 'c']],
	['перенос CRLF через черту', `'a\\\r\nb' 'c'`, ['a\\\r\nb', 'c']],
])('stringLiterals: %s', (_name, text, expected) => {
	expect(raws(text)).toStrictEqual(expected);
});

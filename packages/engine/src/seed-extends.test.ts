import { expect, test } from 'bun:test';

import { canonFor } from './canon.ts';
import { checkRepo } from './check.ts';
import { checkSeedExtends, seedCheck } from './seed-extends.ts';
import { repoDir, testCanon, testRepo } from './testkit.ts';
import { ACME_SEEDS, acmeSource, TEST_SEEDS } from './testkit-sources.ts';

test('читатели засевов берут команду параметром: «не разобран» называет её', () => {
	expect(seedCheck(TEST_SEEDS['.oxlintrc.json']!)('{ "extends": [', 'acme')).toBe(
		'does not parse as JSON with comments (CloseBracketExpected at offset 14) — acme cannot tell whether it extends the canon',
	);
	expect(seedCheck(TEST_SEEDS['.gitleaks.toml']!)('[extend\n', 'acme')).toMatch(
		/^does not parse as TOML \(TOML Parse error: .+\) — acme cannot tell whether it extends the canon$/,
	);
});

test('образец JSON-засева: точка пакета экранирована, имя — целый сегмент', () => {
	const run = seedCheck({ kind: 'json-extends', package: '@a.b/x', message: 'm' });
	expect(run('{ "extends": ["@aXb/x/node.json"] }', 'stack')).toBe('m');
	expect(run('{ "extends": ["@a.b/x/node.json"] }', 'stack')).toBeUndefined();
	expect(run('{ "extends": ["./node_modules/@a.b/x/node.jsonc"] }', 'stack')).toBeUndefined();
	expect(run('{ "extends": ["@a.b/xy/node.json"] }', 'stack')).toBe('m');
});

const UNPARSED =
	/^does not parse as TypeScript \(.+\) — acme cannot tell whether it extends the canon$/;

const BOM_CRLF = "\uFEFFimport { node } from '@a.b/x';\r\nexport default { extends: [node] };\r\n";

test.each<[name: string, text: string, expected: string | undefined | RegExp]>([
	['импорт', "import { node } from '@a.b/x';\nexport default { extends: [node] };", undefined],
	['реэкспорт', "export { node as default } from '@a.b/x';", undefined],
	['BOM и CRLF', BOM_CRLF, undefined],
	['import type', "import type { X } from '@a.b/x';\nexport default {};", 'm'],
	['import { type X }', "import { type X } from '@a.b/x';\nexport default {};", 'm'],
	['комментарий', "// import '@a.b/x'\nexport default {};", 'm'],
	['подпуть', "import p from '@a.b/x/plugin';\nexport default p;", 'm'],
	['имя-продолжение', "import { node } from '@a.b/xy';\nexport default node;", 'm'],
	['динамический импорт', "const x = await import('@a.b/x');\nexport default x.node;", 'm'],
	['пустой файл', '', 'm'],
	['не разбирается', 'export default { extends: [ };', UNPARSED],
	[
		'причина — первая строка ошибки',
		'export default { extends: [ };',
		'does not parse as TypeScript (Unexpected }) — acme cannot tell whether it extends the canon',
	],
	[
		'несколько ошибок — причина первой',
		'const = ;\nconst = ;\n',
		'does not parse as TypeScript (Expected identifier but found "=") — acme cannot tell whether it extends the canon',
	],
])('module-import: %s', (_name, text, expected) => {
	const got = seedCheck({ kind: 'module-import', package: '@a.b/x', message: 'm' })(text, 'acme');
	if (expected instanceof RegExp) expect(got).toMatch(expected);
	else expect(got).toBe(expected);
});

test('checkRepo: засевы идут из настроек канона, а не зашиты — чужой пакет пресета', () => {
	// .oxlintrc.json с засевом — запись ACME_FILES: своей добавки не нужно.
	const acme = canonFor(acmeSource(), { profile: 'web', with: [], exceptions: [] });
	expect(acme.settings.rules['canon-not-extended']?.seeds).toBe(ACME_SEEDS);
	const run = (extendsValue: string) => {
		const dir = repoDir({ '.oxlintrc.json': JSON.stringify({ extends: [extendsValue] }) });
		return checkRepo(dir, acme, []).findings.filter((f) => f.code === 'canon-not-extended');
	};
	expect(run('./node_modules/@test/oxlint-config/node.jsonc').map((f) => f.message)).toStrictEqual([
		'extend @acme/lint',
	]);
	expect(run('@acme/lint/base.json')).toStrictEqual([]);
});

test.each(['constructor', 'toString', '__proto__'])(
	'checkSeedExtends: файл канона с именем прототипа %s не читается как засев',
	(dest) => {
		const c = testCanon({
			files: [{ dest, content: 'x', strategy: 'create-if-absent' }],
		});
		const repo = testRepo(c);
		expect(repo.paths.has(dest)).toBe(true);
		expect(checkSeedExtends(repo, c, { '.gitleaks.toml': { kind: 'gitleaks' } })).toStrictEqual([]);
	},
);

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
		/^does not parse as TOML \(.+\) — acme cannot tell whether it extends the canon$/,
	);
});

test('образец JSON-засева: точка пакета экранирована, имя — целый сегмент', () => {
	const run = seedCheck({ kind: 'json-extends', package: '@a.b/x', message: 'm' });
	expect(run('{ "extends": ["@aXb/x/node.json"] }', 'stack')).toBe('m');
	expect(run('{ "extends": ["@a.b/x/node.json"] }', 'stack')).toBeUndefined();
	expect(run('{ "extends": ["./node_modules/@a.b/x/node.jsonc"] }', 'stack')).toBeUndefined();
	expect(run('{ "extends": ["@a.b/xy/node.json"] }', 'stack')).toBe('m');
});

test('checkRepo: засевы идут из настроек канона, а не зашиты — чужой пакет пресета', () => {
	const source = acmeSource({
		entries: [
			...acmeSource().entries,
			{
				src: 'files/o',
				dest: '.oxlintrc.json',
				appliesTo: ['web', 'chain'],
				content: '{}',
				strategy: 'create-if-absent',
			},
		],
	});
	const acme = canonFor(source, { profile: 'web', with: [], exceptions: [] });
	expect(acme.settings.rules['canon-not-extended']?.seeds).toBe(ACME_SEEDS);
	const run = (extendsValue: string) => {
		const dir = repoDir({ '.oxlintrc.json': JSON.stringify({ extends: [extendsValue] }) });
		return checkRepo(dir, acme, []).findings.filter((f) => f.code === 'canon-not-extended');
	};
	expect(
		run('./node_modules/@alxwlw/oxlint-config/node.jsonc').map((f) => f.message),
	).toStrictEqual(['extend @acme/lint']);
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

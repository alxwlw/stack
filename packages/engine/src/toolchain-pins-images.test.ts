import { expect, test } from 'bun:test';

import { testCanon, testRepo } from './testkit.ts';
import { rewritePinCopies } from './testkit-pins.ts';
import { type CatalogImage, NO_SCAN, pinCopies, type PinScan } from './toolchain-pins.ts';
import { planToolchainPins } from './toolchain-pins-rule.ts';

const IMAGE: CatalogImage = {
	image: 'mcr.microsoft.com/playwright',
	tagPrefix: 'v',
	catalog: 'dev',
	package: '@playwright/test',
};
const SCAN: PinScan = {
	...NO_SCAN,
	images: [{ image: IMAGE.image, tagPrefix: 'v', version: '1.66.1' }],
};
const SHA = `sha256:${'a'.repeat(64)}`;
const NAME = IMAGE.image;

test('dockerfile: тег образа → запись каталога, суффикс и точность на месте, повтор без правок', () => {
	const text = [
		`FROM ${NAME}:v1.65.2-noble`,
		`FROM --platform=linux/amd64 ${NAME}:v1.65-noble AS ui`,
		`FROM ${NAME}:v1.66.1-noble`,
		'',
	].join('\n');
	const out = rewritePinCopies('dockerfile', text, {}, SCAN);
	expect(out.text).toBe(
		[
			`FROM ${NAME}:v1.66.1-noble`,
			`FROM --platform=linux/amd64 ${NAME}:v1.66-noble AS ui`,
			`FROM ${NAME}:v1.66.1-noble`,
			'',
		].join('\n'),
	);
	expect(out.changes).toStrictEqual([
		{ tool: NAME, line: 1, from: '1.65.2', to: '1.66.1', follows: 'catalog' },
		{ tool: NAME, line: 2, from: '1.65', to: '1.66', follows: 'catalog' },
	]);
	expect(rewritePinCopies('dockerfile', out.text, {}, SCAN)).toStrictEqual({
		text: out.text,
		changes: [],
	});
});

test.each([
	['нет префикса', `FROM ${NAME}:1.65.2-noble`],
	['latest', `FROM ${NAME}:latest`],
	['переменная', `FROM ${NAME}:v\${PW}-noble`],
	['дайджест без тега', `FROM ${NAME}@${SHA}`],
	['тег с дайджестом', `FROM ${NAME}:v1.65.2-noble@${SHA}`],
	['другой реестр', `FROM mirror.example/${NAME}:v1.0.0`],
	['COPY --from', `COPY --from=${NAME}:v1.0.0 /a /b`],
	['комментарий', `# FROM ${NAME}:v1.0.0`],
])('не копия образа: %s', (_name, text) => {
	expect(pinCopies('dockerfile', `${text}\n`, SCAN)).toStrictEqual([]);
	expect(rewritePinCopies('dockerfile', `${text}\n`, {}, SCAN)).toStrictEqual({
		text: `${text}\n`,
		changes: [],
	});
});

test('образ без версии в scan — правки нет', () => {
	const scan: PinScan = {
		...NO_SCAN,
		images: [{ image: NAME, tagPrefix: 'v', version: undefined }],
	};
	const text = `FROM ${NAME}:v1.65.2-noble\n`;
	expect(rewritePinCopies('dockerfile', text, {}, scan)).toStrictEqual({ text, changes: [] });
});

const FILES = {
	'scripts/ui.Dockerfile': `FROM oven/bun:1.4.2-slim AS b\nFROM ${NAME}:v1.65.2-noble\n`,
};
const CATALOGS = { dev: { '@playwright/test': '1.66.1' } };

test('правило: находка с хвостом каталога; вместе с пином — оба хвоста', () => {
	const canon = testCanon({ catalogs: CATALOGS, pins: { bun: '1.4.5' } });
	const repo = testRepo(canon, FILES);
	const [both] = planToolchainPins(repo, canon, { images: [IMAGE] }, []);
	expect(both?.message).toBe(
		`bun 1.4.2 instead of 1.4.5 (line 1), ${NAME} 1.65.2 instead of 1.66.1 (line 2): pin copies follow .prototools; the tag of ${NAME} follows @playwright/test of catalog dev`,
	);
	expect(both?.fix).toBe(
		'scripts/ui.Dockerfile: bun 1.4.2 → 1.4.5, mcr.microsoft.com/playwright 1.65.2 → 1.66.1',
	);

	const only = testRepo(canon, {
		'scripts/ui.Dockerfile': `FROM ${NAME}:v1.65.2-noble\n`,
	});
	const [one] = planToolchainPins(only, canon, { images: [IMAGE] }, []);
	expect(one?.message).toBe(
		`${NAME} 1.65.2 instead of 1.66.1 (line 1): the tag of ${NAME} follows @playwright/test of catalog dev`,
	);
	expect(one?.fix).toBe(`scripts/ui.Dockerfile: ${NAME} 1.65.2 → 1.66.1`);
});

test('правило: запись каталога под исключением { catalog, name } — тег не сверяется; группы нет у репозитория — тоже', () => {
	const canon = testCanon({ catalogs: CATALOGS, pins: { bun: '1.4.5' } });
	const repo = testRepo(canon, { 'scripts/ui.Dockerfile': `FROM ${NAME}:v1.65.2-noble\n` });
	const held = [{ catalog: 'dev', name: '@playwright/test', reason: 'own version' }];
	expect(planToolchainPins(repo, canon, { images: [IMAGE] }, held)).toStrictEqual([]);
	const other = [{ catalog: 'dev', name: 'vitest', reason: 'own version' }];
	expect(planToolchainPins(repo, canon, { images: [IMAGE] }, other)).toHaveLength(1);
	const bare = testCanon({ catalogs: {}, pins: { bun: '1.4.5' } });
	expect(planToolchainPins(repo, bare, { images: [IMAGE] }, [])).toStrictEqual([]);
});

test('образ: точка в имени — не любой символ', () => {
	const scan: PinScan = {
		...NO_SCAN,
		images: [{ image: 'a.b/c', tagPrefix: 'v', version: '2.0.0' }],
	};
	expect(pinCopies('dockerfile', 'FROM aXb/c:v1.0.0\n', scan)).toStrictEqual([]);
	expect(pinCopies('dockerfile', 'FROM a.b/c:v1.0.0\n', scan)).toHaveLength(1);
});

test.each(['v+', '(', 'v.'])(
	'префикс %s с метасимволом читается дословно, смещение верное',
	(prefix) => {
		const scan: PinScan = {
			...NO_SCAN,
			images: [{ image: 'a.b/c', tagPrefix: prefix, version: '2.0.0' }],
		};
		const text = `FROM a.b/c:${prefix}1.0.0\n`;
		const [copy] = pinCopies('dockerfile', text, scan);
		expect(text.slice(copy?.start, copy?.end)).toBe('1.0.0');
		expect(rewritePinCopies('dockerfile', text, {}, scan).text).toBe(`FROM a.b/c:${prefix}2.0.0\n`);
		// префикс как регулярка не должен совпасть: `v+` не читает `vv`, `v.` не читает `vX`
		expect(
			pinCopies(
				'dockerfile',
				`FROM a.b/c:${prefix === 'v+' ? 'vv' : prefix === 'v.' ? 'vX' : 'x'}1.0.0\n`,
				scan,
			),
		).toStrictEqual([]);
	},
);

test('правило: исключение записи, суженное до release-age-exclude, тег не отпускает; до catalog-drift — отпускает', () => {
	const canon = testCanon({ catalogs: CATALOGS, pins: { bun: '1.4.5' } });
	const repo = testRepo(canon, { 'scripts/ui.Dockerfile': `FROM ${NAME}:v1.65.2-noble\n` });
	const at = (rule: 'release-age-exclude' | 'catalog-drift') => [
		{ catalog: 'dev', name: '@playwright/test', rule, reason: 'own version' },
	];
	expect(
		planToolchainPins(repo, canon, { images: [IMAGE] }, at('release-age-exclude')),
	).toHaveLength(1);
	expect(planToolchainPins(repo, canon, { images: [IMAGE] }, at('catalog-drift'))).toStrictEqual(
		[],
	);
});

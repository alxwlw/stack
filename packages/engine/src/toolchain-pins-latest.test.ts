import { expect, test } from 'bun:test';

import { testCanon, testRepo } from './testkit.ts';
import { renderedDrift, rewritePinCopies } from './testkit-pins.ts';
import { NO_SCAN, pinCopies, type PinScan } from './toolchain-pins.ts';
import { planToolchainPins } from './toolchain-pins-rule.ts';

const LATEST: PinScan = { ...NO_SCAN, latest: true };
const PINS = { bun: '1.4.5', pnpm: '12.30.1', proto: '0.65.0' };

const stepOf = (uses: string, input: string, value: string) =>
	`jobs:\n  a:\n    steps:\n      - uses: ${uses}\n        with:\n          ${input}: ${value}\n`;

test('workflow: bun-version: latest → пин целиком, второй прогон ничего не меняет', () => {
	const text = stepOf('oven-sh/setup-bun@v2', 'bun-version', 'latest');
	const first = rewritePinCopies('workflow', text, PINS, LATEST);
	expect(first.text).toBe(stepOf('oven-sh/setup-bun@v2', 'bun-version', '1.4.5'));
	expect(first.changes).toStrictEqual([{ tool: 'bun', line: 6, from: 'latest', to: '1.4.5' }]);
	expect(rewritePinCopies('workflow', first.text, PINS, LATEST).changes).toStrictEqual([]);
});

test("workflow: 'latest' в кавычках остаётся в кавычках", () => {
	const text = stepOf('moonrepo/setup-toolchain@v0', 'proto-version', "'latest'");
	expect(rewritePinCopies('workflow', text, PINS, LATEST).text).toBe(
		stepOf('moonrepo/setup-toolchain@v0', 'proto-version', "'0.65.0'"),
	);
	const double = stepOf('moonrepo/setup-toolchain@v0', 'proto-version', '"latest"');
	expect(rewritePinCopies('workflow', double, PINS, LATEST).text).toBe(
		stepOf('moonrepo/setup-toolchain@v0', 'proto-version', '"0.65.0"'),
	);
});

test('dockerfile: oven/bun:latest-alpine и pnpm@latest → пины, суффикс тега на месте', () => {
	const text = 'FROM oven/bun:latest-alpine AS b\nRUN npm i -g pnpm@latest\n';
	expect(rewritePinCopies('dockerfile', text, PINS, LATEST)).toStrictEqual({
		text: 'FROM oven/bun:1.4.5-alpine AS b\nRUN npm i -g pnpm@12.30.1\n',
		changes: [
			{ tool: 'bun', line: 1, from: 'latest', to: '1.4.5' },
			{ tool: 'pnpm', line: 2, from: 'latest', to: '12.30.1' },
		],
	});
});

test('без latest в scan те же тексты — не копии', () => {
	const docker = 'FROM oven/bun:latest-alpine AS b\nRUN npm i -g pnpm@latest\n';
	const flow = stepOf('oven-sh/setup-bun@v2', 'bun-version', 'latest');
	for (const [kind, text] of [
		['dockerfile', docker],
		['workflow', flow],
	] as const) {
		expect(pinCopies(kind, text, NO_SCAN)).toStrictEqual([]);
		expect(pinCopies(kind, text)).toStrictEqual([]);
		expect(rewritePinCopies(kind, text, PINS, NO_SCAN)).toStrictEqual({ text, changes: [] });
		expect(rewritePinCopies(kind, text, PINS)).toStrictEqual({ text, changes: [] });
	}
});

test('latest при пине не вида N.N.N и без пина — правки нет', () => {
	const text = stepOf('oven-sh/setup-bun@v2', 'bun-version', 'latest');
	expect(rewritePinCopies('workflow', text, { bun: '1.4' }, LATEST).changes).toStrictEqual([]);
	expect(rewritePinCopies('workflow', text, {}, LATEST)).toStrictEqual({ text, changes: [] });
});

test('runs-on: ubuntu-latest, lts/* и latest вне with — не копии', () => {
	const flow = [
		'jobs:',
		'  a:',
		'    runs-on: ubuntu-latest',
		'    steps:',
		'      - uses: actions/setup-node@v4',
		'        with:',
		'          node-version: lts/*',
		'      - run: echo latest',
		'        env:',
		'          bun-version: latest',
		'',
	].join('\n');
	expect(pinCopies('workflow', flow, LATEST)).toStrictEqual([]);
	const docker = 'FROM oven/bun:latestish\nRUN echo bun:latest\nRUN npm i -g xpnpm@latest\n';
	expect(pinCopies('dockerfile', docker, LATEST)).toStrictEqual([]);
});

test('правило: { latest: true } даёт находку, {} — нет', () => {
	const canon = testCanon({ pins: PINS });
	const text = `# ci\n${stepOf('oven-sh/setup-bun@v2', 'bun-version', 'latest')}`;
	const repo = testRepo(canon, { '.github/workflows/ci.yml': text });
	const path = '.github/workflows/ci.yml';
	const found = planToolchainPins(repo, canon, { latest: true }, []);
	expect(found.map(({ change: _change, ...rest }) => rest)).toStrictEqual([
		{
			code: 'toolchain-pin',
			target: path,
			file: path,
			message: 'bun latest instead of 1.4.5 (line 7): pin copies follow .prototools',
			fix: `${path}: bun latest → 1.4.5`,
		},
	]);
	expect(found[0] && renderedDrift(path, text, found[0])).toBe(
		text.replace('bun-version: latest', 'bun-version: 1.4.5'),
	);
	expect(planToolchainPins(repo, canon, {}, [])).toStrictEqual([]);
});

import { expect, test } from 'bun:test';

import { testCanon, testRepo } from './testkit.ts';
import { rewritePinCopies } from './testkit-pins.ts';
import { NO_SCAN, pinCopies, type PinScan, type PinSite } from './toolchain-pins.ts';
import { planToolchainPins } from './toolchain-pins-rule.ts';

const SITES: PinSite[] = [
	{ kind: 'package-literal', tool: 'moon', package: '@moonrepo/cli' },
	{ kind: 'action-input', tool: 'uv', action: 'astral-sh/setup-uv', input: 'version' },
	{ kind: 'installer', tool: 'moon', url: 'https://moonrepo.dev/install/moon.sh' },
];
const PINS = { moon: '2.6.10', uv: '0.14.0', bun: '1.4.5', pnpm: '12.30.1' };
const SCAN: PinScan = { ...NO_SCAN, sites: SITES };
const LATEST_SCAN: PinScan = { ...SCAN, latest: true };

const SHA = 'a'.repeat(40);
const INSTALL = 'curl -fsSL https://moonrepo.dev/install/moon.sh | bash';

const stepsOf = (...steps: string[]) => `jobs:\n  a:\n    steps:\n${steps.join('')}`;
const uvStep = (uses: string, version: string) =>
	`      - uses: ${uses}\n        with:\n          version: ${version}\n`;

test('dockerfile: @moonrepo/cli@<version> becomes the pin, precision kept, the comment and neighbouring names untouched', () => {
	const text = [
		'FROM base',
		'RUN npm install -g @moonrepo/cli@2.6.1',
		'RUN npm install -g @moonrepo/cli@2',
		'# RUN npm i -g @moonrepo/cli@1.0.0',
		'RUN npm i @moonrepo/cli-extra@1.0.0',
		'RUN npm i @moonrepo/cli@2.6.1.4',
		'RUN npm i foo/@moonrepo/cli@2.6.1',
		'RUN npm i x@moonrepo/cli@2.6.1',
		'',
	].join('\n');
	const first = rewritePinCopies('dockerfile', text, PINS, SCAN);
	expect(first.text).toBe(text.replace('cli@2.6.1\n', 'cli@2.6.10\n'));
	expect(first.changes).toStrictEqual([{ tool: 'moon', line: 2, from: '2.6.1', to: '2.6.10' }]);
	expect(rewritePinCopies('dockerfile', first.text, PINS, SCAN).changes).toStrictEqual([]);
});

test('dockerfile: a dot in the package name of a site is not any character', () => {
	const scan: PinScan = {
		...NO_SCAN,
		sites: [{ kind: 'package-literal', tool: 'moon', package: '@s/a.b' }],
	};
	const text = 'RUN npm i @s/a.b@1.0.0\nRUN npm i @s/aXb@1.0.0\n';
	const result = rewritePinCopies('dockerfile', text, PINS, scan);
	expect(result.text).toBe('RUN npm i @s/a.b@2.6.10\nRUN npm i @s/aXb@1.0.0\n');
	expect(result.changes).toStrictEqual([{ tool: 'moon', line: 1, from: '1.0.0', to: '2.6.10' }]);
});

test('action: the version of an astral-sh/setup-uv step becomes the pin, by SHA too; version of another action and an expression do not', () => {
	const text = stepsOf(
		uvStep('astral-sh/setup-uv@v10.4.2', "'0.13.9'"),
		uvStep(`astral-sh/setup-uv@${SHA} # v10.4.2`, '0.13.9'),
		uvStep('pnpm/action-setup@v4', '9.1.0'),
		uvStep('astral-sh/setup-uv@v10.4.2', '${{ steps.pins.outputs.uv }}'),
		uvStep('astral-sh/setup-uv@v10.4.2', "'>=0.13'"),
		`      - uses: astral-sh/setup-uv@v10.4.2\n        with:\n          python-version: '3.12'\n`,
	);
	const result = rewritePinCopies('workflow', text, PINS, SCAN);
	expect(result.text).toBe(
		stepsOf(
			uvStep('astral-sh/setup-uv@v10.4.2', "'0.14.0'"),
			uvStep(`astral-sh/setup-uv@${SHA} # v10.4.2`, '0.14.0'),
			uvStep('pnpm/action-setup@v4', '9.1.0'),
			uvStep('astral-sh/setup-uv@v10.4.2', '${{ steps.pins.outputs.uv }}'),
			uvStep('astral-sh/setup-uv@v10.4.2', "'>=0.13'"),
			`      - uses: astral-sh/setup-uv@v10.4.2\n        with:\n          python-version: '3.12'\n`,
		),
	);
	expect(result.changes).toStrictEqual([
		{ tool: 'uv', line: 6, from: '0.13.9', to: '0.14.0' },
		{ tool: 'uv', line: 9, from: '0.13.9', to: '0.14.0' },
	]);
});

test('run: the installer version after -- becomes the pin; comments and a call without a version are not copies', () => {
	const text = [
		'jobs:',
		'  a:',
		'    steps:',
		'      - run: |',
		`          ${INSTALL} -s -- 2.6.5`,
		`          # was: ${INSTALL} -s -- 2.5.2`,
		`      # ${INSTALL} -s -- 2.4.0`,
		`      - run: ${INSTALL}`,
		`      - run: ${INSTALL} -s -- 2.6.5`,
		`      - run: "${INSTALL} -s -- 2.6.5"`,
		'',
	].join('\n');
	const result = rewritePinCopies('workflow', text, PINS, SCAN);
	expect(result.text).toBe(text.replaceAll('-- 2.6.5', '-- 2.6.10'));
	expect(result.changes).toStrictEqual([
		{ tool: 'moon', line: 5, from: '2.6.5', to: '2.6.10' },
		{ tool: 'moon', line: 9, from: '2.6.5', to: '2.6.10' },
		{ tool: 'moon', line: 10, from: '2.6.5', to: '2.6.10' },
	]);
	expect(rewritePinCopies('workflow', result.text, PINS, SCAN).changes).toStrictEqual([]);
});

test('latest in the sites from parameters is a copy only with scan.latest', () => {
	const docker = 'RUN npm i -g @moonrepo/cli@latest\n';
	const action = stepsOf(uvStep('astral-sh/setup-uv@v10.4.2', 'latest'));
	const run = stepsOf(`      - run: ${INSTALL} -s -- latest\n`);
	for (const [kind, text, to] of [
		['dockerfile', docker, docker.replace('latest', '2.6.10')],
		['workflow', action, action.replace('latest', '0.14.0')],
		['workflow', run, run.replace('latest', '2.6.10')],
	] as const) {
		expect(rewritePinCopies(kind, text, PINS, SCAN).changes).toStrictEqual([]);
		expect(rewritePinCopies(kind, text, PINS, LATEST_SCAN).text).toBe(to);
	}
});

test('a site that coincides with a built-in one edits the span once', () => {
	const extra: PinScan = {
		...NO_SCAN,
		sites: [
			...SITES,
			{ kind: 'package-literal', tool: 'pnpm', package: 'pnpm' },
			{ kind: 'action-input', tool: 'bun', action: 'oven-sh/setup-bun', input: 'bun-version' },
		],
	};
	const docker = 'RUN npm i -g pnpm@9.1.0+sha512.abc\n';
	const workflow = `jobs:\n  a:\n    steps:\n      - uses: oven-sh/setup-bun@v2\n        with:\n          bun-version: 1.2.0\n`;
	for (const [kind, text] of [
		['dockerfile', docker],
		['workflow', workflow],
	] as const) {
		const base = rewritePinCopies(kind, text, PINS);
		expect(base.changes).toHaveLength(1);
		expect(rewritePinCopies(kind, text, PINS, extra)).toStrictEqual(base);
		expect(pinCopies(kind, text, extra)).toStrictEqual(pinCopies(kind, text));
	}
});

test('rule: a finding on a file with moon and uv edits; the site pins come from the repository .prototools under an exception', () => {
	const canon = testCanon({ pins: PINS });
	const repo = testRepo(canon, {
		'apps/api/Dockerfile': 'RUN npm i -g @moonrepo/cli@2.6.1\n',
		'.github/actions/setup/action.yml': stepsOf(
			uvStep('astral-sh/setup-uv@v10.4.2', "'0.13.9'"),
			`      - run: ${INSTALL} -s -- 2.6.5\n`,
		),
	});
	const found = planToolchainPins(repo, canon, { sites: SITES }, []);
	expect(found.map((d) => [d.target, d.message, d.fix])).toStrictEqual([
		[
			'.github/actions/setup/action.yml',
			'uv 0.13.9 instead of 0.14.0 (line 6), moon 2.6.5 instead of 2.6.10 (line 7): pin copies follow .prototools',
			'.github/actions/setup/action.yml: uv 0.13.9 → 0.14.0, moon 2.6.5 → 2.6.10',
		],
		[
			'apps/api/Dockerfile',
			'moon 2.6.1 instead of 2.6.10 (line 1): pin copies follow .prototools',
			'apps/api/Dockerfile: moon 2.6.1 → 2.6.10',
		],
	]);
	expect(planToolchainPins(repo, canon, {}, [])).toStrictEqual([]);

	const hold = [{ file: '.prototools', reason: 'own toolchain' }];
	const own = testRepo(canon, {
		'.prototools': 'uv = "0.13.9"\n',
		'apps/api/Dockerfile': 'RUN npm i -g @moonrepo/cli@2.6.1\n',
		'.github/actions/setup/action.yml': stepsOf(uvStep('astral-sh/setup-uv@v10.4.2', "'0.13.9'")),
	});
	expect(planToolchainPins(own, canon, { sites: SITES }, hold)).toStrictEqual([]);
});

test.each([
	['2.6.5.4', SCAN],
	['2.6.5-rc.1', SCAN],
	['latest-beta', LATEST_SCAN],
])('run: an installer version with a continuation (%s) is not a copy', (version, scan) => {
	const text = stepsOf(`      - run: ${INSTALL} -s -- ${version}\n`);
	const result = rewritePinCopies('workflow', text, PINS, scan);
	expect(result.text).toBe(text);
	expect(result.changes).toStrictEqual([]);
});

test('run: an address longer than the site address is another address, the line does not change', () => {
	const text = stepsOf(
		`      - run: curl -fsSL https://moonrepo.dev/install/moon.sh.sig | sh -s -- 1.0.0\n`,
		`      - run: curl -fsSL https://moonrepo.dev/install/moon.sh?v=2 | sh -s -- 1.0.0\n`,
	);
	const result = rewritePinCopies('workflow', text, PINS, SCAN);
	expect(result.text).toBe(text);
	expect(result.changes).toStrictEqual([]);
});

test('run: the site address after a quote or a second time in a line (the first is a prefix of a longer one) is a copy', () => {
	const text = stepsOf(
		`      - run: "${INSTALL} -s -- 2.6.5"\n`,
		`      - run: curl -fsSL https://moonrepo.dev/install/moon.sh.sig && ${INSTALL} -s -- 2.6.5\n`,
		`      - run: curl -fsSL https://moonrepo.dev/install/moon.sh| bash -s -- 2.6.5\n`,
	);
	const result = rewritePinCopies('workflow', text, PINS, SCAN);
	expect(result.changes.map((c) => c.line)).toStrictEqual([4, 5, 6]);
});

test('run: `--` after `&&`, `||` or `;` is an argument of another command, not the installer version', () => {
	const rows = [
		`${INSTALL} && other run -- 1.2.3`,
		`${INSTALL} || other run -- 1.2.3`,
		`${INSTALL}; other run -- 1.2.3`,
	];
	for (const row of rows) {
		const text = stepsOf(`      - run: ${row}\n`);
		const result = rewritePinCopies('workflow', text, PINS, SCAN);
		expect(result.text).toBe(text);
		expect(result.changes).toStrictEqual([]);
	}
	// A single `|` does not cut the installer form off.
	const piped = stepsOf(`      - run: ${INSTALL} | bash -s -- 1.2.3\n`);
	expect(rewritePinCopies('workflow', piped, PINS, SCAN).text).toBe(
		piped.replace('1.2.3', '2.6.10'),
	);
});

import { expect, test } from 'bun:test';

import {
	comparePeers,
	lowerPeersBaseline,
	parsePeersBaseline,
	type PeerEntry,
	type PeerIssue,
	peersBaselineFile,
	peersOutcome,
	type PeersRun,
	serializePeersBaseline,
	versionLine,
} from './peers.ts';

// A pnpm record in the measured shape: parents[-1] is the package that declares the peer.
interface Rec {
	parents: { name: string; version: string }[];
	optional: boolean;
	wantedRange: string;
	foundVersion?: string;
	resolvedFrom?: [];
}

interface Importer {
	bad?: Record<string, Rec[]>;
	missing?: Record<string, Rec[]>;
	conflicts?: string[];
}

// The answer of `pnpm peers check --lockfile-only --json`: every importer has all four fields, as pnpm writes them.
function pnpmJson(importers: Record<string, Importer>): string {
	const out: Record<string, unknown> = {};
	for (const [name, i] of Object.entries(importers)) {
		out[name] = {
			bad: i.bad ?? {},
			missing: i.missing ?? {},
			conflicts: i.conflicts ?? [],
			intersections: {},
		};
	}
	return JSON.stringify(out, null, 2);
}

function ran(stdout: string, status = 1): PeersRun {
	return { status, signal: null, stdout, stderr: '' };
}

// The current issues from pnpm's JSON, through the same parsing as in production.
function issuesOf(importers: Record<string, Importer>): PeerIssue[] {
	const outcome = peersOutcome(ran(pnpmJson(importers)));
	if (!('issues' in outcome)) throw new Error(`unexpected outcome: ${JSON.stringify(outcome)}`);
	return outcome.issues;
}

const by = (name: string, version: string): { name: string; version: string } => ({
	name,
	version,
});

test('versionLine: major, 0.minor, 0.0.patch; pre-release and build are dropped, a non-semver stays as is', () => {
	const lines = [
		'7.1.0-beta',
		'19.2.6',
		'0.14.29',
		'0.0.3',
		'3.25.76+sha.1',
		'link:../x',
		'file:../my-pkg',
		'7.1',
		'1.2.3.4',
	].map(versionLine);
	expect(lines).toStrictEqual([
		'7',
		'19',
		'0.14',
		'0.0.3',
		'3',
		'link:../x',
		'file:../my-pkg',
		'7.1',
		'1.2.3.4',
	]);
});

test('peersOutcome: bad, missing and conflicts become records with the declaring package from parents[-1]', () => {
	const json = pnpmJson({
		'.': {
			missing: {
				ethers: [
					{
						parents: [by('@nomiclabs/hardhat-ethers', '2.2.3')],
						optional: false,
						wantedRange: '^5.0.0',
					},
					{ parents: [by('@typechain/hardhat', '9.1.0')], optional: false, wantedRange: '^6.1.0' },
					{
						parents: [by('@typechain/hardhat', '9.1.0'), by('@typechain/ethers-v6', '0.5.1')],
						optional: false,
						wantedRange: '6.x',
					},
				],
			},
			conflicts: ['ethers'],
		},
	});
	expect(peersOutcome(ran(json, 1))).toStrictEqual({
		issues: [
			{
				entry: { importer: '.', peer: 'ethers', kind: 'conflict' },
				detail: 'no version satisfies every range',
			},
			{
				entry: { importer: '.', peer: 'ethers', kind: 'missing', by: '@nomiclabs/hardhat-ethers' },
				detail: '@nomiclabs/hardhat-ethers@2.2.3 wants ^5.0.0, none installed',
			},
			{
				entry: { importer: '.', peer: 'ethers', kind: 'missing', by: '@typechain/ethers-v6' },
				detail: '@typechain/ethers-v6@0.5.1 wants 6.x, none installed',
			},
			{
				entry: { importer: '.', peer: 'ethers', kind: 'missing', by: '@typechain/hardhat' },
				detail: '@typechain/hardhat@9.1.0 wants ^6.1.0, none installed',
			},
		],
	});
});

test('peersOutcome: an optional bad from harness is unmet with the line of the found version and the (optional) suffix', () => {
	const json = pnpmJson({
		'.': {},
		'apps/server': {
			bad: {
				typescript: [
					{
						parents: [by('@nestjs/swagger', '12.0.5')],
						optional: true,
						wantedRange: '^5.5.0 || ^6.0.0',
						foundVersion: '7.1.0-beta',
						resolvedFrom: [],
					},
				],
			},
		},
	});
	expect(peersOutcome(ran(json, 1))).toStrictEqual({
		issues: [
			{
				entry: {
					importer: 'apps/server',
					peer: 'typescript',
					kind: 'unmet',
					by: '@nestjs/swagger',
					found: '7',
				},
				detail: '@nestjs/swagger@12.0.5 wants ^5.5.0 || ^6.0.0, found 7.1.0-beta (optional)',
			},
		],
	});
});

test('peersOutcome: the same lock with another record order and another parents[0] gives the same result', () => {
	const old = (via: string): Rec => ({
		parents: [by(via, '3.0.0'), by('use-sync-external-store', '1.2.0')],
		optional: false,
		wantedRange: '^16.8.0 || ^17.0.0 || ^18.0.0',
		foundVersion: '19.2.6',
	});
	const fresh = (via: string): Rec => ({
		parents: [by(via, '4.0.0'), by('use-sync-external-store', '1.4.0')],
		optional: false,
		wantedRange: '^18.0.0',
		foundVersion: '19.2.6',
	});
	const zod = (via: string): Rec => ({
		parents: [by(via, '5.0.0'), by('abitype', '1.0.8')],
		optional: true,
		wantedRange: '^3.22.0',
		foundVersion: '4.4.3',
	});
	const first = pnpmJson({
		'apps/web': { bad: { react: [old('swr'), fresh('zustand')], zod: [zod('viem')] } },
		'.': { conflicts: ['ethers'] },
	});
	const second = pnpmJson({
		'.': { conflicts: ['ethers'] },
		'apps/web': { bad: { zod: [zod('wagmi')], react: [fresh('jotai'), old('valtio')] } },
	});
	const a = peersOutcome(ran(first));
	expect(a).toStrictEqual({
		issues: [
			{
				entry: { importer: '.', peer: 'ethers', kind: 'conflict' },
				detail: 'no version satisfies every range',
			},
			{
				entry: {
					importer: 'apps/web',
					peer: 'react',
					kind: 'unmet',
					by: 'use-sync-external-store',
					found: '19',
				},
				detail: 'use-sync-external-store@1.2.0 wants ^16.8.0 || ^17.0.0 || ^18.0.0, found 19.2.6',
			},
			{
				entry: { importer: 'apps/web', peer: 'zod', kind: 'unmet', by: 'abitype', found: '4' },
				detail: 'abitype@1.0.8 wants ^3.22.0, found 4.4.3 (optional)',
			},
		],
	});
	expect(peersOutcome(ran(second))).toStrictEqual(a);
});

test('peersOutcome: two source records of one key are one record with the smallest detail', () => {
	const json = pnpmJson({
		'.': {
			bad: {
				react: [
					{
						parents: [by('use-sync-external-store', '1.4.0')],
						optional: false,
						wantedRange: '^18.0.0',
						foundVersion: '19.2.6',
					},
					{
						parents: [by('use-sync-external-store', '1.2.0')],
						optional: false,
						wantedRange: '^16.8.0 || ^17.0.0 || ^18.0.0',
						foundVersion: '19.2.6',
					},
				],
			},
		},
	});
	expect(peersOutcome(ran(json))).toStrictEqual({
		issues: [
			{
				entry: {
					importer: '.',
					peer: 'react',
					kind: 'unmet',
					by: 'use-sync-external-store',
					found: '19',
				},
				detail: 'use-sync-external-store@1.2.0 wants ^16.8.0 || ^17.0.0 || ^18.0.0, found 19.2.6',
			},
		],
	});
});

test('peersOutcome: code 0 and an empty object mean no records', () => {
	expect(peersOutcome(ran('{}', 0))).toStrictEqual({ issues: [] });
});

test('peersOutcome: a failed run or a wrong shape is unavailable, not clean', () => {
	const shape = 'pnpm peers check output has an unexpected shape: ';
	const rec = {
		parents: [{ name: 'decl', version: '1.0.0' }],
		optional: false,
		wantedRange: '^2.0.0',
		foundVersion: '1.0.0',
	};
	const one = (importer: unknown): string => JSON.stringify({ '.': importer });
	const imp = (patch: Record<string, unknown>): string =>
		one({ bad: {}, missing: {}, conflicts: [], intersections: {}, ...patch });
	const cases: [PeersRun, string][] = [
		[{ error: 'spawn pnpm ENOENT' }, 'pnpm peers check did not start: spawn pnpm ENOENT'],
		[
			{ status: null, signal: 'SIGTERM', stdout: '', stderr: 'x' },
			'pnpm peers check killed by SIGTERM',
		],
		[
			{ status: 2, signal: null, stdout: '{}', stderr: '\n ERR_PNPM_X boom\nmore' },
			'pnpm peers check exited with 2: ERR_PNPM_X boom',
		],
		[
			{ status: 2, signal: null, stdout: '{}', stderr: ' \n\t\n' },
			'pnpm peers check exited with 2',
		],
		[ran('Usage: pnpm …', 1), 'pnpm peers check output is not JSON'],
		[ran('', 0), 'pnpm peers check output is not JSON'],
		[ran('[]', 0), `${shape}top level is not an object`],
		[ran('null', 0), `${shape}top level is not an object`],
		[ran(one([]), 1), `${shape}importer "." is not an object`],
		[ran(JSON.stringify({ '': {} }), 1), `${shape}importer "" has an empty name`],
		[
			ran(one({ missing: {}, conflicts: [], intersections: {} }), 1),
			`${shape}importer ".": "bad" is not an object`,
		],
		[ran(imp({ missing: [] }), 1), `${shape}importer ".": "missing" is not an object`],
		[
			ran(imp({ conflicts: { ethers: 1 } }), 1),
			`${shape}importer ".": "conflicts" is not an array of package names`,
		],
		[
			ran(imp({ conflicts: ['ethers', ''] }), 1),
			`${shape}importer ".": "conflicts" is not an array of package names`,
		],
		[ran(imp({ bad: { peer: rec } }), 1), `${shape}importer ".": bad "peer" is not an array`],
		[ran(imp({ bad: { '': [rec] } }), 1), `${shape}importer ".": bad "" has an empty name`],
		[
			ran(imp({ bad: { peer: [rec, 'x'] } }), 1),
			`${shape}importer ".": bad "peer"[1] is not an object`,
		],
		[
			ran(imp({ bad: { peer: [{ ...rec, foundVersion: undefined }] } }), 1),
			`${shape}importer ".": bad "peer"[0]: "foundVersion" is not a non-empty string`,
		],
		[
			ran(imp({ bad: { peer: [{ ...rec, foundVersion: '' }] } }), 1),
			`${shape}importer ".": bad "peer"[0]: "foundVersion" is not a non-empty string`,
		],
		[
			ran(imp({ missing: { peer: [{ ...rec, parents: [] }] } }), 1),
			`${shape}importer ".": missing "peer"[0]: "parents" is not a non-empty array of {name, version}`,
		],
		[
			ran(imp({ missing: { peer: [{ ...rec, parents: [{ name: 'decl' }] }] } }), 1),
			`${shape}importer ".": missing "peer"[0]: "parents" is not a non-empty array of {name, version}`,
		],
		[
			ran(imp({ missing: { peer: [{ ...rec, parents: [{ name: '', version: '1.0.0' }] }] } }), 1),
			`${shape}importer ".": missing "peer"[0]: "parents" is not a non-empty array of {name, version}`,
		],
		// A broken element of parents that is not the last: each one is checked, not only the declaring package.
		[
			ran(
				imp({
					missing: {
						peer: [
							{
								...rec,
								parents: [
									{ name: '', version: '1.0.0' },
									{ name: 'decl', version: '1.0.0' },
								],
							},
						],
					},
				}),
				1,
			),
			`${shape}importer ".": missing "peer"[0]: "parents" is not a non-empty array of {name, version}`,
		],
		[
			ran(imp({ missing: { peer: [{ ...rec, optional: 'no' }] } }), 1),
			`${shape}importer ".": missing "peer"[0]: "optional" is not a boolean`,
		],
		[
			ran(imp({ missing: { peer: [{ ...rec, wantedRange: 2 }] } }), 1),
			`${shape}importer ".": missing "peer"[0]: "wantedRange" is not a string`,
		],
	];
	expect(cases.map(([run]) => peersOutcome(run))).toStrictEqual(
		cases.map(([, unavailable]) => ({ unavailable })),
	);
});

const unmetZod4: PeerEntry = {
	importer: '.',
	peer: 'zod',
	kind: 'unmet',
	by: 'abitype',
	found: '4',
};
const unmetViem: PeerEntry = {
	importer: 'apps/web',
	peer: '@turnkey/viem',
	kind: 'unmet',
	by: '@liqpro/liq-turnkey',
	found: '0.14',
};
const missingEthers: PeerEntry = {
	importer: '.',
	peer: 'ethers',
	kind: 'missing',
	by: '@typechain/hardhat',
};
const conflictEthers: PeerEntry = { importer: '.', peer: 'ethers', kind: 'conflict' };

test('baseline: serialize and parse round-trip, sorted, tab by default, two spaces taken from previous', () => {
	const xs: PeerEntry[] = [unmetViem, unmetZod4, missingEthers, conflictEthers];
	const sorted = [conflictEthers, missingEthers, unmetZod4, unmetViem];
	const text = serializePeersBaseline(xs);
	expect(parsePeersBaseline(text)).toStrictEqual({ entries: sorted });
	expect(text).toBe(
		[
			'{',
			'\t"version": 1,',
			'\t"peers": [',
			'\t\t{',
			'\t\t\t"importer": ".",',
			'\t\t\t"peer": "ethers",',
			'\t\t\t"kind": "conflict"',
			'\t\t},',
			'\t\t{',
			'\t\t\t"importer": ".",',
			'\t\t\t"peer": "ethers",',
			'\t\t\t"kind": "missing",',
			'\t\t\t"by": "@typechain/hardhat"',
			'\t\t},',
			'\t\t{',
			'\t\t\t"importer": ".",',
			'\t\t\t"peer": "zod",',
			'\t\t\t"kind": "unmet",',
			'\t\t\t"by": "abitype",',
			'\t\t\t"found": "4"',
			'\t\t},',
			'\t\t{',
			'\t\t\t"importer": "apps/web",',
			'\t\t\t"peer": "@turnkey/viem",',
			'\t\t\t"kind": "unmet",',
			'\t\t\t"by": "@liqpro/liq-turnkey",',
			'\t\t\t"found": "0.14"',
			'\t\t}',
			'\t]',
			'}',
			'',
		].join('\n'),
	);
	// The fields are written in the key order, whatever order the caller built them in.
	const shuffled: PeerEntry = {
		found: '4',
		by: 'abitype',
		kind: 'unmet',
		peer: 'zod',
		importer: '.',
	};
	expect(serializePeersBaseline([shuffled], '{\n  "version": 1,\n  "peers": []\n}\n')).toBe(
		'{\n  "version": 1,\n  "peers": [\n    {\n      "importer": ".",\n      "peer": "zod",\n      "kind": "unmet",\n      "by": "abitype",\n      "found": "4"\n    }\n  ]\n}\n',
	);
	expect(serializePeersBaseline([], '{\n\t"version": 1,\n\t"peers": []\n}\n')).toBe(
		'{\n\t"version": 1,\n\t"peers": []\n}\n',
	);
});

test('baseline: a broken file is a problem, one case per text', () => {
	const file = (peers: unknown[]): string => JSON.stringify({ version: 1, peers });
	const cases: [string, string][] = [
		['{"version":2,"peers":[]}', 'version must be 1'],
		['{"peers":[]}', 'version must be 1'],
		['[]', 'version must be 1'],
		['null', 'version must be 1'],
		['{"version":1}', '"peers" must be an array'],
		['{"version":1,"peers":{}}', '"peers" must be an array'],
		['{"version":1,"peers":[],"x":1}', 'unknown field "x"'],
		[file([{ ...conflictEthers, found: '6' }]), 'peers[0] is not a valid entry'],
		[
			file([{ importer: '.', peer: 'zod', kind: 'unmet', by: 'abitype' }]),
			'peers[0] is not a valid entry',
		],
		[file([{ ...unmetZod4, importer: '' }]), 'peers[0] is not a valid entry'],
		[file([{ ...unmetZod4, peer: '' }]), 'peers[0] is not a valid entry'],
		[file([{ ...unmetZod4, found: '' }]), 'peers[0] is not a valid entry'],
		[file([{ ...unmetZod4, found: 4 }]), 'peers[0] is not a valid entry'],
		[file([{ ...unmetZod4, extra: 'x' }]), 'peers[0] is not a valid entry'],
		[file([unmetZod4, { ...missingEthers, by: 7 }]), 'peers[1] is not a valid entry'],
		[file([unmetZod4, { ...missingEthers, extra: 'x' }]), 'peers[1] is not a valid entry'],
		[file([{ importer: '.', peer: 'zod', kind: 'constructor' }]), 'peers[0] is not a valid entry'],
		[file(['zod']), 'peers[0] is not a valid entry'],
		[file([unmetZod4, { ...unmetZod4 }]), 'peers[1] repeats an earlier entry'],
	];
	expect(cases.map(([text]) => parsePeersBaseline(text))).toStrictEqual(
		cases.map(([, problem]) => ({ problem })),
	);
	const broken = parsePeersBaseline('{');
	expect('problem' in broken && broken.problem).toStartWith('not JSON: ');
});

test('comparePeers: new is added, gone is stale, a patch inside the line is neither', () => {
	const baseline: PeerEntry[] = [unmetZod4, unmetViem];
	const zodAt = (foundVersion: string): Importer => ({
		bad: {
			zod: [
				{ parents: [by('abitype', '1.0.8')], optional: true, wantedRange: '^3.22.0', foundVersion },
			],
		},
	});
	const current = issuesOf({
		'.': zodAt('4.4.3'),
		'apps/web': {
			bad: {
				'@turnkey/sdk-browser': [
					{
						parents: [by('@liqpro/liq-turnkey', '2.1.0')],
						optional: false,
						wantedRange: '^8.2.1',
						foundVersion: '6.0.0',
					},
				],
			},
		},
	});
	expect(comparePeers(current, baseline)).toStrictEqual({
		added: [
			{
				entry: {
					importer: 'apps/web',
					peer: '@turnkey/sdk-browser',
					kind: 'unmet',
					by: '@liqpro/liq-turnkey',
					found: '6',
				},
				detail: '@liqpro/liq-turnkey@2.1.0 wants ^8.2.1, found 6.0.0',
			},
		],
		stale: [unmetViem],
	});

	const back = issuesOf({ '.': zodAt('3.25.76') });
	expect(comparePeers(back, [unmetZod4])).toStrictEqual({
		added: [
			{
				entry: { ...unmetZod4, found: '3' },
				detail: 'abitype@1.0.8 wants ^3.22.0, found 3.25.76 (optional)',
			},
		],
		stale: [unmetZod4],
	});
});

test('comparePeers: a version of the declaring package, a pre-release and a patch are silent, 0.14 → 0.15 is a new line', () => {
	const typescript: PeerEntry = {
		importer: '.',
		peer: 'typescript',
		kind: 'unmet',
		by: '@solana/codecs',
		found: '7',
	};
	const lock = (viem: string): Record<string, Importer> => ({
		'.': {
			bad: {
				typescript: [
					{
						parents: [by('@solana/codecs', '5.5.2')],
						optional: true,
						wantedRange: '>=5.3.3',
						foundVersion: '7.1.0',
					},
				],
			},
		},
		'apps/web': {
			bad: {
				'@turnkey/viem': [
					{
						parents: [by('@liqpro/liq-turnkey', '2.1.0')],
						optional: false,
						wantedRange: '^0.14.37',
						foundVersion: viem,
					},
				],
			},
		},
	});
	expect(comparePeers(issuesOf(lock('0.14.50')), [unmetViem, typescript])).toStrictEqual({
		added: [],
		stale: [],
	});
	const moved = comparePeers(issuesOf(lock('0.15.0')), [unmetViem, typescript]);
	expect(moved.added.map((i) => i.entry)).toStrictEqual([{ ...unmetViem, found: '0.15' }]);
	expect(moved.stale).toStrictEqual([unmetViem]);
});

test('comparePeers: added and stale are sorted by key', () => {
	const issue = (entry: PeerEntry): PeerIssue => ({ entry, detail: `d ${entry.peer}` });
	expect(
		comparePeers([issue(unmetViem), issue(unmetZod4), issue(conflictEthers)], [missingEthers]),
	).toStrictEqual({
		added: [issue(conflictEthers), issue(unmetZod4), issue(unmetViem)],
		stale: [missingEthers],
	});
	expect(comparePeers([], [unmetViem, missingEthers, conflictEthers])).toStrictEqual({
		added: [],
		stale: [conflictEthers, missingEthers, unmetViem],
	});
});

test('lowerPeersBaseline: only what still exists stays; nothing new is added', () => {
	const issue = (entry: PeerEntry): PeerIssue => ({ entry, detail: 'd' });
	expect(
		lowerPeersBaseline([unmetZod4, missingEthers], [issue(missingEthers), issue(unmetViem)]),
	).toStrictEqual([missingEthers]);
	expect(
		lowerPeersBaseline(
			[unmetViem, unmetZod4, missingEthers],
			[issue(unmetZod4), issue(conflictEthers), issue(unmetViem)],
		),
	).toStrictEqual([unmetZod4, unmetViem]);
});

test('peersBaselineFile: the baseline file is named after the command', () => {
	expect(peersBaselineFile('stack')).toBe('.stack-peers-baseline.json');
	expect(peersBaselineFile('acme')).toBe('.acme-peers-baseline.json');
});

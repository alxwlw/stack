import { expect, test } from 'bun:test';

import type { Finding } from './findings.ts';
import { type PeerEntry, type PeerIssue, peersBaselineFile, type PeersRun } from './peers.ts';
import { checkPeers, peersGroup, readPeers } from './peers-rule.ts';
import { loadRepo, LOCKFILE, type Read, type Repo, repoFromSnapshot } from './repo.ts';
import { fakePeersReader, groupContext, repoDir, testCanon } from './testkit.ts';
import { ACME_SETTINGS, TEST_SETTINGS } from './testkit-sources.ts';

const PEERS_FILE = peersBaselineFile(TEST_SETTINGS.command);

// A Repo from a snapshot: pnpm-lock.yaml is there unless said otherwise; the baseline is records or raw text.
function repoWith(
	baseline?: readonly PeerEntry[] | string,
	{ lock = true }: { lock?: boolean } = {},
): Repo {
	const snapshot = new Map<string, Read>([['package.json', { text: '{}' }]]);
	if (lock) snapshot.set(LOCKFILE, { text: 'lockfileVersion: x\n' });
	if (baseline !== undefined) {
		const text =
			typeof baseline === 'string' ? baseline : JSON.stringify({ version: 1, peers: baseline });
		snapshot.set(PEERS_FILE, { text });
	}
	return repoFromSnapshot(snapshot, PEERS_FILE);
}

const UNMET: PeerIssue = {
	entry: { importer: '.', peer: 'peer', kind: 'unmet', by: 'decl', found: '1' },
	detail: 'decl@1.0.0 wants ^2.0.0, found 1.0.0',
};
const MISSING: PeerIssue = {
	entry: { importer: 'packages/a', peer: 'react', kind: 'missing', by: 'ui-kit' },
	detail: 'ui-kit@3.1.0 wants ^19.0.0, none installed (optional)',
};

const NO_LOCK: Finding = {
	code: 'peers-unavailable',
	target: 'pnpm peers check',
	message: 'no pnpm-lock.yaml',
};

// The answer of `pnpm peers check --lockfile-only --json` with one bad record, in the shape of real pnpm.
const ONE_BAD = JSON.stringify({
	'.': {
		bad: {
			peer: [
				{
					parents: [{ name: 'decl', version: '1.0.0' }],
					optional: false,
					wantedRange: '^2.0.0',
					foundVersion: '1.0.0',
					resolvedFrom: [],
				},
			],
		},
		missing: {},
		conflicts: [],
		intersections: {},
	},
});

const CLEAN_RUN: PeersRun = { status: 0, signal: null, stdout: '{}', stderr: '' };

test('readPeers: without pnpm-lock.yaml the port is not called, the outcome is unavailable', () => {
	const port = fakePeersReader(CLEAN_RUN);
	expect(readPeers(repoWith(undefined, { lock: false }), '/r', port.read)).toStrictEqual({
		unavailable: 'no pnpm-lock.yaml',
	});
	expect(port.calls).toStrictEqual([]);
});

test('readPeers: with pnpm-lock.yaml the port is called in the repository root', () => {
	const port = fakePeersReader(CLEAN_RUN);
	expect(readPeers(repoWith(), '/r', port.read)).toStrictEqual({ issues: [] });
	expect(port.calls).toStrictEqual(['/r']);
});

test("peersGroup: the rule's findings follow the port's answer, there are no notes", () => {
	const port = fakePeersReader({ status: 1, signal: null, stdout: ONE_BAD, stderr: '' });
	expect(peersGroup(groupContext(repoWith()), port.read)).toStrictEqual({
		findings: [
			{
				code: 'peer-dependency',
				target: 'peer in .',
				message: 'decl@1.0.0 wants ^2.0.0, found 1.0.0; not in .stack-peers-baseline.json',
			},
		],
		notes: [],
	});
});

test('peersGroup: without pnpm-lock.yaml it reports peers-unavailable', () => {
	const port = fakePeersReader(CLEAN_RUN);
	expect(peersGroup(groupContext(repoWith(undefined, { lock: false })), port.read)).toStrictEqual({
		findings: [NO_LOCK],
		notes: [],
	});
});

test('the unavailable outcome is one finding with that reason', () => {
	const unavailable = { unavailable: 'pnpm peers check exited with 2: ERR_PNPM_BOOM nope' };
	const expected: Finding[] = [
		{
			code: 'peers-unavailable',
			target: 'pnpm peers check',
			message: 'pnpm peers check exited with 2: ERR_PNPM_BOOM nope',
		},
	];
	expect(checkPeers(repoWith(), unavailable, 'stack')).toStrictEqual(expected);
	// A pnpm failure is reported with a broken baseline too: the loader gives its finding, the rule its own.
	expect(checkPeers(repoWith('{'), unavailable, 'stack')).toStrictEqual(expected);
});

test('without a baseline every record gives peer-dependency', () => {
	expect(checkPeers(repoWith(), { issues: [MISSING, UNMET] }, 'stack')).toStrictEqual([
		{
			code: 'peer-dependency',
			target: 'peer in .',
			message: 'decl@1.0.0 wants ^2.0.0, found 1.0.0; not in .stack-peers-baseline.json',
		},
		{
			code: 'peer-dependency',
			target: 'react in packages/a',
			message:
				'ui-kit@3.1.0 wants ^19.0.0, none installed (optional); not in .stack-peers-baseline.json',
		},
	]);
});

test('a baseline record that is gone is stale-peer-baseline', () => {
	const baseline: PeerEntry[] = [
		{ importer: '.', peer: 'zod', kind: 'unmet', by: 'abitype', found: '4' },
		{ importer: '.', peer: 'viem', kind: 'conflict' },
		{ importer: 'packages/b', peer: 'react', kind: 'missing', by: 'ui-kit' },
	];
	expect(checkPeers(repoWith(baseline), { issues: [] }, 'stack')).toStrictEqual([
		{
			code: 'stale-peer-baseline',
			target: 'viem in .',
			message: 'recorded conflict is gone; drop it with: stack peers-baseline',
		},
		{
			code: 'stale-peer-baseline',
			target: 'zod in .',
			message: 'recorded unmet by abitype (found 4) is gone; drop it with: stack peers-baseline',
		},
		{
			code: 'stale-peer-baseline',
			target: 'react in packages/b',
			message: 'recorded missing by ui-kit is gone; drop it with: stack peers-baseline',
		},
	]);
});

test('new and stale together: all peer-dependency first, then all stale-peer-baseline', () => {
	const stale: PeerEntry = { importer: '.', peer: 'abc', kind: 'conflict' };
	const codes = checkPeers(repoWith([stale]), { issues: [UNMET, MISSING] }, 'stack').map((f) => [
		f.code,
		f.target,
	]);
	expect(codes).toStrictEqual([
		['peer-dependency', 'peer in .'],
		['peer-dependency', 'react in packages/a'],
		['stale-peer-baseline', 'abc in .'],
	]);
});

test('a baseline that does not parse is not compared, the loader gives the finding', () => {
	const broken = repoWith('{"version":1,"peers":[{}]}');
	expect(checkPeers(broken, { issues: [UNMET] }, 'stack')).toStrictEqual([]);
	expect(broken.unreadable.map((f) => [f.code, f.target])).toStrictEqual([
		['unreadable-file', '.stack-peers-baseline.json'],
	]);
	// A read failure is the same case: the file is there, but there are no records.
	const unread = repoFromSnapshot(
		new Map<string, Read>([
			[LOCKFILE, { text: 'lockfileVersion: x\n' }],
			[PEERS_FILE, { failed: new Error('EACCES') }],
		]),
		PEERS_FILE,
	);
	expect(checkPeers(unread, { issues: [UNMET] }, 'stack')).toStrictEqual([]);
	expect(unread.unreadable).toHaveLength(1);
});

test('everything in the baseline gives no findings', () => {
	const repo = repoWith([MISSING.entry, UNMET.entry]);
	expect(checkPeers(repo, { issues: [UNMET, MISSING] }, 'stack')).toStrictEqual([]);
	// An empty baseline is a baseline too: with no records nothing can go stale.
	expect(checkPeers(repoWith([]), { issues: [] }, 'stack')).toStrictEqual([]);
});

test("checkPeers and peersGroup: the command in the stale hint is the parameter and the context canon's settings", () => {
	const stale: PeerEntry[] = [{ importer: '.', peer: 'viem', kind: 'conflict' }];
	expect(checkPeers(repoWith(stale), { issues: [] }, 'acme').at(-1)?.message).toEndWith(
		'drop it with: acme peers-baseline',
	);
	const acme = groupContext(repoWith(stale), { canon: testCanon({ settings: ACME_SETTINGS }) });
	const port = fakePeersReader(CLEAN_RUN);
	expect(peersGroup(acme, port.read).findings.at(-1)?.message).toEndWith(
		'drop it with: acme peers-baseline',
	);
});

test('a foreign canon: loadRepo reads .acme-peers-baseline.json, the finding names it, .stack-peers-baseline.json is an ordinary file', () => {
	const acme = testCanon({ rules: ['peers'], settings: ACME_SETTINGS });
	const entries = JSON.stringify({ version: 1, peers: [MISSING.entry] });
	const own = loadRepo(
		repoDir({ 'package.json': '{}', '.acme-peers-baseline.json': entries }),
		acme,
	);
	expect(own.peersBaseline).toStrictEqual([MISSING.entry]);
	expect(checkPeers(own, { issues: [UNMET, MISSING] }, 'acme').map((f) => f.message)).toStrictEqual(
		['decl@1.0.0 wants ^2.0.0, found 1.0.0; not in .acme-peers-baseline.json'],
	);
	// A file with the stack name is just a file to a foreign canon: there is no baseline, the findings name the acme file.
	const foreign = loadRepo(
		repoDir({ 'package.json': '{}', '.stack-peers-baseline.json': entries }),
		acme,
	);
	expect(foreign.peersBaseline).toBeUndefined();
	expect(foreign.unreadable).toStrictEqual([]);
	expect(checkPeers(foreign, { issues: [MISSING] }, 'acme').map((f) => f.message)).toStrictEqual([
		'ui-kit@3.1.0 wants ^19.0.0, none installed (optional); not in .acme-peers-baseline.json',
	]);
});

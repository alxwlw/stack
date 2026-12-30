import { existsSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { PeerEntry, PeersReader, PeersRun } from './peers.ts';
import { peersBaseline, type PeersBaselineResult } from './peers-baseline.ts';
import { repoDir, testCanon } from './testkit.ts';
import { ACME_SETTINGS } from './testkit-sources.ts';

// A foreign canon that offers the peers group: without it peers-baseline refuses at the canon level.
const ACME_WITH_PEERS_GROUP = {
	...ACME_SETTINGS,
	groups: [...ACME_SETTINGS.groups, 'peers' as const],
};

const CANON = testCanon({ rules: ['peers'] });
const FILE = '.stack-peers-baseline.json';

// Plan entries: A is an unmet zod from abitype (found 4.4.3 → line 4), B a missing ethers from
// @typechain/hardhat, C a conflict on react. Literals, not the output of the code under test.
const A: PeerEntry = { importer: '.', peer: 'zod', kind: 'unmet', by: 'abitype', found: '4' };
const B: PeerEntry = { importer: '.', peer: 'ethers', kind: 'missing', by: '@typechain/hardhat' };
const C: PeerEntry = { importer: '.', peer: 'react', kind: 'conflict' };

const REC_A = {
	parents: [{ name: 'abitype', version: '1.0.8' }],
	optional: true,
	wantedRange: '^3 >=3.22.0',
	foundVersion: '4.4.3',
	resolvedFrom: [],
};
const REC_B = {
	parents: [{ name: '@typechain/hardhat', version: '9.1.0' }],
	optional: false,
	wantedRange: '^6.1.0',
};

// A pnpm answer with the given entries: bad zod (A), missing ethers (B), conflicts react (C).
function pnpmRun(...entries: PeerEntry[]): PeersRun {
	const has = (e: PeerEntry): boolean => entries.includes(e);
	const json = {
		'.': {
			bad: has(A) ? { zod: [REC_A] } : {},
			missing: has(B) ? { ethers: [REC_B] } : {},
			conflicts: has(C) ? ['react'] : [],
			intersections: {},
		},
	};
	return { status: entries.length ? 1 : 0, signal: null, stdout: JSON.stringify(json), stderr: '' };
}

// A fake port: counts calls and returns the given result.
function port(run: PeersRun): { read: PeersReader; calls: () => number } {
	let n = 0;
	return {
		read: () => {
			n += 1;
			return run;
		},
		calls: () => n,
	};
}

// Baseline text built independently of serializePeersBaseline.
const baselineText = (entries: PeerEntry[], indent: string = '\t'): string =>
	`${JSON.stringify({ version: 1, peers: entries }, null, indent)}\n`;

// A repo with a lock (unless said otherwise) and a baseline (if given).
function repo(baseline?: string, { lock = true }: { lock?: boolean } = {}): string {
	const files: Record<string, string> = { 'package.json': '{}' };
	if (lock) files['pnpm-lock.yaml'] = 'lockfileVersion: x\n';
	if (baseline !== undefined) files[FILE] = baseline;
	return repoDir(files);
}

const read = (dir: string): string => readFileSync(join(dir, FILE), 'utf8');

// A modification time in the past: a file the command does not write keeps it.
const PAST = 1_000_000_000;
function backdate(dir: string): void {
	utimesSync(join(dir, FILE), PAST, PAST);
}
const untouched = (dir: string): boolean => statSync(join(dir, FILE)).mtimeMs === PAST * 1000;

test('init: writes all current entries, sorted, with a tab; a second init gives code 2, the file unchanged', () => {
	const dir = repo();
	const p = port(pnpmRun(A, B));
	expect(peersBaseline(dir, CANON, 'init', p.read)).toStrictEqual({
		code: 0,
		out: ['wrote .stack-peers-baseline.json: 2 entr(ies)'],
		err: [],
	});
	expect(read(dir)).toBe(
		'{\n\t"version": 1,\n\t"peers": [\n' +
			'\t\t{\n\t\t\t"importer": ".",\n\t\t\t"peer": "ethers",\n\t\t\t"kind": "missing",\n\t\t\t"by": "@typechain/hardhat"\n\t\t},\n' +
			'\t\t{\n\t\t\t"importer": ".",\n\t\t\t"peer": "zod",\n\t\t\t"kind": "unmet",\n\t\t\t"by": "abitype",\n\t\t\t"found": "4"\n\t\t}\n' +
			'\t]\n}\n',
	);
	backdate(dir);
	const before = read(dir);
	expect(peersBaseline(dir, CANON, 'init', p.read)).toStrictEqual({
		code: 2,
		out: [],
		err: ['.stack-peers-baseline.json already exists'],
	});
	expect(read(dir)).toBe(before);
	expect(untouched(dir)).toBe(true);
	expect(p.calls()).toBe(1);
});

test('lower: a fixed entry leaves, the file is rewritten, the output has -1 fixed', () => {
	const dir = repo(baselineText([A, B]));
	expect(peersBaseline(dir, CANON, 'lower', port(pnpmRun(B)).read)).toStrictEqual({
		code: 0,
		out: ['wrote .stack-peers-baseline.json: 1 entr(ies) (-1 fixed, +0 new)'],
		err: [],
	});
	expect(read(dir)).toBe(baselineText([B]));
});

test('lower: a new entry gives code 1, new: lines and the --allow-grow hint, the file untouched', () => {
	const dir = repo(baselineText([A]));
	backdate(dir);
	expect(peersBaseline(dir, CANON, 'lower', port(pnpmRun(A, B)).read)).toStrictEqual({
		code: 1,
		out: [],
		err: [
			'new: ethers in . — @typechain/hardhat@9.1.0 wants ^6.1.0, none installed',
			'1 new entr(ies) — fix them or pass --allow-grow',
		],
	});
	expect(read(dir)).toBe(baselineText([A]));
	expect(untouched(dir)).toBe(true);
});

test('grow: a new entry is accepted, the output has +1 new', () => {
	const dir = repo(baselineText([A]));
	expect(peersBaseline(dir, CANON, 'grow', port(pnpmRun(A, B)).read)).toStrictEqual({
		code: 0,
		out: ['wrote .stack-peers-baseline.json: 2 entr(ies) (-0 fixed, +1 new)'],
		err: [],
	});
	expect(read(dir)).toBe(baselineText([B, A]));
});

test('grow: a fixed entry leaves too, the file holds exactly the current ones', () => {
	const dir = repo(baselineText([A, B]));
	expect(peersBaseline(dir, CANON, 'grow', port(pnpmRun(B, C)).read)).toStrictEqual({
		code: 0,
		out: ['wrote .stack-peers-baseline.json: 2 entr(ies) (-1 fixed, +1 new)'],
		err: [],
	});
	expect(read(dir)).toBe(baselineText([B, C]));
});

test('drop-fixed: removes the fixed, neither adds the new nor blocks on it; nothing to remove: file untouched, no output', () => {
	const dir = repo(baselineText([A, B]));
	const p = port(pnpmRun(B, C));
	expect(peersBaseline(dir, CANON, 'drop-fixed', p.read)).toStrictEqual({
		code: 0,
		out: ['dropped 1 fixed entr(ies) from .stack-peers-baseline.json'],
		err: [],
	});
	expect(read(dir)).toBe(baselineText([B]));
	backdate(dir);
	expect(peersBaseline(dir, CANON, 'drop-fixed', p.read)).toStrictEqual({
		code: 0,
		out: [],
		err: [],
	});
	expect(read(dir)).toBe(baselineText([B]));
	expect(untouched(dir)).toBe(true);
});

test('drop-fixed: no file or the group off gives code 0, the port is not called', () => {
	const quiet: PeersBaselineResult = { code: 0, out: [], err: [] };
	const noFile = repo();
	const p = port(pnpmRun(A));
	expect(peersBaseline(noFile, CANON, 'drop-fixed', p.read)).toStrictEqual(quiet);
	expect(existsSync(join(noFile, FILE))).toBe(false);
	const groupOff = repo(baselineText([A, B]));
	backdate(groupOff);
	expect(peersBaseline(groupOff, testCanon(), 'drop-fixed', p.read)).toStrictEqual(quiet);
	expect(untouched(groupOff)).toBe(true);
	expect(p.calls()).toBe(0);
});

test('group off: init, lower and grow give code 2, the message names with, the port is not called', () => {
	const p = port(pnpmRun(A));
	for (const mode of ['init', 'lower', 'grow'] as const) {
		expect(peersBaseline(repo(), testCanon(), mode, p.read)).toStrictEqual({
			code: 2,
			out: [],
			err: ['peers-baseline needs "peers" in "with" of .stack.jsonc'],
		});
	}
	expect(p.calls()).toBe(0);
});

test('lower and grow without a file: code 2 with the --init hint, no file created, port not called', () => {
	const p = port(pnpmRun(A));
	for (const mode of ['lower', 'grow'] as const) {
		const dir = repo();
		expect(peersBaseline(dir, CANON, mode, p.read)).toStrictEqual({
			code: 2,
			out: [],
			err: ['no .stack-peers-baseline.json: run stack peers-baseline --init'],
		});
		expect(existsSync(join(dir, FILE))).toBe(false);
	}
	expect(p.calls()).toBe(0);
});

test('broken baseline: code 2 with the parse reason, file untouched, port not called', () => {
	const p = port(pnpmRun(A));
	for (const mode of ['init', 'lower', 'grow', 'drop-fixed'] as const) {
		const dir = repo('{"version":2,"peers":[]}\n');
		backdate(dir);
		expect(peersBaseline(dir, CANON, mode, p.read)).toStrictEqual({
			code: 2,
			out: [],
			err: ['.stack-peers-baseline.json does not parse: version must be 1'],
		});
		expect(read(dir)).toBe('{"version":2,"peers":[]}\n');
		expect(untouched(dir)).toBe(true);
	}
	expect(p.calls()).toBe(0);
});

test('no pnpm-lock.yaml: code 1 no pnpm-lock.yaml, the port is not called', () => {
	const p = port(pnpmRun(A));
	const dir = repo(undefined, { lock: false });
	expect(peersBaseline(dir, CANON, 'init', p.read)).toStrictEqual({
		code: 1,
		out: [],
		err: ['no pnpm-lock.yaml'],
	});
	expect(existsSync(join(dir, FILE))).toBe(false);
	expect(p.calls()).toBe(0);
});

test('pnpm unavailable: code 1 with the reason, the file untouched', () => {
	const dir = repo(baselineText([A]));
	backdate(dir);
	const p = port({ error: 'spawn pnpm ENOENT' });
	expect(peersBaseline(dir, CANON, 'lower', p.read)).toStrictEqual({
		code: 1,
		out: [],
		err: ['pnpm peers check did not start: spawn pnpm ENOENT'],
	});
	expect(read(dir)).toBe(baselineText([A]));
	expect(untouched(dir)).toBe(true);
	expect(p.calls()).toBe(1);
});

test('a file indented with two spaces keeps two spaces after lower', () => {
	const dir = repo(baselineText([A, B], '  '));
	expect(peersBaseline(dir, CANON, 'lower', port(pnpmRun(B)).read).code).toBe(0);
	expect(read(dir)).toBe(baselineText([B], '  '));
});

test('a foreign canon: messages name its command and settings file', () => {
	const acme = testCanon({ settings: ACME_WITH_PEERS_GROUP });
	const p = port(pnpmRun(A));
	expect(peersBaseline(repo(), acme, 'lower', p.read)).toStrictEqual({
		code: 2,
		out: [],
		err: ['peers-baseline needs "peers" in "with" of .acme.jsonc'],
	});
	const withPeers = testCanon({ rules: ['peers'], settings: ACME_WITH_PEERS_GROUP });
	expect(peersBaseline(repo(), withPeers, 'lower', p.read).err).toStrictEqual([
		'no .acme-peers-baseline.json: run acme peers-baseline --init',
	]);
	expect(p.calls()).toBe(0);
});

test('a foreign canon: the baseline file is named after its command; .stack-peers-baseline.json is an ordinary file', () => {
	const acme = testCanon({ rules: ['peers'], settings: ACME_WITH_PEERS_GROUP });
	const ACME_FILE = '.acme-peers-baseline.json';
	const p = port(pnpmRun(A));
	const dir = repoDir({
		'package.json': '{}',
		'pnpm-lock.yaml': 'lockfileVersion: x\n',
		[FILE]: '{"version":2,"peers":[]}\n',
	});
	// A foreign file named after stack is not the baseline: init does not see it and writes its own.
	expect(peersBaseline(dir, acme, 'init', p.read)).toStrictEqual({
		code: 0,
		out: [`wrote ${ACME_FILE}: 1 entr(ies)`],
		err: [],
	});
	expect(readFileSync(join(dir, ACME_FILE), 'utf8')).toBe(baselineText([A]));
	expect(readFileSync(join(dir, FILE), 'utf8')).toBe('{"version":2,"peers":[]}\n');
	expect(peersBaseline(dir, acme, 'init', p.read)).toStrictEqual({
		code: 2,
		out: [],
		err: [`${ACME_FILE} already exists`],
	});
	// An unreadable baseline of a foreign canon is reported under its own file name.
	writeFileSync(join(dir, ACME_FILE), '{"version":2,"peers":[]}\n');
	expect(peersBaseline(dir, acme, 'lower', p.read).err).toStrictEqual([
		`${ACME_FILE} does not parse: version must be 1`,
	]);
	// drop-fixed writes that same file.
	writeFileSync(join(dir, ACME_FILE), baselineText([A, B]));
	expect(peersBaseline(dir, acme, 'drop-fixed', port(pnpmRun(A)).read).out).toStrictEqual([
		`dropped 1 fixed entr(ies) from ${ACME_FILE}`,
	]);
});

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { blockFile } from './block.ts';
import { check, syncRepo } from './check.ts';
import { addressOf, type Exception, exceptionProblem, isHeld, resolve } from './exceptions.ts';
import type { Finding, FindingCode } from './findings.ts';
import { loadRepo } from './repo.ts';
import { repoDir, testCanon } from './testkit.ts';

const drift: Finding = {
	code: 'file-drift',
	target: '.editorconfig',
	message: 'm',
	file: '.editorconfig',
};
const missing: Finding = {
	code: 'file-missing',
	target: '.gitleaks.toml',
	message: 'm',
	file: '.gitleaks.toml',
};
const devReact: Finding = {
	code: 'catalog-drift',
	target: 'catalogs.dev.react',
	message: 'm',
	catalog: 'dev',
	name: 'react',
};
const libsReact: Finding = {
	code: 'catalog-missing',
	target: 'catalogs.libs.react',
	message: 'm',
	catalog: 'libs',
	name: 'react',
};
const inlineReact: Finding = {
	code: 'inline-version',
	target: 'packages/app/package.json:react',
	message: 'm',
	name: 'react',
};
const inlineZod: Finding = {
	code: 'inline-version',
	target: 'packages/app/package.json:zod',
	message: 'm',
	name: 'zod',
};
const pm: Finding = {
	code: 'package-manager',
	target: 'package.json:packageManager',
	message: 'm',
};
const staleF: Finding = { code: 'stale-exception', target: '.prototools', message: 'm' };
const dependabot: Finding = {
	code: 'dependabot-config',
	target: '.github/dependabot.yml',
	message: 'm',
};
const engines: Finding = {
	code: 'engines-node',
	target: 'package.json:engines.node',
	message: 'm',
};
const unreadable: Finding = {
	code: 'unreadable-file',
	target: 'packages/app/package.json',
	message: 'm',
};

const onEditorconfig: Exception = { file: '.editorconfig', reason: 'historical indent' };
const onGitleaks: Exception = { file: '.gitleaks.toml', reason: 'temporarily without the file' };
const onLibsReact: Exception = {
	catalog: 'libs',
	name: 'react',
	reason: 'migration from React 18',
};

// Each row checks both sides of one decision: a finding gets suppressedBy exactly when
// the exception is not counted as stale.
const table: [string, Finding, Exception, boolean][] = [
	['file holds file-drift of its file', drift, onEditorconfig, true],
	['file holds file-missing of its file', missing, onGitleaks, true],
	['file does not hold another file', missing, onEditorconfig, false],
	['file does not hold a catalog entry', devReact, onEditorconfig, false],
	['file does not hold inline-version', inlineReact, onEditorconfig, false],
	['catalog+name holds its catalog entry', libsReact, onLibsReact, true],
	['catalog+name does not hold the same package in another catalog', devReact, onLibsReact, false],
	[
		'catalog+name holds inline-version of the same package from any catalog',
		inlineReact,
		onLibsReact,
		true,
	],
	['catalog+name does not hold inline-version of another package', inlineZod, onLibsReact, false],
	[
		'catalog-missing is not held by an exception of another catalog',
		libsReact,
		{ catalog: 'dev', name: 'react', reason: 'r' },
		false,
	],
	['catalog+name does not hold a file', drift, onLibsReact, false],
	[
		'dependabot-config cannot be suppressed, even when target matches file',
		dependabot,
		{ file: '.github/dependabot.yml', reason: 'r' },
		false,
	],
	[
		'engines-node cannot be suppressed, even when target matches file',
		engines,
		{ file: 'package.json:engines.node', reason: 'r' },
		false,
	],
	[
		'unreadable-file cannot be suppressed, even when target matches file',
		unreadable,
		{ file: 'packages/app/package.json', reason: 'r' },
		false,
	],
	[
		'package-manager is held by an exception on .prototools',
		pm,
		{ file: '.prototools', reason: 'r' },
		true,
	],
	[
		'package-manager is not held by an exception on package.json',
		pm,
		{ file: 'package.json', reason: 'r' },
		false,
	],
];

const flat = (fs: Finding[], es: Exception[]): Finding[] => {
	const r = resolve(fs, es);
	return [...r.findings, ...r.stale];
};

test.each(table)('%s', (_name, f, e, covered) => {
	const r = resolve([f], [e]);
	const out = [...r.findings, ...r.stale];
	const same = out.find((x) => x.code === f.code && x.target === f.target);
	expect(same?.suppressedBy).toEqual(covered ? e : undefined);
	expect(out.filter((x) => x.code === 'stale-exception')).toHaveLength(covered ? 0 : 1);
});

test('one catalog+name exception holds both the catalog entry and inline-version, and is not stale', () => {
	const out = flat([libsReact, inlineReact, inlineZod], [onLibsReact]);
	expect(out.map((f) => [f.target, f.suppressedBy?.reason])).toEqual([
		['catalogs.libs.react', 'migration from React 18'],
		['packages/app/package.json:react', 'migration from React 18'],
		['packages/app/package.json:zod', undefined],
	]);
});

test("a stale exception is a finding with the exception's address and its reason in the message", () => {
	const out = flat([drift], [onEditorconfig, onGitleaks, onLibsReact]);
	expect(out.map((f) => [f.code, f.target])).toEqual([
		['file-drift', '.editorconfig'],
		['stale-exception', '.gitleaks.toml'],
		['stale-exception', 'catalogs.libs.react'],
	]);
	expect(out[1]?.message).toBe('exception no longer covers anything: temporarily without the file');
	expect(out[2]?.message).toBe('exception no longer covers anything: migration from React 18');
});

test('a copy of an exception holds like the original: decided by content, not by reference', () => {
	const out = flat([drift], [{ ...onEditorconfig }]);
	expect(out).toHaveLength(1);
	expect(out[0]?.suppressedBy).toEqual(onEditorconfig);
});

// Formerly everything find did not return counted as stale: the second of two exceptions on one finding
// went to stale-exception. Now stale means "covers no finding", and both of these cover one.
test('two exceptions on one finding: the first holds it, the second is not counted stale', () => {
	const twin: Exception = { ...onEditorconfig, reason: 'a second excuse' };
	const out = flat([drift], [onEditorconfig, twin]);
	expect(out.map((f) => [f.code, f.suppressedBy?.reason])).toEqual([
		['file-drift', 'historical indent'],
	]);
});

test('the table builds a finding address: subject into the address, none for an unsuppressible one', () => {
	expect(addressOf(drift)).toEqual({ file: '.editorconfig' });
	expect(addressOf(devReact)).toEqual({ catalog: 'dev', name: 'react' });
	expect(addressOf(inlineReact)).toEqual({ name: 'react' });
	expect(addressOf(pm)).toEqual({ file: '.prototools' });
	expect(addressOf(engines)).toBeUndefined();
});

type GroupCode = Extract<
	FindingCode,
	| 'peer-dependency'
	| 'stale-peer-baseline'
	| 'peers-unavailable'
	| 'repo-rules-violation'
	| 'stale-repo-rules-baseline'
	| 'repo-rules-unavailable'
	| 'guardrails-violation'
	| 'guardrails-unavailable'
	| 'workflow-hygiene'
>;

test.each<GroupCode>([
	'peer-dependency',
	'stale-peer-baseline',
	'peers-unavailable',
	'repo-rules-violation',
	'stale-repo-rules-baseline',
	'repo-rules-unavailable',
	'guardrails-violation',
	'guardrails-unavailable',
	'workflow-hygiene',
])('no exception addresses the rule group finding %s', (code) => {
	expect(addressOf({ code, target: 'x', message: 'm' } as Finding)).toBeUndefined();
});

test('nothing holds stale-exception: the finding stays and the exception goes stale too', () => {
	const r = resolve([staleF], [{ file: '.prototools', reason: 'r' }]);
	expect(r.findings).toEqual([staleF]);
	expect(r.stale.map((f) => f.target)).toEqual(['.prototools']);
});

// Each row is one form of the record: is it valid. "Yes" and "no" stand side by side, so the rule
// cannot be met by accepting everything or rejecting everything.
const shapeTable: [string, unknown, boolean][] = [
	['file with a reason is valid', { file: '.editorconfig', reason: 'r' }, true],
	['catalog+name with a reason is valid', { catalog: 'libs', name: 'react', reason: 'r' }, true],
	['an empty file is invalid', { file: '', reason: 'r' }, false],
	['catalog without name is invalid', { catalog: 'libs', reason: 'r' }, false],
	['file together with catalog is invalid', { file: 'a', catalog: 'libs', reason: 'r' }, false],
	['file together with name is invalid', { file: 'a', name: 'react', reason: 'r' }, false],
	['a null catalog counts as present: invalid', { file: 'a', catalog: null, reason: 'r' }, false],
	['no address is invalid', { reason: 'r' }, false],
	['an extra key is invalid', { file: 'a', reason: 'r', note: 'x' }, false],
	['a numeric reason is invalid', { file: 'a', reason: 5 }, false],
	['an empty string reason is invalid', { file: 'a', reason: '' }, false],
	['a string instead of a record is invalid', 'file', false],
	['an array instead of a record is invalid', [], false],
];

test.each(shapeTable)('exception shape: %s', (_name, raw, ok) => {
	expect(exceptionProblem(raw) === undefined).toBe(ok);
});

test('record problem texts: not an object, unknown key, reason, shape, in this order', () => {
	expect(exceptionProblem(null)).toBe('exception must be an object: null');
	expect(exceptionProblem('file')).toBe('exception must be an object: "file"');
	expect(exceptionProblem(['a'])).toBe('exception must be an object: ["a"]');
	// A typo in reason itself: name the unknown key, not the missing reason.
	expect(exceptionProblem({ file: 'a', reson: 'r' })).toBe(
		'exception has unknown key "reson", expected one of: file, catalog, name, rule, reason: {"file":"a","reson":"r"}',
	);
	expect(exceptionProblem({ file: 'a' })).toBe('exception is missing "reason": {"file":"a"}');
	expect(exceptionProblem({ file: 'a', reason: 5 })).toBe(
		'exception "reason" must be a non-empty string: {"file":"a","reason":5}',
	);
	expect(exceptionProblem({ file: 'a', reason: '' })).toBe(
		'exception "reason" must be a non-empty string: {"file":"a","reason":""}',
	);
	// Reason comes before shape.
	expect(exceptionProblem({ file: 'a', name: 'x' })).toBe(
		'exception is missing "reason": {"file":"a","name":"x"}',
	);
	expect(exceptionProblem({ file: 'a', reason: 'r', name: 'x' })).toBe(
		'an exception must address either "file" or a "catalog"+"name" pair: {"file":"a","reason":"r","name":"x"}',
	);
});

const blockCanon = testCanon({
	files: [{ dest: 'AGENTS.md', content: 'text\n', strategy: 'block', satisfiedBy: ['CLAUDE.md'] }],
});

test.each<[string, Record<string, string>, Exception, FindingCode]>([
	[
		'a block not yet appended',
		{ 'CLAUDE.md': '# Own\n' },
		{ file: 'CLAUDE.md', rule: 'file-drift', reason: 'r' },
		'file-drift',
	],
	['a missing file', {}, { file: 'AGENTS.md', reason: 'r' }, 'file-missing'],
	[
		'an old block',
		{ 'CLAUDE.md': blockFile('old\n', 'stack') },
		{ file: 'CLAUDE.md', rule: 'file-drift', reason: 'r' },
		'file-drift',
	],
	[
		'broken markers',
		{ 'CLAUDE.md': '<!-- BEGIN:stack -->\n' },
		{ file: 'CLAUDE.md', rule: 'canon-block', reason: 'r' },
		'canon-block',
	],
])('block: an exception on the file holds %s', (_name, files, exception, code) => {
	const dir = repoDir(files);
	expect(syncRepo(dir, blockCanon, [exception]).applied).toStrictEqual([]);
	for (const path of ['AGENTS.md', 'CLAUDE.md']) {
		const before = files[path];
		expect(existsSync(join(dir, path))).toBe(before !== undefined);
		if (before !== undefined) expect(readFileSync(join(dir, path), 'utf8')).toBe(before);
	}
	const found = check(loadRepo(dir, blockCanon), blockCanon, [exception]).filter(
		(f) => f.code !== 'renovate-preset',
	);
	// Neither stale-exception nor unheld findings: only the held one itself.
	expect(found.map((f) => [f.code, isHeld(f)])).toStrictEqual([[code, true]]);
});

// Declining a block already in the file: an exception alone is not enough, the block goes in the same change.
test('block: a fresh block with an exception is stale-exception, without the block only the held finding', () => {
	const exception: Exception = { file: 'CLAUDE.md', reason: 'r' };
	const findings = (dir: string) =>
		check(loadRepo(dir, blockCanon), blockCanon, [exception])
			.filter((f) => f.code !== 'renovate-preset')
			.map((f) => [f.code, f.target, isHeld(f)]);
	const fresh = repoDir({ 'CLAUDE.md': `# Own\n\n${blockFile('text\n', 'stack')}` });
	expect(findings(fresh)).toStrictEqual([['stale-exception', 'CLAUDE.md', false]]);

	const removed = repoDir({ 'CLAUDE.md': '# Own\n' });
	expect(syncRepo(removed, blockCanon, [exception]).applied).toStrictEqual([]);
	expect(findings(removed)).toStrictEqual([['file-drift', 'CLAUDE.md', true]]);
});

import * as fs from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { check, plan, syncRepo } from './check.ts';
import { loadRepo, MOON_TOOLCHAIN_V1 } from './repo.ts';
import { ioError, repoDir, testCanon, testRepo } from './testkit.ts';

const canon = testCanon();
const FILE = '.moon/toolchains.yml';
const run = (yaml: string | Error | null, exceptions: { file: string; reason: string }[] = []) =>
	check(
		testRepo(canon, { [FILE]: yaml instanceof Error ? { failed: yaml } : yaml }),
		canon,
		exceptions,
	);

test('pnpm: {} and node: {} give no findings', () => {
	expect(run('pnpm: {}\nnode: {}\n')).toEqual([]);
});

test('pnpm.version at another version is a finding with target and message', () => {
	const findings = run("pnpm:\n  version: '9.0.0'\nnode: {}\n");
	expect(findings.map((f) => [f.code, f.target, f.message])).toEqual([
		[
			'moon-toolchain-version',
			'.moon/toolchains.yml:pnpm.version',
			'"9.0.0" pins pnpm a second time — .prototools owns the version; leave it unset (pnpm: {})',
		],
	]);
});

test('a version equal to the .prototools pin is a finding too', () => {
	const findings = run("node:\n  version: '25.4.1'\n");
	expect(findings.map((f) => [f.code, f.target])).toEqual([
		['moon-toolchain-version', '.moon/toolchains.yml:node.version'],
	]);
});

test('a key absent from the canon pins (rust.version) is not a finding; toString does not count as a pin', () => {
	expect(run("rust:\n  version: '1.80.0'\ntoString:\n  version: '1'\n")).toEqual([]);
});

test('several tools give one finding each, a non-string version is not a finding', () => {
	const findings = run("node:\n  version: '24.0.0'\npnpm:\n  version: 10\n");
	expect(findings.map((f) => f.target)).toEqual(['.moon/toolchains.yml:node.version']);
});

test('broken YAML gives one unreadable-file, the rule is silent', () => {
	const findings = run("node:\n  version: '24.0.0'\n  : [\n");
	expect(findings.map((f) => f.code)).toEqual(['unreadable-file']);
	expect(findings[0]?.target).toBe(FILE);
	expect(findings[0]?.message).toStartWith(`${FILE} does not parse: `);
	expect(findings[0]?.message).not.toContain('\n');
});

test('a directory in place of the file (EISDIR) gives one unreadable-file, the rule is silent', () => {
	const findings = run(ioError('EISDIR', 'illegal operation on a directory'));
	expect(findings.map((f) => [f.code, f.target, f.message])).toEqual([
		['unreadable-file', FILE, `${FILE} does not parse: EISDIR: illegal operation on a directory`],
	]);
});

test('an empty file and a non-map give no findings, moonToolchains is an empty map', () => {
	expect(run('')).toEqual([]);
	expect(run('- node\n- pnpm\n')).toEqual([]);
	expect(testRepo(canon, { [FILE]: '- node\n' }).moonToolchains).toEqual({});
	expect(testRepo(canon, { [FILE]: '' }).moonToolchains).toEqual({});
});

test('node: without a value (null) gives no findings', () => {
	expect(run('node:\npnpm:\n')).toEqual([]);
});

test('an exception { file } holds the finding; without a finding it is stale-exception', () => {
	const exception = { file: FILE, reason: 'moon downloads its own node' };
	const held = run("node:\n  version: '24.0.0'\n", [exception]);
	expect(held.map((f) => [f.code, f.suppressedBy?.reason])).toEqual([
		['moon-toolchain-version', 'moon downloads its own node'],
	]);
	expect(run('node: {}\n', [exception]).map((f) => f.code)).toEqual(['stale-exception']);
});

test('sync does not touch .moon/toolchains.yml: the finding is not Drift', () => {
	const yaml = "node:\n  version: '24.0.0'\n";
	expect(plan(testRepo(canon, { [FILE]: yaml }), canon)).toEqual([]);
	const dir = repoDir({
		'package.json': JSON.stringify({ name: 'r', packageManager: 'pnpm@10.99.0' }),
		[FILE]: yaml,
	});
	expect(syncRepo(dir, canon, []).applied).toEqual([]);
	expect(fs.readFileSync(join(dir, FILE), 'utf8')).toBe(yaml);
});

test('loadRepo from disk reads .moon/toolchains.yml', () => {
	const dir = repoDir({
		'package.json': JSON.stringify({ name: 'r', packageManager: 'pnpm@10.99.0' }),
		[FILE]: "pnpm:\n  version: '9.0.0'\n",
	});
	expect(loadRepo(dir, canon).moonToolchains).toEqual({ pnpm: { version: '9.0.0' } });
});

const V1_MESSAGE =
	'moon 2 does not read this file — it reads .moon/toolchains.yml — so nothing in it applies; move the settings still needed there and delete it';
const v1 = (
	files: Record<string, string | null>,
	exceptions: { file: string; reason: string }[] = [],
) => check(testRepo(canon, files), canon, exceptions);

test.each([
	['moon 1 schema', 'node:\n  packageManager: pnpm\n  pnpm:\n    version: 11.1.2\n'],
	['an empty file', ''],
	['invalid YAML', 'node: [\n'],
])('config under the moon 1 name (%s) gives one finding with target and message', (_name, text) => {
	const findings = v1({ [MOON_TOOLCHAIN_V1]: text });
	expect(findings.map((f) => [f.code, f.target, f.message])).toStrictEqual([
		['moon-v1-toolchain', '.moon/toolchain.yml', V1_MESSAGE],
	]);
	expect(findings[0]).toHaveProperty('file', '.moon/toolchain.yml');
});

test('both files: a version in the new one and the old name are two separate findings', () => {
	const findings = v1({
		[FILE]: "node:\n  version: '24.0.0'\n",
		[MOON_TOOLCHAIN_V1]: 'node: {}\n',
	});
	expect(findings.map((f) => f.code)).toStrictEqual([
		'moon-toolchain-version',
		'moon-v1-toolchain',
	]);
});

test('an exception { file } holds moon-v1-toolchain; without the file it is stale-exception', () => {
	const exception = { file: MOON_TOOLCHAIN_V1, reason: 'we stay on moon 1' };
	const held = v1({ [MOON_TOOLCHAIN_V1]: 'node: {}\n' }, [exception]);
	expect(held.map((f) => [f.code, f.suppressedBy?.reason])).toStrictEqual([
		['moon-v1-toolchain', 'we stay on moon 1'],
	]);
	expect(v1({}, [exception]).map((f) => f.code)).toStrictEqual(['stale-exception']);
});

test('an exception on the new name does not hold the old one', () => {
	const findings = v1({ [MOON_TOOLCHAIN_V1]: 'node: {}\n' }, [
		{ file: FILE, reason: 'the wrong file' },
	]);
	expect(
		findings
			.map((f) => [f.code, f.suppressedBy?.reason])
			.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
	).toStrictEqual([
		['moon-v1-toolchain', undefined],
		['stale-exception', undefined],
	]);
});

test('sync does not touch or delete a file under the moon 1 name; from disk it gets into the snapshot', () => {
	const text = 'node:\n  packageManager: pnpm\n';
	expect(plan(testRepo(canon, { [MOON_TOOLCHAIN_V1]: text }), canon)).toStrictEqual([]);
	const dir = repoDir({
		'package.json': JSON.stringify({ name: 'r', packageManager: 'pnpm@10.99.0' }),
		[MOON_TOOLCHAIN_V1]: text,
	});
	expect(loadRepo(dir, canon).paths.has(MOON_TOOLCHAIN_V1)).toBe(true);
	expect(syncRepo(dir, canon, []).applied).toStrictEqual([]);
	expect(fs.readFileSync(join(dir, MOON_TOOLCHAIN_V1), 'utf8')).toBe(text);
});

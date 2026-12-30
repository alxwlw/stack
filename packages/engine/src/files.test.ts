import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { blockFile } from './block.ts';
import { check, plan, syncRepo } from './check.ts';
import { loadRepo } from './repo.ts';
import { planRepo, repoDir, testCanon, testRepo } from './testkit.ts';

const canon = testCanon({
	files: [
		{ dest: '.editorconfig', content: 'root = true\n' },
		{ dest: '.gitleaks.toml', content: '[extend]\n', strategy: 'create-if-absent' },
		{ dest: '.moon/tasks/stack.yml', content: 'tasks: {}\n' },
	],
});

// Apply the plan, as `stack sync` does; returns applied of syncRepo, to pin the fix lines.
function sync(repo: string) {
	return syncRepo(repo, canon, []).applied;
}

// Canon file drift: the other plan rules are silent on the fixture.
const fileDrift = (over: Record<string, string | null>, c = canon) =>
	plan(testRepo(c, over), c).filter((f) => f.code === 'file-drift' || f.code === 'file-missing');

test('a verbatim file is placed (nested path included) and overwritten', () => {
	const repo = repoDir({});
	const first = sync(repo);
	expect(first.map((d) => [d.code, d.fix])).toEqual([
		['file-missing', 'updated .editorconfig'],
		['file-missing', 'seeded .gitleaks.toml'],
		['file-missing', 'updated .moon/tasks/stack.yml'],
	]);
	expect(readFileSync(join(repo, '.editorconfig'), 'utf8')).toBe('root = true\n');
	expect(readFileSync(join(repo, '.moon/tasks/stack.yml'), 'utf8')).toBe('tasks: {}\n');
	writeFileSync(join(repo, '.editorconfig'), 'broken\n');
	const second = sync(repo);
	expect(second.map((d) => [d.code, d.fix])).toEqual([['file-drift', 'updated .editorconfig']]);
	expect(readFileSync(join(repo, '.editorconfig'), 'utf8')).toBe('root = true\n');
});

test('create-if-absent is seeded once and never touched again', () => {
	const repo = repoDir({});
	sync(repo);
	expect(readFileSync(join(repo, '.gitleaks.toml'), 'utf8')).toBe('[extend]\n');
	writeFileSync(join(repo, '.gitleaks.toml'), '[extend]\nlocal = 1\n');
	expect(sync(repo)).toEqual([]);
	expect(readFileSync(join(repo, '.gitleaks.toml'), 'utf8')).toContain('local = 1');
});

test('create-if-absent: foreign content is not drift (by value, without disk)', () => {
	expect(fileDrift({ '.gitleaks.toml': '[extend]\nlocal = 1\n' })).toEqual([]);
});

test('sync is idempotent: the plan is empty after it is applied', () => {
	const repo = repoDir({});
	sync(repo);
	expect(planRepo(repo, canon)).toEqual([]);
});

test('the plan finds absence and drift', () => {
	expect(fileDrift({ '.editorconfig': null }).map((f) => f.code)).toEqual(['file-missing']);
	expect(
		fileDrift({ '.editorconfig': 'broken\n' }).map((f) => [f.code, f.target, f.message]),
	).toEqual([['file-drift', '.editorconfig', '.editorconfig differs from canon']]);
});

test('a finding about a file carries the exception subject: file = dest', () => {
	expect(fileDrift({ '.editorconfig': 'own\n', '.gitleaks.toml': null })).toMatchObject([
		{ code: 'file-drift', file: '.editorconfig' },
		{ code: 'file-missing', file: '.gitleaks.toml' },
	]);
});

test('an empty repository: a file-missing finding per canon file, in canon order', () => {
	expect(
		fileDrift({ '.editorconfig': null, '.gitleaks.toml': null, '.moon/tasks/stack.yml': null }).map(
			(f) => f.target,
		),
	).toEqual(['.editorconfig', '.gitleaks.toml', '.moon/tasks/stack.yml']);
});

// satisfiedBy: seeding a config that has several legitimate names (Renovate looks for renovate.json,
// for renovate.json5 in .github and so on): any existing variant satisfies the seed.
const seedWithAlternatives = testCanon({
	files: [
		{
			dest: 'renovate.json5',
			content: '{}\n',
			strategy: 'create-if-absent',
			satisfiedBy: ['renovate.json', '.github/renovate.json5'],
		},
	],
});

test('create-if-absent with satisfiedBy: an existing alternative path satisfies the seed', () => {
	expect(
		fileDrift(
			{ 'renovate.json5': null, '.github/renovate.json5': '{ extends: [] }\n' },
			seedWithAlternatives,
		),
	).toEqual([]);
});

test('create-if-absent with satisfiedBy: nothing exists, dest is seeded', () => {
	expect(
		fileDrift({ 'renovate.json5': null }, seedWithAlternatives).map((d) => [
			d.code,
			d.target,
			d.fix,
		]),
	).toEqual([['file-missing', 'renovate.json5', 'seeded renovate.json5']]);
	const repo = repoDir({});
	expect(syncRepo(repo, seedWithAlternatives, []).applied.map((d) => d.target)).toEqual([
		'renovate.json5',
	]);
	expect(readFileSync(join(repo, 'renovate.json5'), 'utf8')).toBe('{}\n');
	expect(planRepo(repo, seedWithAlternatives)).toEqual([]);
});

// satisfiedBy belongs to seeding: in a verbatim record the canon owns the content, and an existing
// "alternative" path must not switch off the sync of dest.
test('verbatim with satisfiedBy: an existing satisfiedBy path does not cancel the dest plan', () => {
	const verbatimWithAlternatives = testCanon({
		files: [{ dest: 'renovate.json5', content: '{}\n', satisfiedBy: ['renovate.json'] }],
	});
	expect(
		fileDrift({ 'renovate.json5': null, 'renovate.json': '{}\n' }, verbatimWithAlternatives).map(
			(d) => [d.code, d.target, d.fix],
		),
	).toEqual([['file-missing', 'renovate.json5', 'updated renovate.json5']]);
});

test('planRepo reads the disk: a deleted seed is file-missing', () => {
	const repo = repoDir({});
	sync(repo);
	rmSync(join(repo, '.gitleaks.toml'));
	expect(planRepo(repo, canon).map((d) => d.target)).toEqual(['.gitleaks.toml']);
});

const blockCanon = testCanon({
	files: [{ dest: 'AGENTS.md', content: 'text\n', strategy: 'block', satisfiedBy: ['CLAUDE.md'] }],
});

const BLOCK = blockFile('text\n', 'stack');
const STALE = blockFile('old\n', 'stack');
const OWN = '# Own\n';

// Everything check says about the repository, with fix where sync closes it.
const blockFindings = (dir: string) =>
	check(loadRepo(dir, blockCanon), blockCanon, [])
		// renovate-preset is not about canon files: every fixture without a Renovate config has it.
		.filter((f) => f.code !== 'renovate-preset')
		.map((f) => [f.code, f.target, f.message, 'fix' in f ? f.fix : undefined]);
const read = (dir: string, file: string): string => readFileSync(join(dir, file), 'utf8');
const syncBlock = (dir: string) => syncRepo(dir, blockCanon, []).applied;

test('block: no file at all is file-missing on dest, sync creates only the block', () => {
	const dir = repoDir({});
	expect(blockFindings(dir)).toStrictEqual([
		[
			'file-missing',
			'AGENTS.md',
			'canon file missing: AGENTS.md',
			'created AGENTS.md with the canon block',
		],
	]);
	syncBlock(dir);
	expect(read(dir, 'AGENTS.md')).toBe(BLOCK);
	expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
	expect(planRepo(dir, blockCanon)).toStrictEqual([]);
});

test.each<[string, Record<string, string>, string]>([
	['only satisfiedBy', { 'CLAUDE.md': OWN }, 'CLAUDE.md'],
	['both, dest first', { 'AGENTS.md': OWN, 'CLAUDE.md': OWN }, 'AGENTS.md'],
])('block: no block, the file exists (%s): it is appended to it', (_name, files, target) => {
	const dir = repoDir(files);
	expect(blockFindings(dir)).toStrictEqual([
		['file-drift', target, `${target} has no canon block`, `added the canon block to ${target}`],
	]);
	syncBlock(dir);
	expect(read(dir, target)).toBe(`${OWN}\n${BLOCK}`);
	for (const [file, text] of Object.entries(files)) {
		if (file !== target) expect(read(dir, file)).toBe(text);
	}
	expect(existsSync(join(dir, 'AGENTS.md'))).toBe(target === 'AGENTS.md');
	expect(planRepo(dir, blockCanon)).toStrictEqual([]);
});

test('block: an edit outside the block is not drift', () => {
	const dir = repoDir({ 'AGENTS.md': `# Head\n\n${BLOCK}\ntail\n` });
	expect(blockFindings(dir)).toStrictEqual([]);
});

test('block: the block is in satisfiedBy, the neighbouring dest without it is not touched', () => {
	const dir = repoDir({ 'AGENTS.md': OWN, 'CLAUDE.md': BLOCK });
	expect(blockFindings(dir)).toStrictEqual([]);
});

test('block: old blocks in both files are two findings, sync updates both', () => {
	const dir = repoDir({ 'AGENTS.md': `${STALE}a\n`, 'CLAUDE.md': `c\n\n${STALE}` });
	const differs = (file: string) => [
		'file-drift',
		file,
		`canon block in ${file} differs from canon`,
		`updated the canon block in ${file}`,
	];
	expect(blockFindings(dir)).toStrictEqual([differs('AGENTS.md'), differs('CLAUDE.md')]);
	syncBlock(dir);
	expect(read(dir, 'AGENTS.md')).toBe(`${BLOCK}a\n`);
	expect(read(dir, 'CLAUDE.md')).toBe(`c\n\n${BLOCK}`);
	expect(planRepo(dir, blockCanon)).toStrictEqual([]);
});

const BROKEN = '<!-- BEGIN:stack -->\n';
const broken = (file: string) => [
	'canon-block',
	file,
	'the BEGIN marker has no END marker: fix the markers by hand, or remove them and run "stack sync"',
	undefined,
];

test.each<[string, Record<string, string>, string]>([
	['one file', { 'CLAUDE.md': BROKEN }, 'CLAUDE.md'],
	['neighbour without a block', { 'AGENTS.md': OWN, 'CLAUDE.md': BROKEN }, 'CLAUDE.md'],
	[
		'dest, with satisfiedBy without a block',
		{ 'AGENTS.md': BROKEN, 'CLAUDE.md': OWN },
		'AGENTS.md',
	],
])('block: broken markers (%s) are canon-block, sync writes nothing', (_name, files, target) => {
	const dir = repoDir(files);
	expect(blockFindings(dir)).toStrictEqual([broken(target)]);
	expect(syncBlock(dir)).toStrictEqual([]);
	for (const [file, text] of Object.entries(files)) expect(read(dir, file)).toBe(text);
});

test('block: broken markers in one file do not hold back the old block in another', () => {
	const dir = repoDir({ 'AGENTS.md': BROKEN, 'CLAUDE.md': STALE });
	syncBlock(dir);
	expect(read(dir, 'CLAUDE.md')).toBe(BLOCK);
	expect(read(dir, 'AGENTS.md')).toBe(BROKEN);
});

const unreadable = (file: string) => [
	'canon-block',
	file,
	'cannot be read as a text file, so the canon block has no place',
	undefined,
];

test.each(['AGENTS.md', 'CLAUDE.md'])(
	'block: %s is a directory: canon-block on it, no second file is created',
	(file) => {
		const dir = repoDir({});
		mkdirSync(join(dir, file));
		expect(blockFindings(dir)).toStrictEqual([unreadable(file)]);
		expect(syncBlock(dir)).toStrictEqual([]);
		for (const path of ['AGENTS.md', 'CLAUDE.md']) {
			expect(existsSync(join(dir, path))).toBe(path === file);
		}
	},
);

test('block: dest is a directory beside a readable file: the block is appended there, no canon-block', () => {
	const dir = repoDir({ 'CLAUDE.md': OWN });
	mkdirSync(join(dir, 'AGENTS.md'));
	expect(blockFindings(dir).map(([code, target]) => [code, target])).toStrictEqual([
		['file-drift', 'CLAUDE.md'],
	]);
	syncBlock(dir);
	expect(read(dir, 'CLAUDE.md')).toBe(`${OWN}\n${BLOCK}`);
});

test('block: CLAUDE.md links to AGENTS.md: the link stays a link, one block', () => {
	const dir = repoDir({ 'AGENTS.md': OWN });
	symlinkSync('AGENTS.md', join(dir, 'CLAUDE.md'));
	syncBlock(dir);
	expect(lstatSync(join(dir, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
	expect(read(dir, 'AGENTS.md')).toBe(`${OWN}\n${BLOCK}`);
	expect(planRepo(dir, blockCanon)).toStrictEqual([]);
	// The old block shows under both names: sync also writes through the link.
	writeFileSync(join(dir, 'AGENTS.md'), STALE);
	expect(syncBlock(dir).map((d) => d.target)).toStrictEqual(['AGENTS.md', 'CLAUDE.md']);
	expect(lstatSync(join(dir, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
	expect(read(dir, 'AGENTS.md')).toBe(BLOCK);
});

// Two Cyrillic letters in CP1251: such bytes do not read as UTF-8 without loss.
const CP1251 = Buffer.from([0x23, 0x20, 0xcf, 0xf0, 0x0a]);

test('block: a file not in UTF-8 is canon-block, sync changes no byte', () => {
	const dir = repoDir({});
	writeFileSync(join(dir, 'CLAUDE.md'), CP1251);
	expect(blockFindings(dir)).toStrictEqual([unreadable('CLAUDE.md')]);
	expect(syncBlock(dir)).toStrictEqual([]);
	expect(readFileSync(join(dir, 'CLAUDE.md'))).toStrictEqual(CP1251);
	expect(existsSync(join(dir, 'AGENTS.md'))).toBe(false);
});

test('block: a file not in UTF-8 beside a readable one: the block is appended to the readable one', () => {
	const dir = repoDir({ 'AGENTS.md': OWN });
	writeFileSync(join(dir, 'CLAUDE.md'), CP1251);
	syncBlock(dir);
	expect(read(dir, 'AGENTS.md')).toBe(`${OWN}\n${BLOCK}`);
	expect(readFileSync(join(dir, 'CLAUDE.md'))).toStrictEqual(CP1251);
	expect(blockFindings(dir)).toStrictEqual([]);
});

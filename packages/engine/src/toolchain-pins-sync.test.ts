import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { syncRepo } from './check.ts';
import { readSnapshot } from './repo.ts';
import { repoDir, testCanon } from './testkit.ts';

const PINS = { node: '26.13.1', pnpm: '12.21.0', bun: '1.4.4', proto: '0.64.0' };

const canon = testCanon({ pins: PINS });

const DOCKERFILE =
	'FROM node:26.11.1-alpine AS base\nRUN npm install -g pnpm@11.28.5\nFROM oven/bun:1.4-alpine\n';

const SYNCED =
	'FROM node:26.13.1-alpine AS base\nRUN npm install -g pnpm@12.21.0\nFROM oven/bun:1.4-alpine\n';

const WORKFLOW =
	"jobs:\n  a:\n    steps:\n      - uses: moonrepo/setup-toolchain@v0\n        with:\n          proto-version: '0.60.2'\n";

const HOLD = { file: '.prototools', reason: 'own toolchain' };

const crlf = (text: string) => text.replaceAll('\n', '\r\n');

const read = (dir: string, path: string) => readFileSync(join(dir, path), 'utf8');

test('the snapshot reads Dockerfiles and workflows by the patterns and nothing else', () => {
	const yes = [
		'Dockerfile',
		'apps/api/Dockerfile',
		'apps/api/Dockerfile.dev',
		'scripts/ui.Dockerfile',
		'.github/workflows/ci.yml',
		'.github/workflows/b.yaml',
		'.github/actions/setup/action.yml',
	];
	const no = [
		'apps/api/Dockerfile.dockerignore',
		'apps/api/dockerfile',
		'node_modules/x/Dockerfile',
		'dist/Dockerfile',
		'apps/api/build/Dockerfile',
		'.worktrees/w/Dockerfile',
		'.devcontainer/Dockerfile',
		'.github/workflows/notes.txt',
		'.github/workflows/sub/x.yml',
	];
	const dir = repoDir(Object.fromEntries([...yes, ...no].map((p) => [p, 'x\n'])));
	const snapshot = readSnapshot(dir, testCanon());
	const read = [...snapshot].filter(([, r]) => 'text' in r).map(([p]) => p);
	expect(read.sort()).toStrictEqual([...yes].sort());
});

test('sync on disk with CRLF: only the digits are edited, a second sync is empty', () => {
	const dir = repoDir({
		'apps/api/Dockerfile': crlf(DOCKERFILE),
		'.github/workflows/ci.yml': crlf(WORKFLOW),
	});
	const first = syncRepo(dir, canon, []);
	expect(first.applied.map((d) => d.target)).toStrictEqual([
		'.github/workflows/ci.yml',
		'apps/api/Dockerfile',
	]);
	expect(read(dir, 'apps/api/Dockerfile')).toBe(crlf(SYNCED));
	expect(read(dir, '.github/workflows/ci.yml')).toBe(crlf(WORKFLOW.replace('0.60.2', '0.64.0')));
	expect(syncRepo(dir, canon, []).applied).toStrictEqual([]);
});

const PROTOTOOLS = 'node = "26.13.1"\npnpm = "12.21.0"\n';

const withPrototools = testCanon({
	pins: PINS,
	files: [{ dest: '.prototools', content: PROTOTOOLS }],
});

test('a lagging .prototools: one sync moves both it and the Dockerfile, the second is empty', () => {
	const dir = repoDir({
		'.prototools': 'node = "26.11.1"\npnpm = "11.28.5"\n',
		Dockerfile: DOCKERFILE,
	});
	const first = syncRepo(dir, withPrototools, []);
	expect(first.applied.map((d) => d.code)).toStrictEqual(['file-drift', 'toolchain-pin']);
	expect(read(dir, '.prototools')).toBe(PROTOTOOLS);
	expect(read(dir, 'Dockerfile')).toBe(SYNCED);
	expect(syncRepo(dir, withPrototools, []).applied).toStrictEqual([]);
});

test('a held .prototools: the Dockerfile follows the pins of the file itself', () => {
	const own = 'node = "24.11.0"\npnpm = "12.21.0"\n';
	const dir = repoDir({ '.prototools': own, Dockerfile: 'FROM node:26-slim\n' });
	const { applied, held } = syncRepo(dir, withPrototools, [HOLD]);
	expect(read(dir, 'Dockerfile')).toBe('FROM node:24-slim\n');
	expect(read(dir, '.prototools')).toBe(own);
	expect(applied.map((d) => d.code)).toStrictEqual(['toolchain-pin']);
	expect(held.map((d) => d.code)).toStrictEqual(['file-drift']);
});

test('a file exception: the Dockerfile is untouched, the finding is held', () => {
	const dir = repoDir({ 'apps/api/Dockerfile': DOCKERFILE });
	const { applied, held } = syncRepo(dir, canon, [
		{ file: 'apps/api/Dockerfile', reason: 'image is built elsewhere' },
	]);
	expect(read(dir, 'apps/api/Dockerfile')).toBe(DOCKERFILE);
	expect(applied).toStrictEqual([]);
	expect(held.map((d) => d.code)).toStrictEqual(['toolchain-pin']);
});

test('a canon file with a version key: after sync it holds the canon text, no finding', () => {
	const dest = '.github/workflows/stack-check.yml';
	const owned = testCanon({ pins: PINS, files: [{ dest, content: 'jobs: {}\n' }] });
	const dir = repoDir({ [dest]: WORKFLOW });
	const first = syncRepo(dir, owned, []);
	expect(first.applied.map((d) => d.code)).toStrictEqual(['file-drift']);
	expect(read(dir, dest)).toBe('jobs: {}\n');
	expect(syncRepo(dir, owned, []).applied).toStrictEqual([]);
});

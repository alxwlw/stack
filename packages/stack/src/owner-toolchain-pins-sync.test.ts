import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BARE, repoDir } from '@alxwlw/stack-engine/internal/testkit.ts';
import { expect, test } from 'bun:test';

import { loadCanon } from './testkit-owner.ts';
import { checkDir, initRepo, syncDir } from './testkit-owner-acceptance.ts';

const WORKFLOW =
	"jobs:\n  a:\n    steps:\n      - uses: moonrepo/setup-toolchain@v0\n        with:\n          proto-version: '0.60.2'\n";

const read = (dir: string, path: string) => readFileSync(join(dir, path), 'utf8');

const NODE_PINS = loadCanon({ profile: 'node', with: [], exceptions: [] }).pins;

const bunMinor = NODE_PINS.bun?.split('.').slice(0, 2).join('.') ?? '';

const CLI_DOCKERFILE = `FROM node:1.0.0-slim AS deps\nRUN npm i -g pnpm@1.0.0\nFROM oven/bun:${bunMinor}-alpine\n`;

const CLI_SYNCED = `FROM node:${NODE_PINS.node}-slim AS deps\nRUN npm i -g pnpm@${NODE_PINS.pnpm}\nFROM oven/bun:${bunMinor}-alpine\n`;

const pinLines = (err: string) => err.split('\n').filter((l) => l.startsWith('toolchain-pin: '));

function synced() {
	const dir = repoDir(BARE);
	initRepo(dir);
	syncDir(dir);
	return dir;
}

test('приёмка: check находит копии, sync переписывает, повторный check и sync чисты', async () => {
	expect(bunMinor).toMatch(/^\d+\.\d+$/);
	const dir = synced();
	const path = join(dir, 'apps/api/Dockerfile');
	await Bun.write(path, CLI_DOCKERFILE);
	const checked = checkDir(dir);
	expect(checked.code).toBe(1);
	expect(pinLines(checked.err)).toStrictEqual([
		`toolchain-pin: apps/api/Dockerfile — node 1.0.0 instead of ${NODE_PINS.node} (line 1), pnpm 1.0.0 instead of ${NODE_PINS.pnpm} (line 2): pin copies follow .prototools`,
	]);
	const fixed = syncDir(dir);
	expect(fixed.out).toContain(
		`apps/api/Dockerfile: node 1.0.0 → ${NODE_PINS.node}, pnpm 1.0.0 → ${NODE_PINS.pnpm}`,
	);
	expect(read(dir, 'apps/api/Dockerfile')).toBe(CLI_SYNCED);
	expect(checkDir(dir).code).toBe(0);
	expect(syncDir(dir).out).toContain('canon already up to date');
});

test('приёмка: исключение на файл — check чист и сообщает allowed, sync файл не трогает', async () => {
	const dir = synced();
	const config = read(dir, '.stack.jsonc');
	const hold = '{ "file": "apps/api/Dockerfile", "reason": "image is built elsewhere" }';
	expect(config).toContain('"exceptions"');
	await Bun.write(
		join(dir, '.stack.jsonc'),
		config.replace(/"exceptions"\s*:\s*\[/, (m) => `${m}${hold},`),
	);
	await Bun.write(join(dir, 'apps/api/Dockerfile'), CLI_DOCKERFILE);
	const checked = checkDir(dir);
	expect(checked.code).toBe(0);
	expect(
		checked.err
			.split('\n')
			.filter((l) => l.startsWith('allowed (image is built elsewhere): apps/api/Dockerfile — ')),
	).toHaveLength(1);
	syncDir(dir);
	expect(read(dir, 'apps/api/Dockerfile')).toBe(CLI_DOCKERFILE);
});

test('приёмка: workflow с proto-version — check находит, sync правит только версию', async () => {
	const dir = synced();
	const path = '.github/workflows/build.yml';
	const text = WORKFLOW.replace('0.60.2', '0.0.1');
	await Bun.write(join(dir, path), text);
	const checked = checkDir(dir);
	expect(checked.code).toBe(1);
	expect(pinLines(checked.err)).toHaveLength(1);
	syncDir(dir);
	expect(read(dir, path)).toBe(text.replace("'0.0.1'", `'${NODE_PINS.proto}'`));
	expect(checkDir(dir).code).toBe(0);
});

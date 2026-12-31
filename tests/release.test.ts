// The release of this repository, product only: the engine and repo-rules packages, publish.yml, the canon-publish action and
// docs/release.md. The release commands on temporary trees are tested in packages/engine/src (release, set-version, author).
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse, parseAllDocuments } from 'yaml';

import {
	DEP_FIELDS,
	publishAll,
	type Publisher,
	publishOrder,
	releasePackages,
	WAIT_BUDGET,
} from '../packages/engine/src/release.ts';
import { releaseNotes } from '../packages/engine/src/release-notes.ts';
import { repoDir, ROOT } from '../packages/engine/src/testkit.ts';
import { callsOf, ownWorkflows, WORKFLOWS } from './testkit-calls.ts';

const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

type Manifest = { name: string; version: string } & Record<
	string,
	Record<string, string> | undefined
>;

const manifest = (dir: string): Manifest =>
	JSON.parse(read(`packages/${dir}/package.json`)) as Manifest;
const ENGINE = manifest('engine');
const RULES = manifest('repo-rules');

test('WAIT_BUDGET: the budget of waiting for the registry matches docs/release.md', () => {
	const m = /the job waits \((\d+) attempts, (\d+) s apart\)/.exec(read('docs/release.md'));
	expect(m).not.toBeNull();
	expect(WAIT_BUDGET).toEqual({ attempts: Number(m?.[1]), intervalMs: Number(m?.[2]) * 1000 });
});

// Declarations of this repository's packages in a manifest, across all dependency fields: "<field> <name>" and the specifier.
function ownDeps(of: Manifest): { at: string; spec: string }[] {
	const names = new Set(releasePackages(ROOT).map((p) => p.name));
	return DEP_FIELDS.flatMap((field) =>
		Object.entries(of[field] ?? {})
			.filter(([name]) => names.has(name))
			.map(([name, spec]) => ({ at: `${field} ${name}`, spec })),
	);
}

describe('release consistency', () => {
	test('all packages of the repository are on one version', () => {
		const versions = releasePackages(ROOT).map((p) => p.version);
		expect(versions).toStrictEqual(versions.map(() => ENGINE.version));
		expect(versions.length).toBeGreaterThanOrEqual(2);
	});

	test('of the repository packages the engine declares only repo-rules in dependencies, at exactly its own version', () => {
		expect(ENGINE.version).toBe(RULES.version);
		expect(ownDeps(ENGINE)).toStrictEqual([
			{ at: `dependencies ${RULES.name}`, spec: ENGINE.version },
		]);
	});

	test('pnpm-lock: repo-rules of the engine is taken from the workspace, not from the registry', () => {
		type Lock = { importers: Record<string, { dependencies?: Record<string, unknown> }> };
		// pnpm 12 writes a lockfile of two documents: the environment (packageManager) and the project; the second is needed.
		const lock = parseAllDocuments(read('pnpm-lock.yaml'))
			.map((d) => d.toJS() as Lock)
			.find((d) => d.importers['packages/engine'] !== undefined);
		expect(lock?.importers['packages/engine']?.dependencies?.[RULES.name]).toStrictEqual({
			specifier: ENGINE.version,
			version: 'link:../repo-rules',
		});
	});

	test('repo-rules depends on no package of the repository, the engine included', () => {
		expect(ownDeps(RULES)).toStrictEqual([]);
	});
});

test('the packages of the repository are engine and repo-rules, repo-rules is published before the engine', () => {
	expect(publishOrder(releasePackages(ROOT)).map((p) => p.dir)).toStrictEqual([
		'repo-rules',
		'engine',
	]);
});

test('release notes from the changelogs of this repository: 1.29.0 has the changes of the engine only', () => {
	const notes = releaseNotes(ROOT, 'v1.29.0');
	expect(notes).toStartWith(`## ${ENGINE.name}\n\n### Minor Changes\n`);
	expect(notes).not.toContain(`${RULES.name}\n\n`);
});

// The engine depends on repo-rules at an exact version, so repo-rules goes out first: an interrupted publish leaves no
// engine version in the registry that cannot be installed. A rerun of the same tag publishes the rest.
describe('publish order', () => {
	const product = () => releasePackages(ROOT);

	test('a failure between them: repo-rules is already in the registry, a rerun of the tag publishes the engine', async () => {
		const present = new Set<string>();
		let failing = true;
		const registry: Publisher = {
			has: (name) => Promise.resolve(present.has(name)),
			served: () => Promise.resolve('served'),
			publish(pkg) {
				if (failing && pkg.dir === 'engine') return Promise.reject(new Error('npm failed'));
				present.add(pkg.name);
				return Promise.resolve();
			},
		};
		await expect(publishAll(product(), registry)).rejects.toThrow('npm failed');
		expect([...present]).toStrictEqual([RULES.name]);
		failing = false;
		expect(await publishAll(product(), registry)).toStrictEqual({
			published: [ENGINE.name],
			skipped: [RULES.name],
		});
	});
});

describe('publish.yml and the canon-publish action', () => {
	const action = read('.github/actions/canon-publish/action.yml');
	const publish = read('.github/workflows/publish.yml');
	const lines = (line: string): number =>
		action.split('\n').filter((l) => l.trim() === line).length;

	test('publish.yml publishes through canon-publish.yml', () => {
		expect(publish).toContain('uses: ./.github/workflows/canon-publish.yml');
	});

	test('one line of the action publishes — stack-engine publish', () => {
		expect(lines('run: bun "$ENGINE" publish')).toBe(1);
	});

	test('the tag is checked in the action through stack-engine check-tag', () => {
		expect(lines('run: bun "$ENGINE" check-tag "$GITHUB_REF_NAME"')).toBe(1);
	});

	test('neither the action nor publish.yml lists packages or queries the registry itself', () => {
		for (const text of [publish, action]) {
			expect(text).not.toContain('for p in');
			expect(text).not.toContain('npm view');
			expect(text).not.toContain('"$NPM" view');
		}
	});
});

// The rollout job runs without node_modules (docs/release.md, "Why the rollout job skips install").
test('rollout.ts pulls only node:* and release.ts of the engine', () => {
	const imports = new Bun.Transpiler({ loader: 'ts' })
		.scanImports(read('packages/engine/src/rollout.ts'))
		.map((i) => i.path)
		.filter((p) => !p.startsWith('node:'));
	expect(imports).toStrictEqual(['./release.ts']);
});

// There is no canon here, so a release of this repository rolls out to nobody.
describe('a release rolls out to nobody', () => {
	const own = [...ownWorkflows()];

	test('only the GitHub Release follows a publish by workflow_run', () => {
		expect(own.map(([path]) => path)).toContain(`${WORKFLOWS}publish.yml`);
		const after = own.filter(([, text]) => {
			const { on } = parse(text) as { on?: unknown };
			if (typeof on === 'string') return on === 'workflow_run';
			if (Array.isArray(on)) return on.includes('workflow_run');
			return typeof on === 'object' && on !== null && Object.hasOwn(on, 'workflow_run');
		});
		expect(after.map(([path]) => path)).toStrictEqual([`${WORKFLOWS}github-release.yml`]);
		const calls = after.flatMap(([path, text]) => callsOf(path, text));
		expect(calls.map((c) => c.target)).toStrictEqual([`${WORKFLOWS}canon-github-release.yml`]);
	});

	test('no workflow of this repository calls canon-rollout.yml', () => {
		const calls = own.flatMap(([path, text]) => callsOf(path, text));
		expect(calls.map((c) => c.target)).toContain(`${WORKFLOWS}canon-publish.yml`);
		expect(
			calls.filter((c) => c.target === `${WORKFLOWS}canon-rollout.yml`).map((c) => c.from),
		).toStrictEqual([]);
	});

	test('stack-engine rollout in the repository root refuses before the first request: there is no canon package', () => {
		// The replaced fetch leaves a trace: a rollout that reached a request is visible even without a network.
		const dir = repoDir({
			'fetch.ts': `import { writeFileSync } from 'node:fs';
globalThis.fetch = (async (input: string | URL | Request) => {
	writeFileSync(process.env['REQUESTED'] ?? '', String(input));
	return new Response('[]', { status: 200 });
}) as typeof fetch;
`,
		});
		const requested = join(dir, 'requested');
		const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
		const bin = join(ROOT, 'packages', 'engine', 'src', 'author-bin.mjs');
		const res = Bun.spawnSync(
			[process.execPath, '--preload', join(dir, 'fetch.ts'), bin, 'rollout'],
			{
				cwd: ROOT,
				env: {
					PATH: process.env.PATH ?? '',
					REQUESTED: requested,
					VERSION: 'v1.2.3',
					STACK_BOT_APP_ID: '42',
					STACK_BOT_PRIVATE_KEY: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
				},
				stdout: 'pipe',
				stderr: 'pipe',
			},
		);
		expect(res.stderr.toString()).toContain(
			'no canon package: packages/*/canon/settings.json not found',
		);
		expect(res.exitCode).toBe(1);
		expect(res.stdout.toString()).toBe('');
		expect(existsSync(requested)).toBe(false);
	});
});

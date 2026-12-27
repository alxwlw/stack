import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	BARE,
	git,
	gitRepo,
	isolateGitConfig,
	repoDir,
	shallowPrCheckout,
} from '@alxwlw/stack-engine/internal/testkit.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import {
	checkDir,
	initRepo,
	LOCAL,
	NO_DRIFT,
	PR,
	PUSH,
	REMOVED_LINE,
	rulesPrOrigin as prOrigin,
	rulesRepo,
	syncDir,
	TWO_EXPECTS,
} from './testkit-owner-acceptance.ts';

describe('check с группой repo-rules на настоящем repo-rules', () => {
	const ONLY = "test.only('x', () => {});\n";
	const TWO_DISABLES =
		'// eslint-disable-next-line\nexport const a = 1;\n// eslint-disable-next-line\nexport const b = 2;\n';
	const BASELINE = '.repo-rules-baseline.json';

	let restore: () => void;
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => restore());

	// Ветка PR: удалена одна из двух проверок, коммит не отправлен.
	function removedAssertion(): string {
		const dir = rulesRepo({ 'a.test.ts': TWO_EXPECTS });
		writeFileSync(join(dir, 'a.test.ts'), 'expect(1).toBe(1);\n');
		git(dir, 'add', '-A');
		git(dir, 'commit', '-m', 'drop a check');
		return dir;
	}

	test('приёмка 1: чистый baseline — no drift и пометка о пропуске diff', () => {
		const dir = rulesRepo({ 'src/a.ts': TWO_DISABLES });
		const r = checkDir(dir, { env: LOCAL });
		expect(r.code).toBe(0);
		expect(r.out).toBe(NO_DRIFT);
		expect(r.err).toContain('repo-rules diff: skipped (no --base outside GitHub Actions)');
	});

	test('приёмка 1: новое нарушение и устаревшая запись baseline — код 1', () => {
		const dir = rulesRepo({ 'src/a.ts': TWO_DISABLES });
		writeFileSync(join(dir, 'src/a.ts'), '// eslint-disable-next-line\nexport const a = 1;\n');
		writeFileSync(join(dir, 'c.test.ts'), ONLY);
		git(dir, 'add', '-A');
		const r = checkDir(dir, { env: LOCAL });
		expect(r.code).toBe(1);
		expect(r.err).toContain('repo-rules-violation: c.test.ts:1 — focused-skipped-tests: ');
		expect(r.err).toContain(
			'stale-repo-rules-baseline: src/a.ts — suppression-reason: recorded 2, now 1; lower it with: stack repo-rules baseline',
		);
		expect(r.err).toContain('stack sync does not fix these');
		expect(r.out).not.toContain('canon: no drift');
	});

	test('приёмка 2: PR-джоб сообщает удалённую проверку', () => {
		const dir = removedAssertion();
		const r = checkDir(dir, { env: PR });
		expect(r.code).toBe(1);
		expect(r.err).toContain(REMOVED_LINE);
		expect(r.err).toContain(
			'repo-rules diff: intended? add a commit trailer "Tests-Removed: <reason>" in the range',
		);
	});

	test('приёмка 2: вне PR — пропуск с пометкой, код 0', () => {
		const dir = removedAssertion();
		const r = checkDir(dir, { env: PUSH });
		expect(r.code).toBe(0);
		expect(r.err).toContain('repo-rules diff: skipped (not a pull request)');
		expect(r.out).toBe(NO_DRIFT);
	});

	test('--base локально: с базой — нарушение, без неё — пометка', () => {
		const dir = removedAssertion();
		const withBase = checkDir(dir, { env: LOCAL, base: 'origin/main' });
		expect(withBase.code).toBe(1);
		expect(withBase.err).toContain(REMOVED_LINE);
		const without = checkDir(dir, { env: LOCAL });
		expect(without.code).toBe(0);
		expect(without.err).toContain('skipped (no --base outside GitHub Actions)');
	});

	test('baseline не разбирается — repo-rules-unavailable, не no drift', () => {
		const dir = rulesRepo({});
		writeFileSync(join(dir, BASELINE), 'not json');
		const r = checkDir(dir, { env: LOCAL });
		expect(r.code).toBe(1);
		expect(r.err).toContain('repo-rules-unavailable: repo-rules check — ');
		expect(r.err).toContain('not JSON');
		expect(r.out).not.toContain('canon: no drift');
	});

	test('базовой ветки нет — repo-rules-unavailable у diff, check отработал', () => {
		const dir = rulesRepo({});
		const r = checkDir(dir, { env: { ...PR, GITHUB_BASE_REF: 'gone' } });
		expect(r.code).toBe(1);
		expect(r.err).toContain('repo-rules-unavailable: repo-rules diff — git merge-base failed');
		expect(r.err).not.toContain('repo-rules check');
	});

	test('каталог не под git — repo-rules-unavailable', () => {
		const dir = repoDir(BARE);
		initRepo(dir, { with: ['repo-rules'] });
		syncDir(dir);
		const r = checkDir(dir, { env: LOCAL });
		expect(r.code).toBe(1);
		expect(r.err).toContain('repo-rules-unavailable: repo-rules check — git rev-parse failed');
	});

	test('группа без файла baseline — нарушения становятся находками', () => {
		const dir = rulesRepo({ 'c.test.ts': ONLY }, { baseline: false });
		const r = checkDir(dir, { env: LOCAL });
		expect(r.code).toBe(1);
		expect(r.err).toContain('repo-rules-violation: c.test.ts:1 — focused-skipped-tests: ');
	});

	test('группа выключена: repo-rules не запускается, --base не мешает', () => {
		const dir = rulesRepo({ 'c.test.ts': ONLY }, { group: false, baseline: false });
		const cfg = join(dir, '.stack.jsonc');
		writeFileSync(cfg, `// repo-rules: not yet\n${readFileSync(cfg, 'utf8')}`);
		const r = checkDir(dir, { env: PR, base: 'origin/main' });
		expect(r.code).toBe(0);
		expect(r.out).toBe(NO_DRIFT);
		expect(r.err).not.toContain('repo-rules');
		// Без базы и вне Actions включённая группа дала бы пометку о пропуске diff: её нет.
		const local = checkDir(dir, { env: LOCAL });
		expect(local.code).toBe(0);
		expect(local.err).not.toContain('repo-rules');
	});

	test('--repo на подкаталог git: проверяется весь репозиторий, пути от его корня', () => {
		const { dir } = gitRepo({
			'x.test.ts': ONLY,
			'app/package.json': BARE['package.json'],
			'app/pnpm-workspace.yaml': BARE['pnpm-workspace.yaml'],
		});
		const app = join(dir, 'app');
		initRepo(app, { with: ['repo-rules'] });
		syncDir(app);
		git(dir, 'add', '-A');
		const r = checkDir(app, { env: LOCAL });
		expect(r.code).toBe(1);
		expect(r.err).toContain('repo-rules-violation: x.test.ts:1 — focused-skipped-tests: ');
	});

	describe('check.yml: история для diff группы repo-rules', () => {
		test('контроль: без шага тот же checkout — repo-rules-unavailable', () => {
			const work = shallowPrCheckout(prOrigin());
			const r = checkDir(work, { env: PR });
			expect(r.code).toBe(1);
			expect(r.err).toContain('repo-rules-unavailable: repo-rules diff — git merge-base failed');
		});
	});
});

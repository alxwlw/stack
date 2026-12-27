import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { git, isolateGitConfig, shallowPrCheckout } from '../packages/engine/src/testkit.ts';
import {
	checkDir,
	finding,
	gitleaksBins,
	GUARD_TIMEOUT as TIMEOUT,
	guardRepos,
	leakPrOrigin,
	NO_DRIFT,
	noValue,
	PR,
	REMOVED_LINE,
	rulesPrOrigin as prOriginRules,
	violations,
} from '../packages/stack/src/testkit-owner-acceptance.ts';
import { historyStep, historyStep as step } from './testkit-history.ts';

// Канон владельца против reusable check.yml: шаг history догружает историю, без которой check группы repo-rules и
// gitleaks группы guardrails не видят диффа PR.

describe('check с группой repo-rules на настоящем repo-rules', () => {
	let restore: () => void;
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => restore());

	describe('check.yml: история для diff группы repo-rules', () => {
		const probe = (cwd: string, ...args: string[]) => {
			const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
			return { code: r.status, out: r.stdout.trim() };
		};

		test('группа включена: после шага stack check видит удалённую проверку', () => {
			const work = shallowPrCheckout(prOriginRules());
			expect(probe(work, 'rev-parse', '--is-shallow-repository').out).toBe('true');
			const s = step(work);
			expect(s.code).toBe(0);
			expect(probe(work, 'rev-parse', '--is-shallow-repository').out).toBe('false');
			expect(probe(work, 'merge-base', 'origin/main', 'HEAD').code).toBe(0);
			// --filter=blob:none оставляет origin промисорным: полный fetch не качает содержимое файлов.
			expect(probe(work, 'config', '--get', 'remote.origin.promisor').out).toBe('true');
			const r = checkDir(work, { env: PR });
			expect(r.code).toBe(1);
			expect(r.err).toContain(REMOVED_LINE);
		});

		test('группа выключена: шаг ничего не скачивает', () => {
			const work = shallowPrCheckout(prOriginRules({ group: false, baseline: false }));
			expect(step(work).code).toBe(0);
			expect(probe(work, 'rev-parse', '--is-shallow-repository').out).toBe('true');
			expect(probe(work, 'rev-parse', '--verify', '-q', 'origin/main').code).toBe(1);
		});

		test('нет .stack.jsonc: шаг проходит и ничего не скачивает', () => {
			const work = shallowPrCheckout(prOriginRules({ group: false, baseline: false }));
			rmSync(join(work, '.stack.jsonc'));
			expect(step(work).code).toBe(0);
			expect(probe(work, 'rev-parse', '--is-shallow-repository').out).toBe('true');
		});

		test('слово repo-rules только в комментарии: лишний fetch, падения нет', () => {
			const work = shallowPrCheckout(prOriginRules({ group: false, baseline: false }));
			const cfg = join(work, '.stack.jsonc');
			writeFileSync(cfg, `// "repo-rules" later\n${readFileSync(cfg, 'utf8')}`);
			expect(step(work).code).toBe(0);
			expect(probe(work, 'rev-parse', '--is-shallow-repository').out).toBe('false');
			const r = checkDir(work, { env: PR });
			expect(r.code).toBe(0);
			expect(r.out).toBe(NO_DRIFT);
		});

		test('полный клон: шаг не зовёт --unshallow', () => {
			const remote = prOriginRules();
			const work = mkdtempSync(join(tmpdir(), 'stack-full-'));
			git(work, 'clone', `file://${remote}`, '.');
			git(work, 'fetch', 'origin', '+refs/pull/1/merge:refs/remotes/pull/1/merge');
			git(work, 'checkout', '--force', 'refs/remotes/pull/1/merge');
			const s = step(work);
			expect(s.code).toBe(0);
			expect(s.err).toBe('');
		});

		test('базовой ветки нет на origin: шаг падает', () => {
			const work = shallowPrCheckout(prOriginRules());
			const s = step(work, 'gone');
			expect(s.code).not.toBe(0);
			expect(s.err).toContain("couldn't find remote ref");
		});
	});
});

describe('check с группой guardrails: gitleaks на настоящих инструментах', () => {
	let restore: () => void;
	let tools: Record<string, string>;
	beforeAll(() => {
		restore = isolateGitConfig();
		tools = gitleaksBins();
	});
	// Каталоги фикстур файла: убираются в afterAll, в том числе после упавшего теста.
	const { guardRepo, clean } = guardRepos();
	afterAll(() => {
		restore();
		clean();
	});
	const prOrigin = () => leakPrOrigin(guardRepo);

	test(
		'приёмка 6: PR-джоб — секрет, добавленный и удалённый в ветке, находится в коммите',
		() => {
			const { added, remote } = prOrigin();
			const work = shallowPrCheckout(remote);
			const s = historyStep(work);
			expect(s.code).toBe(0);
			const r = checkDir(work, { env: { ...tools, ...PR } });
			expect(r.code).toBe(1);
			expect(violations(r.err)).toStrictEqual([
				`${finding('leak.ts')} (commit ${added.slice(0, 12)})`,
			]);
			expect(r.err).toMatch(/guardrails gitleaks commits [0-9a-f]{12}\.\.HEAD: 1 finding\(s\)/);
			noValue(r);
		},
		TIMEOUT,
	);

	test(
		'базы нет среди веток origin — guardrails-unavailable',
		() => {
			const { remote } = prOrigin();
			const work = shallowPrCheckout(remote);
			expect(historyStep(work).code).toBe(0);
			const r = checkDir(work, { env: { ...tools, ...PR, GITHUB_BASE_REF: 'gone' } });
			expect(r.code).toBe(1);
			expect(r.err).toContain(
				'guardrails-unavailable: gitleaks commits — git merge-base origin/gone HEAD: ',
			);
			expect(r.out).not.toContain('canon: no drift');
		},
		TIMEOUT,
	);
});

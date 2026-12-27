import {
	BARE,
	gitRepo,
	isolateGitConfig,
	NODE_PKG,
	repoDir,
	repoRulesRun,
	UNMET_PEER_LOCK,
} from '@alxwlw/stack-engine/internal/testkit.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { runOwnerStack } from './testkit-owner-acceptance.ts';

// Функция команды на каноне владельца: то, чего у «acme» нет — группы peers и guardrails с их портами.
// Прочие случаи — command.test.ts.
describe('runCommand', () => {
	let restore: () => void;
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => restore());

	const TOKEN_ENV = { GH_TOKEN: 'secret-token', STACK_APP_SLUG: 'acme-bot' };
	const REPORT = repoRulesRun(0, { violations: [], stale: [], notes: [] });

	test('check: порты групп приходят из входа, порт Guardrails — фабрикой от корня', async () => {
		const dir = repoDir({
			...BARE,
			'.stack.jsonc': '{ "profile": "node", "with": ["peers", "repo-rules", "guardrails"] }',
			'pnpm-lock.yaml': UNMET_PEER_LOCK,
		});
		const tools: string[] = [];
		const r = await runOwnerStack(['check'], dir, {
			ports: {
				repoRules: () => REPORT,
				guardrails: (root) => (cmd) => {
					tools.push(`${root}: ${cmd}`);
					return { code: 1, out: '', err: 'fatal: stub' };
				},
			},
		});
		expect(r.journal).toContain(`peers ${dir}`);
		expect(tools[0]).toBe(`${dir}: git`);
		expect(r.err).toContain('guardrails-unavailable: git ls-files — fatal: stub\n');
		expect(r.code).toBe(1);
	});

	test('sync-pr: порты реестра, peers и repo-rules доходят до syncPr', async () => {
		const { dir } = gitRepo({
			'.stack.jsonc': '{ "profile": "node", "with": ["peers", "repo-rules"] }',
			'package.json': NODE_PKG,
			'pnpm-lock.yaml': 'lockfileVersion: x\n',
			'.stack-peers-baseline.json': `${JSON.stringify({ version: 1, peers: [] }, null, '\t')}\n`,
		});
		const r = await runOwnerStack(['sync-pr'], dir, { env: TOKEN_ENV });
		expect(r.code, r.err).toBe(0);
		expect(r.journal.filter((l) => l.startsWith('served ')).length).toBeGreaterThan(0);
		expect(r.journal).toContain(`peers ${dir}`);
		expect(r.journal.some((l) => l.startsWith(`repo-rules -C ${dir} `))).toBe(true);
	});

	test('peers-baseline: режим из флагов, порт peers — из входа, out раньше err', async () => {
		const dir = repoDir({
			...BARE,
			'.stack.jsonc': '{ "profile": "node", "with": ["peers"] }',
			'pnpm-lock.yaml': UNMET_PEER_LOCK,
		});
		const r = await runOwnerStack(['peers-baseline', '--init'], dir);
		expect(r).toMatchObject({
			code: 0,
			out: 'wrote .stack-peers-baseline.json: 0 entr(ies)\n',
			err: '',
		});
		expect(r.journal).toStrictEqual([`peers ${dir}`]);
	});

	test('исключение порта выходит из runCommand как есть', async () => {
		const dir = repoDir({
			...BARE,
			'.stack.jsonc': '{ "profile": "node", "with": ["peers"] }',
			'pnpm-lock.yaml': UNMET_PEER_LOCK,
		});
		const boom = new Error('pnpm exploded');
		const peers = (): never => {
			throw boom;
		};
		await expect(runOwnerStack(['check'], dir, { ports: { peers } })).rejects.toBe(boom);
	});
});

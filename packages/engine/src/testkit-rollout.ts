// Фейковый GitHub рассылки: мир описан установками и их репозиториями, каждый вызов пишется в журнал, сеть не
// трогается. Токен установки — `token-<id>`: видно, что репозиторий вызван токеном своей установки. После `@` тест
// может дописать своё (время выдачи): мир ищется по части до него.
import type { Consumer, GitHubApi, RolloutOutput } from './rollout.ts';

export const WORKFLOW = 'stack-sync.yml';
export const SECRETS = { STACK_BOT_APP_ID: '1', STACK_BOT_PRIVATE_KEY: 'pem' };

export interface WorldRepo {
	fullName: string;
	defaultBranch?: string;
	archived?: boolean;
	disabled?: boolean;
	/** Состояние workflow: по умолчанию active. */
	active?: boolean;
	/** Имя файла workflow, который есть в репозитории; без него — любой спрошенный. */
	workflow?: string;
}

export interface WorldInstallation {
	id: number;
	suspended?: boolean;
	repos: WorldRepo[];
}

export const WORLD: WorldInstallation[] = [
	{ id: 1, repos: [{ fullName: 'acme/app', defaultBranch: 'main' }] },
	{ id: 2, repos: [{ fullName: 'other-org/app', defaultBranch: 'dev' }] },
];

export interface Harness {
	calls: string[];
	logs: string[];
	summaries: string[];
	github: GitHubApi;
	out: RolloutOutput;
	dispatched: { consumer: Consumer; version: string }[];
	args: string[];
	/** Имя файла workflow каждого запроса и вызова. */
	workflows: string[];
}

export function harness(
	world: WorldInstallation[] = WORLD,
	overrides: Partial<GitHubApi> = {},
): Harness {
	const byToken = (token: string) => world.find((i) => `token-${i.id}` === token.split('@')[0]);
	const h: Harness = {
		calls: [],
		logs: [],
		summaries: [],
		dispatched: [],
		args: [],
		workflows: [],
		github: {
			signAppJwt: (appId, key) => {
				h.calls.push('signAppJwt');
				h.args.push(`sign:${appId}:${key}`);
				return 'jwt';
			},
			getInstallations: () => {
				h.calls.push('getInstallations');
				return Promise.resolve(world.map((i) => ({ id: i.id, suspended: i.suspended === true })));
			},
			getInstallationToken: (id, jwt) => {
				h.calls.push(`getInstallationToken:${id}`);
				h.args.push(`token:${id}:${jwt}`);
				return Promise.resolve(`token-${id}`);
			},
			getRepositories: (token) => {
				h.calls.push(`getRepositories:${token}`);
				const repos = (byToken(token)?.repos ?? []).map((r) => ({
					fullName: r.fullName,
					defaultBranch: r.defaultBranch ?? 'main',
					archived: r.archived === true,
					disabled: r.disabled === true,
				}));
				return Promise.resolve(repos);
			},
			isSyncActive: (repo, token, workflow) => {
				h.calls.push(`isSyncActive:${repo}:${token}`);
				h.workflows.push(`asked:${workflow}`);
				const found = byToken(token)?.repos.find((r) => r.fullName === repo);
				return Promise.resolve(
					found?.active !== false && (found?.workflow ?? workflow) === workflow,
				);
			},
			dispatchSync: (consumer, version, workflow) => {
				h.workflows.push(`dispatched:${workflow}`);
				h.calls.push(`dispatchSync:${consumer.repo}`);
				h.dispatched.push({ consumer, version });
				return Promise.resolve();
			},
			...overrides,
		},
		out: { log: (l) => h.logs.push(l), summary: (l) => h.summaries.push(l) },
	};
	return h;
}

// A fake GitHub for the rollout: the world is described by installations and their repositories, every call goes to a
// journal, the network is not touched. The token of an installation is `token-<id>`: it shows that a repository was
// called with the token of its own installation. After `@` a test may append its own (the time of issue): the world
// is looked up by the part before it.
import type { Consumer, GitHubApi, RolloutOutput } from './rollout.ts';

export const WORKFLOW = 'stack-sync.yml';
export const SECRETS = { STACK_BOT_APP_ID: '1', STACK_BOT_PRIVATE_KEY: 'pem' };

export interface WorldRepo {
	fullName: string;
	defaultBranch?: string;
	archived?: boolean;
	disabled?: boolean;
	/** The state of the workflow: active by default. */
	active?: boolean;
	/** The name of the workflow file the repository has; without it — whichever is asked for. */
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
	/** The workflow file name of every request and call. */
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

import { type Canon, pinOf } from './canon.ts';
import { canonGroups, orList } from './catalog-refs.ts';
import type { Finding } from './findings.ts';
import { formerLiterals, movesFor } from './renovate-moves.ts';
import { DEPENDABOT_CONFIGS, type Repo, WORKSPACE_FILE } from './repo.ts';
import type { RuleParams } from './rule-settings.ts';

// Only with pnpm-workspace.yaml: without it there are no catalogs, and an inline version is the only way.
export function checkInlineVersions(repo: Repo, canon: Canon): Finding[] {
	if (!repo.paths.has(WORKSPACE_FILE)) return [];
	const groups = canonGroups(canon);
	const findings: Finding[] = [];
	for (const [file, pkg] of repo.packages) {
		for (const section of ['dependencies', 'devDependencies'] as const) {
			for (const [name, spec] of Object.entries((pkg[section] ?? {}) as Record<string, unknown>)) {
				const own = groups.get(name);
				if (
					typeof spec !== 'string' ||
					own === undefined ||
					spec.startsWith('catalog:') ||
					spec.startsWith('workspace:')
				) {
					continue;
				}
				findings.push({
					code: 'inline-version',
					target: `${file}:${name}`,
					message: `${name} is declared as "${spec}" instead of ${orList(own.map((g) => `catalog:${g}`))}`,
					name,
				});
			}
		}
	}
	return findings;
}

export function checkEnginesNode(repo: Repo, canon: Canon): Finding[] {
	const range = (repo.packages.get('package.json')?.engines as { node?: string } | undefined)?.node;
	if (!range) return [];
	if (Bun.semver.satisfies(pinOf(canon.pins, 'node'), range)) return [];
	return [
		{
			code: 'engines-node',
			target: 'package.json:engines.node',
			message: `"${range}" doesn't cover the canon pin ${pinOf(canon.pins, 'node')} — proto will rewrite .prototools from engines`,
		},
	];
}

// The canon preset disables Renovate for everything sync moves — without it the bot and rollout pull the same
// versions in opposite directions. The rule's parameter gives the entry for "extends"; the canon sets it. The profile
// does not matter. A former address that sync is going to replace already counts as the new one.
export function checkRenovatePreset(
	repo: Repo,
	canon: Canon,
	{ preset, moved }: RuleParams['renovate-preset'],
): Finding[] {
	const { renovate } = repo;
	const { command } = canon.settings;
	if (!renovate) {
		return [
			{
				code: 'renovate-preset',
				target: 'renovate.json5',
				message: `no Renovate config found — ${command} sync seeds renovate.json5; an own config must extend "${preset}"`,
			},
		];
	}
	// The config did not parse: the unreadable-file finding is already in repo.unreadable.
	if (renovate.config === undefined) return [];
	const { config } = renovate;
	const ext =
		typeof config === 'object' && config !== null && 'extends' in config
			? config.extends
			: undefined;
	const moves = movesFor(repo, canon, moved);
	const planned = new Set<unknown>(formerLiterals(repo, moves).map((l) => l.raw));
	return Array.isArray(ext) && ext.some((e) => (planned.has(e) ? moves[e as string] : e) === preset)
		? []
		: [
				{
					code: 'renovate-preset',
					target: renovate.path,
					message: `"extends" must include "${preset}" — without the canon preset the bot fights ${command} sync`,
				},
			];
}

// Renovate is the only bot of the canon: a second bot would open the same PRs, and dependabot cannot
// switch off the canon's catalogs or .prototools.
export function checkDependabot(repo: Repo): Finding[] {
	return DEPENDABOT_CONFIGS.filter((p) => repo.paths.has(p)).map((p) => ({
		code: 'dependabot-config',
		target: p,
		message: `${p}: the canon's dependency bot is Renovate — move these rules into the Renovate config and delete the file`,
	}));
}

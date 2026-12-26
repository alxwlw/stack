import type { Canon } from './canon.ts';
import type { Finding } from './findings.ts';
import type { PrBase } from './pr-base.ts';
import type { Repo } from './repo.ts';

/** What the run knows and hands to each rule group. */
export interface GroupContext {
	repoRoot: string;
	repo: Repo;
	env: NodeJS.ProcessEnv;
	prBase: PrBase;
	canon: Canon;
}

/** What a group returns: findings in its own order, and notes. */
export interface GroupReport {
	findings: Finding[];
	notes: string[];
}

/** A rule group: reads the outcome through its port and returns findings and notes. */
export type RuleGroupModule<Port> = (ctx: GroupContext, port: Port) => GroupReport;

export type GroupTable = Record<string, RuleGroupModule<never>>;

/** Ports of the table: by group key, the port of its function, all optional. */
export type GroupPorts<T extends GroupTable> = {
	[K in keyof T]?: T[K] extends RuleGroupModule<infer P> ? P : never;
};

// The walk does not know group names: `enabled` sets the order, the port is taken by key. An enabled group
// without a port is an error, not "no findings"; what a group throws propagates as is.
export function runGroups<T extends GroupTable>(
	table: T,
	enabled: readonly (keyof T & string)[],
	ctx: GroupContext,
	ports: GroupPorts<T>,
): GroupReport {
	const findings: Finding[] = [];
	const notes: string[] = [];
	for (const name of enabled) {
		const port = ports[name];
		if (port === undefined) throw new Error(`rule group "${name}" is enabled but has no port`);
		// TS does not tie the table key to the port type of its function (a correlated union): the port is taken
		// from ports by the same key, so it belongs to exactly this group.
		const report = (table[name] as RuleGroupModule<typeof port>)(ctx, port);
		findings.push(...report.findings);
		notes.push(...report.notes);
	}
	return { findings, notes };
}

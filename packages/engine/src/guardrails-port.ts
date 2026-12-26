import { spawnSync } from 'node:child_process';

import { GUARDRAIL_TOOLS, type GuardrailTool } from './guardrails-list.ts';
import type { GuardrailRun, GuardrailToolModule } from './guardrails-tool.ts';

// Common types of the guardrails group. External calls go through one port: the production adapter is spawnRunner
// below, the walk passes the environment of every call, tests substitute values.

// cwd is the working directory of the run; without it the repository root (spawnRunner). env is the full environment
// of the launch: the port does not edit it.
export type GuardrailRunner = (
	cmd: string,
	argv: string[],
	cwd: string | undefined,
	env: NodeJS.ProcessEnv,
) => GuardrailRun;

// Launch with the group's environment (the walk builds it); extra goes on top.
export type GuardrailLaunch = (
	cmd: string,
	argv: string[],
	cwd?: string,
	extra?: Readonly<Record<string, string>>,
) => GuardrailRun;

export interface GuardrailsPort {
	run: GuardrailRunner;
	// Run environment without the tools' corrections.
	env: NodeJS.ProcessEnv;
}

// What proto installs and what the setup action exports (the *_BIN paths): list entries whose binary is
// a proto pin under their own name. List order.
export const PROTO_GUARDRAIL_TOOLS: readonly GuardrailTool[] = (
	GUARDRAIL_TOOLS as readonly GuardrailToolModule[]
)
	.filter((t) => 'proto' in t.binary && t.binary.proto === t.name)
	.map((t) => t.name as GuardrailTool);

// The port adapter: the command runs in the repository root (or in the call's cwd) with the given environment as is.
// If it does not start: code -1 and the reason in stderr.
export function spawnRunner(root: string): GuardrailRunner {
	return (cmd, argv, cwd, env) => {
		const r = spawnSync(cmd, argv, {
			cwd: cwd ?? root,
			env,
			encoding: 'utf8',
			maxBuffer: 1 << 30,
		});
		if (r.error) return { code: -1, out: '', err: `${cmd}: ${r.error.message}` };
		return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
	};
}

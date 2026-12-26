import { main as repoRulesMain } from '@alxwlw/repo-rules';

import type { RepoRulesReader } from './repo-rules.ts';

// The production adapter of the repo-rules port: main does not throw, output is collected into lines, not streamed.
export const inProcessRepoRules: RepoRulesReader = (argv, env) => {
	const out: string[] = [];
	const err: string[] = [];
	const code = repoRulesMain(
		argv,
		env,
		(s) => void out.push(s),
		(s) => void err.push(s),
	);
	return { code, out: out.join('\n'), err: err.join('\n') };
};

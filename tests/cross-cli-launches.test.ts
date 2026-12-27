import { expect, test } from 'bun:test';

import { cliLaunches } from '../packages/stack/src/testkit-owner.ts';

// Сквозные запуски входа владельца считает сторож канона (owner-guards.test.ts) по своим файлам. Сверки берут из
// testkit-owner те же runCli и CLI, поэтому запусков в них нет вовсе: предел остаётся общим на обе стороны.
test('в сверках cross-* нет сквозных запусков cli.mjs', () => {
	const files = [...new Bun.Glob('cross-*.ts').scanSync(import.meta.dir)].toSorted();
	expect(files).toContain('cross-history.test.ts');
	const own = 'cross-cli-launches.test.ts';
	expect(
		cliLaunches(
			import.meta.dir,
			files.filter((f) => f !== own),
		),
	).toStrictEqual({ launches: {}, aliased: [] });
});

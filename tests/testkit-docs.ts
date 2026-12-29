// Чтение docs/workflows.md тестами, которые сверяют его с workflow и action.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT } from '../packages/engine/src/testkit.ts';

/** Текст раздела `## <title>` до следующего раздела того же уровня; нет раздела — ошибка. */
export function workflowsSection(title: string): string {
	const found = readFileSync(join(ROOT, 'docs', 'workflows.md'), 'utf8')
		.split(`\n## ${title}\n`)[1]
		?.split(/\n## /)[0];
	if (found === undefined) throw new Error(`docs/workflows.md: нет раздела «${title}»`);
	return found;
}

// Тела блоков yaml раздела, по порядку.
export const yamlBlocks = (section: string): string[] =>
	[...section.matchAll(/^```yaml\n([\s\S]*?)^```$/gm)].map((match) => match[1] ?? '');

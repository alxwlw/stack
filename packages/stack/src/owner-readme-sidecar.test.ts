import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { readInputs } from '../../../.github/actions/sidecar/lib.mjs';
import { ROOT } from '../../engine/src/testkit.ts';

// Раздел «Service containers» README — то, по чему потребитель пишет свой вызов action sidecar: таблица входов и
// пример сверяются с самим action.yml, цитаты таблицы «What you see» — с текстами lib.mjs и main.mjs.

type Action = {
	inputs: Record<string, { required: boolean; default?: string }>;
	outputs: Record<string, unknown>;
};
type Step = { id?: string; uses?: string; with?: Record<string, string> };

const action = (): Action =>
	parseYaml(readFileSync(join(ROOT, '.github/actions/sidecar/action.yml'), 'utf8')) as Action;

function section(): string {
	const found = readFileSync(join(ROOT, 'README.md'), 'utf8')
		.split('\n### Service containers\n')[1]
		?.split(/\n##/)[0];
	if (found === undefined) throw new Error('README: нет раздела «Service containers»');
	return found;
}

test('README: таблица входов sidecar — ровно входы action.yml, по порядку, с их умолчаниями', () => {
	// В разделе несколько таблиц: входы — та, что начинается с колонки Input.
	const table = /^\| Input .*\n(?:\|.*\n)+/m.exec(section())?.[0] ?? '';
	const rows = table
		.trimEnd()
		.split('\n')
		.slice(2)
		.map((row) =>
			row
				.split('|')
				.slice(1, 3)
				.map((cell) => cell.trim()),
		);
	const expected = Object.entries(action().inputs).map(([name, spec]) => {
		const shown = spec.default === '' ? 'empty' : `\`${spec.default}\``;
		return [`\`${name}\``, spec.required ? 'required' : shown];
	});
	expect(rows).toStrictEqual(expected);
});

test('README: пример джобы с sidecar — рабочий', () => {
	const blocks = [...section().matchAll(/^```yaml\n([\s\S]*?)^```$/gm)];
	expect(blocks).toHaveLength(1);
	const yaml = blocks[0]?.[1] ?? '';
	const { jobs } = parseYaml(yaml) as { jobs: Record<string, { steps: Step[] }> };
	const steps = Object.values(jobs).flatMap((job) => job.steps);
	const calls = steps.filter((step) => step.uses?.includes('sidecar'));
	expect(calls.map((step) => step.uses)).toStrictEqual(['alxwlw/stack/.github/actions/sidecar@v1']);
	const { inputs, outputs } = action();
	const passed = calls[0]?.with ?? {};
	expect(Object.keys(passed).filter((name) => !Object.hasOwn(inputs, name))).toStrictEqual([]);
	const required = Object.keys(inputs).filter((name) => inputs[name]?.required);
	expect(required.filter((name) => !Object.hasOwn(passed, name))).toStrictEqual([]);
	// Разбор самого action: ровно одна проверка готовности, годные port и env, допустимые options.
	const env = Object.fromEntries(
		Object.entries(inputs).map(([name, spec]) => [
			`INPUT_${name.toUpperCase()}`,
			passed[name] ?? spec.default,
		]),
	);
	expect(() => readInputs(env)).not.toThrow();
	// Каждое выражение примера целиком: опечатка вида `step.pg…` или `steps.pg.output…` не подошла бы под образец
	// годной ссылки и прошла бы мимо.
	const used = [...yaml.matchAll(/\$\{\{\s*(.*?)\s*\}\}/g)].map(([, ref]) => ref ?? '');
	expect(used.length).toBeGreaterThan(0);
	const known = new Set(
		Object.keys(outputs).map((name) => `steps.${calls[0]?.id}.outputs.${name}`),
	);
	expect(used.filter((ref) => !known.has(ref))).toStrictEqual([]);
});

// Комментарии съедаются тем же проходом, что и строки: иначе цитата нашлась бы в комментарии, а обратная кавычка или
// апостроф в нём открыли бы ложную строку.
const TOKEN =
	/\/\/.*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|\$\{(?:[^{}`]|\{[^{}]*\})*\}|[^`\\])*`|\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\//g;
// Знак на месте подстановки `${…}`.
const SLOT = '\uE000';

test('README: цитаты таблицы «What you see» — тексты action', () => {
	const messages = ['lib.mjs', 'main.mjs'].flatMap((file) =>
		[...readFileSync(join(ROOT, '.github/actions/sidecar', file), 'utf8').matchAll(TOKEN)]
			.map(([token]) => token)
			.filter((token) => /^['"`]/.test(token))
			.map((token) => token.slice(1, -1).replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, SLOT)),
	);
	const table = /^\| What you see .*\n(?:\|.*\n)+/m.exec(section())?.[0] ?? '';
	// Имена входа, шага, программы и код выхода — не тексты action.
	const names = new Set(['Post', 'health-cmd', 'docker', '1']);
	const quotes = table
		.split('\n')
		.slice(2)
		.flatMap((row) => [...(row.split('|')[1] ?? '').matchAll(/`([^`]+)`/g)])
		.map(([, quote]) => quote ?? '')
		.filter((quote) => !names.has(quote));
	// Сломанный разбор таблицы не нашёл бы ни одной цитаты и прошёл молча.
	expect(quotes.length).toBeGreaterThanOrEqual(9);
	// `<…>` в цитате стоит на месте подстановки, `…` — на месте обрезанного хвоста; буквы по краям цитаты значат, что
	// слово в тексте action длиннее.
	const found = (quote: string) => {
		const body = quote
			.split(/(<[^>]+>|…)/)
			.map((part) => {
				if (part === '…') return '.+';
				if (part.startsWith('<')) return SLOT;
				return part.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&');
			})
			.join('');
		const pattern = new RegExp(`(?<!\\p{L})${body}(?!\\p{L})`, 'u');
		return messages.some((message) => pattern.test(message));
	};
	expect(quotes.filter((quote) => !found(quote))).toStrictEqual([]);
});

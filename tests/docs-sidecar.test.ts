import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { ACTIONS } from './testkit-calls.ts';
import { workflowsSection, yamlBlocks } from './testkit-docs.ts';

// The "Service containers" section of docs/workflows.md is what a consumer writes their call of the sidecar action from: the
// input table and the example are checked against the action manifest, the quotes of the "What you see" table against the texts in its code.

type Action = {
	inputs: Record<string, { required: boolean; default?: string }>;
	outputs: Record<string, unknown>;
};
type Step = { id?: string; uses?: string; with?: Record<string, string> };

const SIDECAR = `${ACTIONS}sidecar`;

const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const action = (): Action => parseYaml(read(`${SIDECAR}/action.yml`)) as Action;

// Comments are consumed by the same pass as strings: otherwise a quote would be found in a comment, and a backtick or
// an apostrophe in it would open a false string.
const TOKEN =
	/\/\/.*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|\$\{(?:[^{}`]|\{[^{}]*\})*\}|[^`\\])*`|\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\//g;
// The sign standing where a `${…}` substitution was.
const SLOT = '\uE000';

test('docs/workflows.md: the sidecar input table is exactly the inputs of action.yml, in order, with their defaults', () => {
	// The section has several tables: the inputs are the one that starts with the Input column.
	const table =
		/^\| Input .*\n(?:\|.*\n)+/m.exec(workflowsSection('Service containers'))?.[0] ?? '';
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

test('docs/workflows.md: the job example with sidecar works', async () => {
	const blocks = yamlBlocks(workflowsSection('Service containers'));
	expect(blocks).toHaveLength(1);
	const yaml = blocks[0] ?? '';
	const { jobs } = parseYaml(yaml) as { jobs: Record<string, { steps: Step[] }> };
	const steps = Object.values(jobs).flatMap((job) => job.steps);
	const calls = steps.filter((step) => step.uses?.includes('sidecar'));
	expect(calls.map((step) => step.uses)).toStrictEqual([`alxwlw/keepcanon/${SIDECAR}@v1`]);
	const { inputs, outputs } = action();
	const passed = calls[0]?.with ?? {};
	expect(Object.keys(passed).filter((name) => !Object.hasOwn(inputs, name))).toStrictEqual([]);
	const required = Object.keys(inputs).filter((name) => inputs[name]?.required);
	expect(required.filter((name) => !Object.hasOwn(passed, name))).toStrictEqual([]);
	// What the action itself parses: exactly one readiness check, valid port and env, allowed options.
	const env = Object.fromEntries(
		Object.entries(inputs).map(([name, spec]) => [
			`INPUT_${name.toUpperCase()}`,
			passed[name] ?? spec.default,
		]),
	);
	const lib = (await import(join(ROOT, SIDECAR, 'lib.mjs'))) as {
		readInputs: (env: Record<string, string | undefined>) => unknown;
	};
	expect(() => lib.readInputs(env)).not.toThrow();
	// Every expression of the example as a whole: a typo like `step.pg…` or `steps.pg.output…` would not match the pattern
	// of a valid reference and would slip past.
	const used = [...yaml.matchAll(/\$\{\{\s*(.*?)\s*\}\}/g)].map(([, ref]) => ref ?? '');
	expect(used.length).toBeGreaterThan(0);
	const known = new Set(
		Object.keys(outputs).map((name) => `steps.${calls[0]?.id}.outputs.${name}`),
	);
	expect(used.filter((ref) => !known.has(ref))).toStrictEqual([]);
});

test('docs/workflows.md: the quotes of the "What you see" table are texts of the action', () => {
	const messages = ['lib.mjs', 'main.mjs'].flatMap((file) =>
		[...read(`${SIDECAR}/${file}`).matchAll(TOKEN)]
			.map(([token]) => token)
			.filter((token) => /^['"`]/.test(token))
			.map((token) => token.slice(1, -1).replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, SLOT)),
	);
	const table =
		/^\| What you see .*\n(?:\|.*\n)+/m.exec(workflowsSection('Service containers'))?.[0] ?? '';
	// The names of an input, a step, a program and an exit code are not texts of the action.
	const names = new Set(['Post', 'health-cmd', 'docker', '1']);
	const quotes = table
		.split('\n')
		.slice(2)
		.flatMap((row) => [...(row.split('|')[1] ?? '').matchAll(/`([^`]+)`/g)])
		.map(([, quote]) => quote ?? '')
		.filter((quote) => !names.has(quote));
	// A broken table parse would find no quote and pass silently.
	expect(quotes.length).toBeGreaterThanOrEqual(9);
	// `<…>` in a quote stands for a substitution, `…` for a cut-off tail; letters at the edges of a quote mean
	// that the word in the text of the action is longer.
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

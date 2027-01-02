// The demo of README, run the way a reader runs it: its very commands, in one shell, in an empty directory. The
// packages come from a registry that serves the working tree.
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, test } from 'bun:test';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { docSection } from './testkit-docs.ts';
import { serveInstalled } from './testkit-registry.ts';
import { ENGINE, ENGINE_DIR, snapshot } from './testkit-template.ts';

const section = docSection('README.md', 'Try it: one minute, no accounts');
const blocks = [...section.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map(([, language, body]) => ({
	language,
	lines: (body ?? '').trimEnd().split('\n'),
}));
// A `bash` block and, under it, what its commands print.
const steps = blocks
	.filter((block) => block.language === 'bash')
	.map((block) => ({
		commands: block.lines,
		shown: blocks[blocks.indexOf(block) + 1]?.lines ?? [],
	}));
const commands = steps.flatMap((step) => step.commands);

let registry: ReturnType<typeof serveInstalled>;
let base: string;
beforeAll(() => {
	registry = serveInstalled([
		ENGINE_DIR,
		join(ROOT, 'packages', 'repo-rules'),
		join(ROOT, 'node_modules', 'oxlint'),
	]);
	base = mkdtempSync(join(tmpdir(), 'stack-demo-'));
	for (const dir of ['bin', 'home', 'tmp', 'demo', 'fresh']) mkdirSync(join(base, dir));
	// Not the `bun` of PATH: in CI it is a shim of proto, which does not work with a foreign HOME.
	for (const name of ['bun', 'bunx']) symlinkSync(process.execPath, join(base, 'bin', name));
});
afterAll(() => registry.stop());

test('the registry packs a package of the tree by its `files`, and does not know other names', async () => {
	expect((await fetch(`${registry.url}/left-pad`)).status).toBe(404);
	expect((await fetch(`${registry.url}/${ENGINE.name}/-/0.0.0.tgz`)).status).toBe(404);
	const archive = await fetch(`${registry.url}/${ENGINE.name}/-/${ENGINE.version}.tgz`);
	const paths = [...(await new Bun.Archive(await archive.bytes()).files()).keys()];
	expect(paths).toContain('package/src/main.ts');
	expect(paths.filter((path) => path.endsWith('.test.ts'))).toStrictEqual([]);
});

/** Runs the lines in one shell in `base/<dir>`; for every line its exit code and what it printed. */
async function shell(dir: string, lines: string[]): Promise<{ code: number; out: string }[]> {
	// Each command is followed by its exit code between two record separators.
	const script = lines.map((line) => `${line}\nprintf '\\036%s\\036' "$?"`).join('\n');
	const proc = Bun.spawn(['bash', '-c', `exec 2>&1\n${script}`], {
		cwd: join(base, dir),
		// From scratch: a reader has Bun and the usual system tools, nothing of this repository.
		env: {
			PATH: `${join(base, 'bin')}:/usr/bin:/bin`,
			HOME: join(base, 'home'),
			TMPDIR: join(base, 'tmp'),
			BUN_INSTALL_CACHE_DIR: join(base, 'cache'),
			BUN_CONFIG_REGISTRY: registry.url,
		},
		stdout: 'pipe',
		timeout: 50_000,
	});
	const parts = (await new Response(proc.stdout).text()).split('\x1e');
	await proc.exited;
	return lines.map((_, i) => ({ code: Number(parts[2 * i + 1]), out: parts[2 * i] ?? '' }));
}

// The shown lines that the output does not have, in this order. `…` stands for left out lines, ` …` at the end of a
// line for its left out rest. A terminal prints `×` where a pipe gets `x`.
function missing(shown: string[], output: string): string[] {
	let from = 0;
	return shown.filter((line) => {
		if (line.trim() === '' || line.trim() === '…') return false;
		const needle = line.replace(/ …$/, '').replaceAll('×', 'x');
		const at = output.indexOf(needle, from);
		if (at >= 0) from = at + needle.length;
		return at < 0;
	});
}

test('the section pairs each block of commands with a block of their output', () => {
	expect(blocks.map((block) => block.language)).toStrictEqual(
		Array.from({ length: 4 }, () => ['bash', 'text']).flat(),
	);
	// An interactive zsh does not take a comment.
	expect(commands.filter((line) => line.includes('#'))).toStrictEqual([]);
});

// The linter runs on the Node of the reader's PATH when there is one (the `node` line of its launcher), so README names
// the versions it takes. They are the linter's own: an update that moves them has to reach README.
test('the section names the versions of Node the linter runs on', () => {
	const { engines } = JSON.parse(
		readFileSync(join(ROOT, 'node_modules', 'oxlint', 'package.json'), 'utf8'),
	) as { engines: { node: string } };
	const floors = engines.node.split(' || ').map((range) => {
		const [, operator, major, minor] = /^(\^|>=)(\d+)\.(\d+)\.0$/.exec(range) ?? [];
		if (operator === undefined) throw new Error(`oxlint engines.node: unknown range "${range}"`);
		return `${major}.${minor} or later${operator === '^' ? ` in the ${major} line` : ''}`;
	});
	expect(section.replaceAll('\n', ' ')).toContain(`\`oxlint\` needs ${floors.join(', or ')}.`);
});

test('the shown output says what the story is about and nothing that changes by itself', () => {
	const shown = steps.map((step) => step.shown.join('\n'));
	for (const told of ['file-missing: .oxlintrc.json', 'Fix with: acme sync', 'canon: no drift']) {
		expect(shown[1]).toContain(told);
	}
	expect(shown[2]).toContain('Unexpected `any`');
	expect(shown[2]).toContain('1 error');
	expect(shown[3]).toContain('file-drift: .oxlintrc.json');
	// A version, a duration, a number of threads, a temporary path.
	expect(shown.join('\n')).not.toMatch(/\d+\.\d+\.\d+|\bms\b|\d+ms|threads|\/tmp\//);
});

test('the commands of the demo end and print as README shows', async () => {
	const ran = await shell('demo', commands);
	const log = ran.map((r, i) => `$ ${commands[i]}\n${r.out}[exit ${r.code}]`).join('\n');
	const codes = ran.map((r) => r.code);
	expect(codes, log).toStrictEqual([0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1]);
	// The reader sees the first finding early.
	expect(codes.findIndex((code) => code !== 0)).toBeLessThan(8);
	// The registry answers as npm would: a package it lacks would show as a warning of `bun add`.
	expect(log).not.toContain('warn:');

	let next = 0;
	for (const step of steps) {
		const output = ran.slice(next, (next += step.commands.length)).map((r) => r.out);
		expect(missing(step.shown, output.join('')), log).toStrictEqual([]);
	}

	// What README quotes from the instructions for agents is what the reader gets.
	const told = 'Do not write `any`: take `unknown` and narrow it.';
	expect(section.replaceAll('\n', ' ')).toContain(told);
	expect(readFileSync(join(base, 'demo', 'app', 'AGENTS.md'), 'utf8')).toContain(told);

	// The demo leaves the canon as `create` wrote it: the first command again, next to it.
	const [fresh] = await shell('fresh', commands.slice(0, 1));
	expect(fresh?.code, fresh?.out).toBe(0);
	expect(snapshot(join(base, 'demo', 'acme-canon'))).toStrictEqual(
		snapshot(join(base, 'fresh', 'acme-canon')),
	);
}, 60_000);

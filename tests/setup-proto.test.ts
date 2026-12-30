import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

// The `proto-version` of setup-toolchain does not read .prototools: an empty input means the latest proto. The version
// is read by a step of the action, and it runs here as it is.
type Step = {
	id?: string;
	uses?: string;
	run?: string;
	shell?: string;
	with?: Record<string, unknown>;
};

const steps = (
	parseYaml(readFileSync(join(ROOT, '.github/actions/setup/action.yml'), 'utf8')) as {
		runs: { steps: Step[] };
	}
).runs.steps;
const protoStep = steps.find((s) => s.id === 'proto');

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The step in a directory with this .prototools (no argument means no file). */
function run(prototools?: string): { status: number | null; output: string; log: string } {
	const dir = mkdtempSync(join(tmpdir(), 'stack-proto-'));
	dirs.push(dir);
	const repo = join(dir, 'repo');
	mkdirSync(repo);
	if (prototools !== undefined) writeFileSync(join(repo, '.prototools'), prototools);
	const output = join(dir, 'github-output');
	writeFileSync(output, '');
	const r = runStep(protoStep, {
		cwd: repo,
		env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: output },
	});
	return { status: r.status, output: readFileSync(output, 'utf8'), log: r.stdout + r.stderr };
}

describe('setup: proto version from .prototools', () => {
	test.each([
		['double quotes', 'proto = "0.70.0"\n'],
		['no spaces', 'proto="0.70.0"\n'],
		['many spaces and tabs', 'proto \t =\t  "0.70.0"  \n'],
		['single quotes', "proto = '0.70.0'\n"],
		['a comment after the value', 'proto = "0.70.0" # pin\n'],
		['a comment right after the value', 'proto = "0.70.0"# pin\n'],
		['CRLF', 'node = "1.0.0"\r\nproto = "0.70.0"\r\n'],
		['no trailing newline', 'node = "1.0.0"\nproto = "0.70.0"'],
		['after other keys and comments', '# pins\nnode = "1.0.0"\n\nproto = "0.70.0"\n[env]\n'],
		['an indented key', '  proto = "0.70.0"\n'],
	])('the exact version goes to the output: %s', (_, text) => {
		expect(run(text)).toStrictEqual({ status: 0, output: 'version=0.70.0\n', log: '' });
	});

	test('the version suffix is kept', () => {
		expect(run('proto = "1.0.0-rc.1"\n')).toStrictEqual({
			status: 0,
			output: 'version=1.0.0-rc.1\n',
			log: '',
		});
	});

	// proto 0.57.0–0.65.2 downloads plugins from ghcr.io/moonrepo, which answers 403: without a cache `proto install` fails.
	test.each(['0.57.0', '0.64.99', '0.65.0', '0.65.2', '0.65.2-rc.1', '0.058.1'])(
		'a version without a live plugin registry is replaced with 0.65.3: %s',
		(version) => {
			expect(run(`proto = "${version}"\n`)).toStrictEqual({
				status: 0,
				output: 'version=0.65.3\n',
				log: `::notice::proto ${version} of .prototools downloads its plugins from ghcr.io/moonrepo, which answers 403: 0.65.3 is installed\n`,
			});
		},
	);

	// 0.56.4 and older take plugins from GitHub releases, 0.65.3 and newer from ghcr.io/titon.
	test.each([
		'0.0.1',
		'0.9.0',
		'0.56.4',
		'0.56.99',
		'0.65.3',
		'0.65.3-rc.1',
		'0.65.08',
		'0.65.10',
		'0.66.0',
		'0.100.0',
		'1.0.0',
		'1.60.0',
	])(
		'a version with a live plugin registry is taken as it is, without a message: %s',
		(version) => {
			expect(run(`proto = "${version}"\n`)).toStrictEqual({
				status: 0,
				output: `version=${version}\n`,
				log: '',
			});
		},
	);

	test.each([
		['no file', undefined],
		['no line', 'node = "1.0.0"\n'],
		['the line is commented out', '# proto = "0.1.0"\n'],
		['proto only after a table header', '[settings]\nproto = "0.1.0"\n'],
		['an indented table header', '  [settings]\nproto = "0.1.0"\n'],
		['another key with the same start', 'proto-shim = "1.0.0"\n'],
	])('there is no output and no warning: %s', (_, text) => {
		expect(run(text)).toStrictEqual({ status: 0, output: '', log: '' });
	});

	test.each([
		['proto = "0.65"', '0.65'],
		['proto = "latest"', 'latest'],
		['proto = "~0.65"', '~0.65'],
		['proto = "0.65.0.1"', '0.65.0.1'],
		['proto = "v0.65.0"', 'v0.65.0'],
		['proto = "0.65.0-"', '0.65.0-'],
		['proto = 0.65.0', '0.65.0'],
		['proto = "0.65.0" x', '"0.65.0" x'],
		// CRLF: `\r` is not part of the value in the message.
		['proto = latest\r', 'latest'],
	])('a non-exact version gives one warning and an empty output: %s', (line, value) => {
		expect(run(`${line}\n`)).toStrictEqual({
			status: 0,
			output: '',
			log: `::warning::proto in .prototools is "${value}", not an exact x.y.z version: the one used without this line is taken\n`,
		});
	});

	test('the step comes before setup-toolchain and hands it the version', () => {
		const toolchain = steps.findIndex((s) => s.uses?.startsWith('titon/setup-toolchain@'));
		expect(steps.indexOf(protoStep as Step)).toBe(0);
		expect(toolchain).toBeGreaterThan(0);
		expect(steps[toolchain]?.with?.['proto-version']).toBe('${{ steps.proto.outputs.version }}');
	});
});

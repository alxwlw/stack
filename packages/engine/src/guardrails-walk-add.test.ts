import { afterAll, expect, test } from 'bun:test';

import type { Finding } from './findings.ts';
import { checkGuardrails, guardrailsNotes } from './guardrails-rule.ts';
import type { FollowPart } from './guardrails-tool.ts';
import { cleanMade, fakeTool, OK, parts, walk } from './testkit-walk.ts';

afterAll(cleanMade);

// Adding a tool is one entry in the list: the rule and the notes do not change, new lines and findings
// come after the earlier ones.

const FILES = { 'a.alpha': 'x', 'b.beta': 'x', 'c.gamma': 'x' };
const hit = (path: string, rule: string) =>
	OK(JSON.stringify([{ rule, path, line: 3, message: 'msg' }]));
const ROWS = {
	'/bin/alpha a.alpha': hit('a.alpha', 'A1'),
	'/bin/beta b.beta': hit('b.beta', 'B1'),
	'/bin/gamma c.gamma': hit('c.gamma', 'G1'),
	'/bin/gamma --version': OK('1.0.0\n'),
};
const PROTOTOOLS = 'alpha = "1.2.3"\nbeta = "1.2.3"\ngamma = "1.0.0"\n';

test('adding a tool: the line and finding of the new entry follow the earlier ones, which do not change', () => {
	const before: { notes: string[]; findings: Finding[] } = { notes: [], findings: [] };
	walk(
		{
			files: FILES,
			tools: [fakeTool('alpha'), fakeTool('beta')],
			rows: ROWS,
			prototools: PROTOTOOLS,
		},
		({ out }) => {
			before.notes = guardrailsNotes(parts(out));
			before.findings = checkGuardrails(parts(out));
		},
	);
	walk(
		{
			files: FILES,
			tools: [fakeTool('alpha'), fakeTool('beta'), fakeTool('gamma')],
			rows: ROWS,
			prototools: PROTOTOOLS,
		},
		({ out }) => {
			const notes = guardrailsNotes(parts(out));
			expect(notes).toHaveLength(before.notes.length + 1);
			expect(notes.slice(0, 2)).toStrictEqual(before.notes);
			expect(notes[2]).toBe('guardrails gamma 1.0.0: 1 file(s), 1 finding(s)');
			const findings = checkGuardrails(parts(out));
			expect(findings.slice(0, 2)).toStrictEqual(before.findings);
			expect(findings[2]).toStrictEqual({
				code: 'guardrails-violation',
				target: 'c.gamma:3',
				message: 'gamma G1: msg',
			});
			expect(findings).toHaveLength(3);
		},
	);
});

function withStep(
	result: FollowPart<string>,
	check: (o: { notes: string[]; f: Finding[] }) => void,
) {
	const follow = { label: 'beta step', run: () => result };
	walk(
		{
			files: FILES,
			tools: [fakeTool('alpha'), fakeTool('beta', { follow }), fakeTool('gamma')],
			rows: ROWS,
			prototools: PROTOTOOLS,
		},
		({ out }) => {
			check({ notes: guardrailsNotes(parts(out)), f: checkGuardrails(parts(out)) });
		},
	);
}

test('entry step: the line with heading and its findings come after all tools', () => {
	withStep(
		{
			heading: 'h1..h2',
			violations: [{ tool: 'beta', rule: 'S1', path: 's.x', line: 0, message: 'm' }],
		},
		({ notes, f }) => {
			expect(notes.at(-1)).toBe('guardrails beta step h1..h2: 1 finding(s)');
			expect(notes).toHaveLength(4);
			expect(f.at(-1)).toStrictEqual({
				code: 'guardrails-violation',
				target: 's.x',
				message: 'beta S1: m',
			});
			expect(f).toHaveLength(4);
		},
	);
});

test('entry step: skipped gives a line with the reason and no findings', () => {
	withStep({ skipped: 'not a pull request' }, ({ notes, f }) => {
		expect(notes.at(-1)).toBe('guardrails beta step: skipped (not a pull request)');
		expect(f).toHaveLength(3);
	});
});

test('entry step: unavailable gives the line and the unavailability finding with the label target last', () => {
	withStep({ unavailable: 'ERR boom' }, ({ notes, f }) => {
		expect(notes.at(-1)).toBe('guardrails beta step: unavailable');
		expect(f.at(-1)).toStrictEqual({
			code: 'guardrails-unavailable',
			target: 'beta step',
			message: 'ERR boom',
		});
		expect(f).toHaveLength(4);
	});
});

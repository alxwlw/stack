import { expect, test } from 'bun:test';

import type { Held } from './exceptions.ts';
import type { Drift, Finding } from './findings.ts';
import {
	allowedLine,
	checkOutput,
	findingLine,
	fixHint,
	type Line,
	printLines,
	syncOutput,
} from './output.ts';

const drift: Drift = {
	code: 'file-drift',
	file: 'a.txt',
	target: 'a.txt',
	message: 'm',
	fix: 'fixed a.txt',
	change: { file: 'a.txt', kind: 'write', content: 'x' },
};
const byHand: Finding = {
	code: 'dependabot-config',
	target: '.github/dependabot.yml',
	message: 'move to Renovate',
};
const held: Held<Drift> = {
	...drift,
	file: 'b.txt',
	target: 'b.txt',
	suppressedBy: { file: 'b.txt', reason: 'we need our own' },
};
const err = (text: string): Line => ({ stream: 'err', text });
const out = (text: string): Line => ({ stream: 'out', text });

test('findingLine: code, target and message', () => {
	expect(findingLine(byHand)).toBe('dependabot-config: .github/dependabot.yml — move to Renovate');
});

test('allowedLine prints the reason, target and message of a held finding', () => {
	expect(
		allowedLine({
			...drift,
			target: '.editorconfig',
			suppressedBy: { file: '.editorconfig', reason: 'historical indentation' },
		}),
	).toBe('allowed (historical indentation): .editorconfig — m');
});

test.each<[string, Finding[], string]>([
	['sync fixes everything', [drift, drift], '2 finding(s). Fix with: stack sync'],
	[
		'sync fixes nothing',
		[byHand],
		'1 finding(s). stack sync does not fix these — fix them by hand (see above)',
	],
	[
		'a mix',
		[drift, drift, byHand],
		'3 finding(s): 2 fixable with: stack sync, 1 to fix by hand (see above)',
	],
])('fixHint: %s', (_name, blocking, hint) => {
	expect(fixHint(blocking, 'stack')).toBe(hint);
});

test('checkOutput: notes, held, blocking, an empty line, the hint — all in err, code 1', () => {
	expect(
		checkOutput({ findings: [held, drift, byHand], notes: ['note a', 'note b'] }, 'stack'),
	).toStrictEqual({
		code: 1,
		lines: [
			err('note a'),
			err('note b'),
			err('allowed (we need our own): b.txt — m'),
			err('file-drift: a.txt — m'),
			err('dependabot-config: .github/dependabot.yml — move to Renovate'),
			err(''),
			// a held finding does not count in the hint numbers
			err('2 finding(s): 1 fixable with: stack sync, 1 to fix by hand (see above)'),
		],
	});
});

test('checkOutput: nothing blocking: notes and held in err, no drift in out, code 0', () => {
	expect(checkOutput({ findings: [held], notes: ['note'] }, 'stack')).toStrictEqual({
		code: 0,
		lines: [err('note'), err('allowed (we need our own): b.txt — m'), out('canon: no drift')],
	});
});

test('syncOutput: held go to err, then edits and the summary to out', () => {
	expect(syncOutput({ applied: [drift], held: [held] })).toStrictEqual([
		err(allowedLine(held)),
		out('fixed a.txt'),
		out('canon applied'),
	]);
	expect(syncOutput({ applied: [], held: [] })).toStrictEqual([out('canon already up to date')]);
});

test('printLines emits lines in order, each to its own channel', () => {
	const seen: Line[] = [];
	printLines((stream, text) => void seen.push({ stream, text }), [err('a'), out('b'), err('c')]);
	expect(seen).toStrictEqual([err('a'), out('b'), err('c')]);
});

test('fixHint: the command comes as a parameter, not hardcoded in the hint', () => {
	expect(fixHint([drift], 'acme')).toBe('1 finding(s). Fix with: acme sync');
	expect(fixHint([byHand], 'acme')).toBe(
		'1 finding(s). acme sync does not fix these — fix them by hand (see above)',
	);
	expect(fixHint([drift, byHand], 'acme')).toBe(
		'2 finding(s): 1 fixable with: acme sync, 1 to fix by hand (see above)',
	);
	expect(checkOutput({ findings: [drift], notes: [] }, 'acme').lines.at(-1)).toStrictEqual({
		stream: 'err',
		text: '1 finding(s). Fix with: acme sync',
	});
});

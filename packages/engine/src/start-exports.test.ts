// The type declaration of the ./start entry is a copy of the signatures of start.mjs: `tsc --build` compares them, not a test run.
import { expect, test } from 'bun:test';

import * as real from './start.mjs';
import type * as Declared from './start-exports.d.mts';

// Type identity, not assignability: a function with fewer parameters is assignable to one with more,
// and a void result accepts any.
type Identical<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

// The keys are all the names of the declaration: a name the module lacks and a new name without a line below are type errors too.
type Matches = {
	[K in keyof typeof Declared]: K extends keyof typeof real
		? Identical<(typeof real)[K], (typeof Declared)[K]>
		: false;
};

test('the names of the ./start declaration exist in start.mjs', () => {
	const matches: Matches = { start: true };
	expect(Object.keys(real)).toEqual(expect.arrayContaining(Object.keys(matches)));
});

// The former address of the Renovate presets: repositories that name `alxwlw/stack//renovate/…` get the preset of the canon.
// These files have no content of their own: anything beyond the forwarding would diverge from alxwlw/canon.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import JSON5 from 'json5';

import { ROOT } from '../packages/engine/src/testkit.ts';

const DIR = join(ROOT, 'renovate');
const NAMES = ['automerge', 'canon', 'night'];

test('renovate/ holds exactly the three presets of the former address', () => {
	expect(readdirSync(DIR).toSorted()).toStrictEqual(NAMES.map((name) => `${name}.json5`));
});

test.each(NAMES)('renovate/%s.json5 only forwards to the same canon preset on v1', (name) => {
	expect(JSON5.parse(readFileSync(join(DIR, `${name}.json5`), 'utf8'))).toStrictEqual({
		$schema: 'https://docs.renovatebot.com/renovate-schema.json',
		extends: [`github>alxwlw/canon//renovate/${name}.json5#v1`],
	});
});

import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { OWNER_CANON, OWNER_PACKAGE } from './testkit-owner.ts';

test('readCanonPackage: dir — canon/ рядом с package.json, manifest — разобранный package.json', () => {
	expect(OWNER_CANON.dir).toBe(join(OWNER_PACKAGE, 'canon'));
	expect((OWNER_CANON.manifest as { name: string }).name).toBe('@alxwlw/stack');
});

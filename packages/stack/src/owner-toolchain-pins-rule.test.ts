import { pinCopies, pinSiteKind } from '@alxwlw/stack-engine/internal/toolchain-pins.ts';
import { expect, test } from 'bun:test';

import { loadCanon, OWNER_SOURCE } from './testkit-owner.ts';

// Канон-файлы workflow ни в одну группу не входят, поэтому with пуст.
test('в канон-файлах копий пинов нет — правило вправе их не смотреть', () => {
	let seen = 0;
	for (const profile of OWNER_SOURCE.settings.profiles) {
		for (const f of loadCanon({ profile, with: [], exceptions: [] }).files) {
			const kind = pinSiteKind(f.dest);
			if (kind === undefined) continue;
			seen += 1;
			expect(pinCopies(kind, f.content)).toStrictEqual([]);
		}
	}
	expect(seen).toBeGreaterThan(0);
});

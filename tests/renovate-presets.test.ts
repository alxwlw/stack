// Прежний адрес пресетов Renovate: репозитории, что называют `alxwlw/stack//renovate/…`, получают пресет канона.
// Своего содержимого у этих файлов нет: всё, что сверх переадресации, разошлось бы с alxwlw/canon.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import JSON5 from 'json5';

import { ROOT } from '../packages/engine/src/testkit.ts';

const DIR = join(ROOT, 'renovate');
const NAMES = ['automerge', 'canon', 'night'];

test('в renovate/ ровно три пресета прежнего адреса', () => {
	expect(readdirSync(DIR).toSorted()).toStrictEqual(NAMES.map((name) => `${name}.json5`));
});

test.each(NAMES)('renovate/%s.json5 только переадресует на тот же пресет канона на v1', (name) => {
	expect(JSON5.parse(readFileSync(join(DIR, `${name}.json5`), 'utf8'))).toStrictEqual({
		$schema: 'https://docs.renovatebot.com/renovate-schema.json',
		extends: [`github>alxwlw/canon//renovate/${name}.json5#v1`],
	});
});

// Объявление типов входа ./start — копия сигнатур start.mjs: сравнивает их `tsc --build`, не прогон тестов.
import { expect, test } from 'bun:test';

import * as real from './start.mjs';
import type * as Declared from './start-exports.d.mts';

// Тождество типов, а не присваиваемость: функция с меньшим числом параметров присваивается функции с большим,
// а результат void принимает любой.
type Identical<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

// Ключи — все имена объявления: имя, которого нет у модуля, и новое имя без строки ниже — тоже ошибка типов.
type Matches = {
	[K in keyof typeof Declared]: K extends keyof typeof real
		? Identical<(typeof real)[K], (typeof Declared)[K]>
		: false;
};

test('имена объявления ./start есть у start.mjs', () => {
	const matches: Matches = { start: true };
	expect(Object.keys(real)).toEqual(expect.arrayContaining(Object.keys(matches)));
});

// Объявление типов входа пакета — копия сигнатур main.mjs: сравнивает их `tsc --build`, не прогон тестов.
import { expect, test } from 'bun:test';

import * as real from './main.mjs';
import type * as Declared from './main-exports.d.mts';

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

test('имена объявления входа пакета есть у main.mjs', () => {
	const matches: Matches = { run: true, main: true };
	expect(Object.keys(real)).toEqual(expect.arrayContaining(Object.keys(matches)));
});

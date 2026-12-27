import { check } from '@alxwlw/stack-engine/internal/check.ts';
import type { FindingCode } from '@alxwlw/stack-engine/internal/findings.ts';
import { testCanon, testRepo } from '@alxwlw/stack-engine/internal/testkit.ts';
import { expect, test } from 'bun:test';

import { canonFile } from './testkit-owner.ts';

// Пин node у testCanon нарочно не совпадает с реальным каноном (26.x): иначе тест engines-node
// не отличит canon.pins.node от зашитой константы.
const canon = testCanon({ catalogs: { dev: { oxlint: '1.83.0' }, libs: { react: '19.2.7' } } });

// Находки заданных кодов у репозитория, согласованного с каноном, с правками теста (null удаляет файл).
const found = (over: Record<string, string | null>, ...codes: FindingCode[]) =>
	check(testRepo(canon, over), canon, []).filter((f) => codes.includes(f.code));

// Конфиг Renovate теста вместо засеянного стендом: у репозитория один конфиг.
const renovate = (over: Record<string, string>) =>
	found({ 'renovate.json5': null, ...over }, 'renovate-preset', 'unreadable-file');

test('renovate-preset: засев канона проходит проверку', () => {
	const seed = canonFile('renovate.json5').replaceAll('github>alxwlw/', 'github>test/');
	expect(renovate({ 'renovate.json5': seed })).toEqual([]);
});

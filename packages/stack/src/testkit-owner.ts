import { join } from 'node:path';

import { type Canon, canonFor, readCanonSource } from './canon.ts';
import { type CanonPackage, readCanonPackage } from './canon-package.ts';
import type { StackConfig } from './config.ts';

// Канон владельца как пакет: корень packages/stack, откуда читаются canon/ и package.json.
export const OWNER_PACKAGE: string = join(import.meta.dir, '..');
export const OWNER_CANON: CanonPackage = readCanonPackage(OWNER_PACKAGE);

// Канон владельца под конфигурацию потребителя: чтение пакета и чистый выбор canonFor.
export function loadCanon(cfg: StackConfig): Canon {
	return canonFor(readCanonSource(OWNER_CANON), cfg);
}

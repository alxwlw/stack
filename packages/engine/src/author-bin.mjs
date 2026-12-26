#!/usr/bin/env node
import { underBun } from './start.mjs';

await underBun(
	() => 'stack-engine',
	async () => (await import('./author-main.ts')).main(),
);

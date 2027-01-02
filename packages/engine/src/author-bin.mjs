#!/usr/bin/env node
import { underBun } from './start.mjs';

await underBun(
	() => 'keepcanon',
	async () => (await import('./author-main.ts')).main(),
);

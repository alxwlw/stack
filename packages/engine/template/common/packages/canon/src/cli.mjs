#!/usr/bin/env node
import { start } from '__ENGINE__/start';

await start(new URL('..', import.meta.url));

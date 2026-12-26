#!/usr/bin/env node
import { start } from '@alxwlw/stack-engine/start';

await start(new URL('..', import.meta.url));

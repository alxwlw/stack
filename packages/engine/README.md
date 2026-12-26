# @alxwlw/stack-engine

The engine behind [`@alxwlw/stack`](https://www.npmjs.com/package/@alxwlw/stack): the rules, the readers and the
`init`, `sync` and `check` commands.

**You probably want `@alxwlw/stack`.** It depends on this package and brings the canon the engine works with.
Installing the engine alone gives you no command and no canon.

The engine knows mechanisms and holds no value of a canon. Files, versions, profiles and the enabled rules come
from a canon package, whose command is one `.mjs` file of three lines:

```js
#!/usr/bin/env node
import { start } from '@alxwlw/stack-engine/start';

await start(new URL('..', import.meta.url));
```

The argument of `start` is the root of the canon package: the directory with `canon/` and `package.json`.

The command runs on [Bun](https://bun.sh). The package has two entry points: `@alxwlw/stack-engine/start` starts
Bun from node (or says that Bun is missing) and calls the command, and `@alxwlw/stack-engine` exports `main`, the
command itself, for code that already runs under Bun. The package shares its version with `@alxwlw/stack`.

More: the [repository guide](https://github.com/alxwlw/stack#readme) and the
[decision on the split](https://github.com/alxwlw/stack/blob/main/docs/adr/0002-engine-knows-mechanisms-canon-knows-values.md).

## License

MIT

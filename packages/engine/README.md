# @alxwlw/stack-engine

The engine behind [`@alxwlw/stack`](https://www.npmjs.com/package/@alxwlw/stack): the rules, the readers and the
`init`, `sync` and `check` commands.

**You probably want `@alxwlw/stack`.** It depends on this package and brings the canon the engine works with.
Installing the engine alone gives you no command and no canon.

The engine knows mechanisms and holds no value of a canon. Files, versions, profiles and the enabled rules come
from a canon package, whose command is one call:

```ts
#!/usr/bin/env bun
import { main } from '@alxwlw/stack-engine';

// The root of the canon package: the directory with `canon/` and `package.json`.
await main(new URL('..', import.meta.url));
```

It runs on [Bun](https://bun.sh). `main` is the only export. The package shares its version with `@alxwlw/stack`.

More: the [repository guide](https://github.com/alxwlw/stack#readme) and the
[decision on the split](https://github.com/alxwlw/stack/blob/main/docs/adr/0002-engine-knows-mechanisms-canon-knows-values.md).

## License

MIT

---
'@alxwlw/stack': minor
---

`--help` and `-h` now print help for the command line and for every command, and `--version` prints the versions of
the canon and the engine. A run without a command prints the general help on stderr and still exits with code 2. A
parsing error now points at `--help` and drops Node's advice about positional arguments.

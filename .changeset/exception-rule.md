---
'@alxwlw/stack-engine': minor
'@alxwlw/stack': minor
---

An exception in the consumer's settings file can be narrowed to one rule with the new optional key `rule`, the code of a finding (the word before the colon in a line of `check`), for both forms of address. Without it an exception holds every finding at its address, as before. A narrowed exception holds only the findings of that code, so one workflow file can keep the finding of one rule while the other rules still check and fix it; an exception on the repo's toolchain file that is narrowed to another rule no longer makes the pin copies compare with the repo's own pins. A `rule` that is not a code an exception can hold is a configuration error (exit code 2); a narrowed exception that covers nothing is reported as stale with the rule named. The generated JSON schema gets the same key.

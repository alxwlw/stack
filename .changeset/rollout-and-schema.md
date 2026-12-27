---
'@alxwlw/stack-engine': minor
---

`stack-engine rollout` and `stack-engine schema`. `rollout` dispatches `<command>-sync.yml`, named after the command of the canon, in every repository of the App installations that has this workflow active, so each canon reaches its own consumers only; `rollout --list` prints them. `schema` writes `schema.json` next to the `canon/` directory of the canon package, and `schema --check` fails when the file is stale. `schema.json` of `@alxwlw/stack` is now written by this command: the same schema, every object and list on its own lines.

---
'@alxwlw/stack': minor
---

Two new opt-in file groups for the `node` profile, both synced verbatim.

`deploy` puts `scripts/ci/deploy-env.sh` in place: it re-points the floating tags of the images at the build of a
commit and then moves the `env/<production|staging>` branch to that commit. See
[Environment branch](https://github.com/alxwlw/stack#environment-branch).

`healthcheck` puts `scripts/healthcheck.mjs` in place: the container healthcheck that asks Redis for the readiness key
`sg:service:healthy:<name>`. The repository installs `ioredis` itself; the script is written for `ioredis` 6, and
with an older one the output stays as clean but the reason may be another code. See
[Readiness key](https://github.com/alxwlw/stack#readiness-key).

A repository that enables a group and already has its own file at that path: `sync` overwrites it with the canon's
file, so compare the two first. A healthcheck of your own may differ in behaviour: this one goes to `localhost` when
neither `REDIS_URL` nor `REDIS_HOST` is set, exits `2` without a service name and sets no deadline on a reply, so keep
a `--timeout` on the container healthcheck. It sends `REDIS_PASSWORD` only together with `REDIS_USERNAME`: for a Redis
that has only `requirepass`, set `REDIS_USERNAME=default` or `REDIS_URL`.
The script prints its own lines only, so that the address, the user and the password stay out of the health log: a
check that could not ask Redis prints `healthcheck error: <reason>` with a fixed text or an error code, and a refused
`SELECT` prints `healthcheck warning: …`. A healthcheck of your own that printed the message of an error now prints a
code. Percent-encode the user and the password in `REDIS_URL`: a URL that does not parse ends with code `1` and
`healthcheck error: REDIS_URL is not a valid URL`.

`sync` does not set the executable bit, so call the files through `bash`, `node` or `bun`. Without the new groups
nothing changes.

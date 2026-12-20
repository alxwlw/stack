# @alxwlw/stack

## 1.22.1

### Patch Changes

- 18d0df6: The `canon.json5` Renovate preset turns on `osvVulnerabilityAlerts`: Renovate starts opening `[SECURITY]` pull requests for direct dependencies with a known vulnerability, read from osv.dev. With the automerge preset a patch vulnerability fix merges without the 3-day wait. It takes effect when the `v1` tag moves, and the Dependabot alerts permission of the Renovate App can be removed.
- a343e0f: The npm page of every package has a README, a description, keywords and a link to its directory. `@alxwlw/stack` and `@alxwlw/stack-engine` had no README before.
- 97e8819: The rollout reaches every repository where the App is installed and the sync workflow is active on the default branch. There is no list to join any more, and the dispatch goes to the repository's default branch. A delivery that did not happen turns the rollout run red.
- Updated dependencies [a343e0f]
  - @alxwlw/stack-engine@1.22.1
  - @alxwlw/repo-rules@1.22.1

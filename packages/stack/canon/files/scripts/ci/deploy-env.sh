#!/usr/bin/env bash
# Canon file — sync-managed: edits happen in alxwlw/stack, not here.
#
# Moves an environment to SHA: first re-points the environment's floating image tags at the immutable tag of SHA, then
# pushes refs/heads/env/<ENVIRONMENT> to SHA. Dokploy, or another listener of that branch, deploys on the push.
# Contract: https://github.com/alxwlw/stack#environment-branch
#
# Env: ENVIRONMENT (production|staging), SHA (full 40-character commit sha), IMAGES ("<repository>:<floating tag> …").
# Optional: SOURCE_TAG (the immutable tag to promote, default SHA), REMOTE (default origin), PUSH_FLAGS (extra
# `git push` flags, e.g. --no-verify), GITHUB_OUTPUT (gets action=deployed|already-deployed|superseded).
# Exit: 0 — deployed, already-deployed or superseded; 1 — diverged or unreadable remote; 2 — bad inputs;
# a failed promote, fetch or push ends the run with the non-zero code of docker or git.
set -euo pipefail

for name in ENVIRONMENT SHA IMAGES; do
	if [ -z "${!name:-}" ]; then
		echo "deploy-env: missing env $name" >&2
		exit 2
	fi
done
case "$ENVIRONMENT" in
production | staging) ;;
*)
	echo "deploy-env: ENVIRONMENT must be production or staging" >&2
	exit 2
	;;
esac
if ! [[ "$SHA" =~ ^[0-9a-f]{40}$ ]]; then
	echo "deploy-env: SHA must be a full 40-character sha" >&2
	exit 2
fi
read -r -a image_refs <<<"$IMAGES"
for image in "${image_refs[@]}"; do
	if ! [[ "$image" =~ ^[^:[:space:]]+:[A-Za-z0-9_.-]+$ ]]; then
		echo "deploy-env: IMAGES entry '$image' is not <repository>:<floating tag>" >&2
		exit 2
	fi
done

remote="${REMOTE:-origin}"
source_tag="${SOURCE_TAG:-$SHA}"
branch="env/$ENVIRONMENT"
read -r -a push_flags <<<"${PUSH_FLAGS:-}"

emit() {
	echo "deploy-env: $branch → $1 ($SHA)"
	if [ -n "${GITHUB_OUTPUT:-}" ]; then
		echo "action=$1" >>"$GITHUB_OUTPUT"
	fi
}

# The environment's current commit. `ls-remote --exit-code` answers 2 when the branch does not exist yet.
set +e
line=$(git ls-remote --exit-code "$remote" "refs/heads/$branch")
rc=$?
set -e
case "$rc" in
0)
	head="${line%%[[:space:]]*}"
	git fetch -q "$remote" "refs/heads/$branch"
	;;
2) head="" ;;
*)
	echo "deploy-env: cannot read $branch from $remote (git ls-remote exit $rc)" >&2
	exit 1
	;;
esac

if [ -z "$head" ]; then
	action=deployed
elif [ "$head" = "$SHA" ]; then
	action=already-deployed
elif git merge-base --is-ancestor "$head" "$SHA"; then
	action=deployed
elif git merge-base --is-ancestor "$SHA" "$head"; then
	# A newer commit is already out (a re-run of an older run): moving back would be a silent rollback.
	emit superseded
	exit 0
else
	echo "::error::deploy-env: $branch is at $head, which is neither behind nor ahead of $SHA: its history diverged. Move it on purpose with the rollback workflow (force: true)." >&2
	exit 1
fi

# Promote before the push: Dokploy pulls the floating tag seconds after it sees the push. On already-deployed the
# promote alone re-asserts the invariant "floating tag = image of the branch head".
for image in "${image_refs[@]}"; do
	docker buildx imagetools create --tag "$image" "${image%:*}:$source_tag"
done

if [ "$action" = deployed ]; then
	git push ${push_flags[@]+"${push_flags[@]}"} "$remote" "$SHA:refs/heads/$branch"
fi
emit "$action"

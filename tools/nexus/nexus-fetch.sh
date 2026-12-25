#!/bin/bash
# nexus-fetch.sh <bundle>: take the refs of a bundle pushed from the host. Prints each ref and its hash as the
# repository now has it, and fails (exit 1) when one did not arrive, so a lane reads the ref back here and
# does not queue a job on a commit that is not on Nexus.
# The fetch is tried twice. On 24 December 2026 one failed with "fatal: bad object worktrees/<job>/HEAD" while
# another job's worktree was being made in the same repository, and passed seconds later.
set -u
take() { git -C "$HOME/mira" fetch -q "$1" '+refs/*:refs/*'; }
if ! take "$1"; then
  echo "nexus-fetch: the fetch failed, trying once more in 3 s" >&2
  sleep 3
  take "$1" || { echo "NEXUS FETCH FAILED twice: $1" >&2; exit 1; }
fi
missing=0
while read -r sha ref; do
  got="$(git -C "$HOME/mira" rev-parse -q --verify "$ref" 2>/dev/null)"
  if [ "$got" = "$sha" ]; then
    echo "$sha ${ref#refs/remotes/}"
  else
    echo "NEXUS FETCH MISSING ${ref#refs/remotes/}: the bundle has $sha, the repository has ${got:-nothing}" >&2
    missing=1
  fi
done < <(git bundle list-heads "$1")
exit $missing

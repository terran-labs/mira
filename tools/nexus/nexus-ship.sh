#!/bin/bash
# ON THE HOST. nexus-ship.sh <branch>...: bundle pushed branches for Nexus, without what it has already.
# Prints the local bundle for node_transfer and its path on Nexus.
set -eu
[ $# -gt 0 ] || { echo "usage: nexus-ship.sh <branch on origin>..."; exit 2; }
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"  # the checkout this script is in
git fetch -q origin
OUT="$PWD/.runtime/nexus"; mkdir -p "$OUT"
FILE="$OUT/$(printf '%s' "$1" | tr '/' '-')-$(date +%H%M%S).bundle"
REFS=(); for b in "$@"; do REFS+=("refs/remotes/origin/${b#origin/}"); git rev-parse -q --verify "refs/remotes/origin/${b#origin/}" >/dev/null || { echo "origin has no branch $b: push it first"; exit 1; }; done
# Nexus was set up with main at 24be4cdb1 and release/beta-3527 at 031574f57.
git bundle create -q "$FILE" "${REFS[@]}" ^24be4cdb1 ^031574f57
for r in "${REFS[@]}"; do echo "commit      $(git rev-parse "$r")  ${r#refs/remotes/origin/}"; done
echo "localPath   $FILE ($(du -h "$FILE" | cut -f1 | tr -d ' '))"
# TMPDIR here belongs to the host. NEXUS_BUNDLES can name the resolved scratch folder on Nexus.
echo "remotePath  ${NEXUS_BUNDLES:-<TMPDIR on Nexus>}/$(basename "$FILE")"

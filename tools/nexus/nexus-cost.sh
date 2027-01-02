#!/bin/bash
# nexus-cost.sh <commit A> <commit B> [name] [options for nexus-cost.mjs]
# Desktop frame cost of B against A, with A measured twice as its own control. Runs alone among our jobs.
# Same commit twice measures the noise floor. Options: --rounds 6  --levels 2,3  --params '{"id":1}'
#   --sky (camera tilted up)  --passes (GPU time of each render pass too)
#   --params-b '{"id":1}' (settings of B alone)  --cube (a reflection cube refresh forced in every frame: a worst case)
set -u
[ $# -ge 2 ] || { sed -n 2,7p "$0"; exit 2; }
R="$HOME/mira-runner"
. "$R/nexus-lanes.sh"; queue_only cost "$@"
A="$("$R/nexus-build.sh" "$1" | tail -1)" || exit 1
B="$("$R/nexus-build.sh" "$2" | tail -1)" || exit 1
[ -d "$A/dist" ] && [ -d "$B/dist" ] || { echo "no build: $A $B"; exit 1; }
shift 2
NAME="cost-$(basename "$A")-$(basename "$B")-$(date +%m%d-%H%M%S)"
case "${1:---}" in --*) ;; *) NAME="$1"; shift ;; esac
case "$NAME" in ''|[!A-Za-z0-9]*|*[!A-Za-z0-9._~-]*) echo "the name is one folder name" >&2; exit 2 ;; esac
OUT="$HOME/mira-out/$NAME"; mkdir -p "$OUT"
# An earlier run of this name left its verdict here. This one may end before it measures anything.
rm -f "$OUT/cost.md" "$OUT/summary.json"
. "$R/nexus-lib.sh"
# The measuring tool comes from one fixed checkout, so both builds are timed by the same code.
TOOLS=c424468be96576c7d3413dcd7bcacba8c00ea9e3 # d4ad795a3 (031574f57 plus the pass timing hook, #709) with hooks that fit Three r187 and r188 (#1482)
T="$HOME/mira-tools-${TOOLS:0:9}"; export NEXUS_TOOLS="$T"
[ -d "$T/node_modules" ] || { git -C "$HOME/mira" worktree add -q --force --detach "$T" "$TOOLS" && cp -Rc "$HOME/mira-nm/8193206baa7bae66/node_modules" "$T/node_modules"; } || die "no $T"
python3 "$R/nexus-alone.py" "${NEXUS_TIMEOUT_S:-3600}" node "$R/nexus-cost.mjs" "$A" "$B" --out "$OUT" "$@" 2>"$OUT/progress.log"; RC=$?
[ $RC = 0 ] || [ $RC = 3 ] || [ $RC = 4 ] || [ $RC = 5 ] || tail -15 "$OUT/progress.log"
echo "NEXUS COST rc=$RC out=$OUT"
exit $RC

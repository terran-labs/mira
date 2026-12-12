#!/bin/sh
# renders.sh <tag> <scene>...: each scene is its own heavy.sh job, one after another; a sheet after each.
TAG="$1"; shift
OUT=/Users/vtn/Movies/MiraWeekly/weeks/2026-W50/drafts
cd /private/tmp/mira-535-scenes || exit 1
for S in "$@"; do
  N=$(basename "$S" .json)
  LOG=/tmp/mira-535-driver/render-$N-$TAG.log
  MIRA_HEAVY_TIMEOUT_S=1200 /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema.mjs --scene "tools/scenes/cinema/w50/$S" --draft --out "$OUT" > "$LOG" 2>&1
  RC=$?
  CLIP=$(grep -o "done: [^,]*" "$LOG" | sed 's/done: //')
  if [ $RC -eq 0 ] && [ -n "$CLIP" ]; then /tmp/mira-535-driver/sheet.sh "$CLIP" "w50-$N-$TAG"; else echo "FAILED $N rc $RC: $(grep -v safe-chain "$LOG" | tail -3 | tr '\n' ' ' | cut -c1-400)"; fi
done
echo "renders done"

#!/bin/sh
# masters.sh <scene>...: one ProRes master at a time; waits for load <= 20; three stills after each.
OUT=/Users/vtn/Movies/MiraWeekly/weeks/2026-W50/masters
mkdir -p "$OUT/stills"
cd /private/tmp/mira-535-scenes || exit 1
for S in "$@"; do
  N=$(basename "$S" .json)
  FR=$(python3 -c "import json;s=json.load(open('tools/scenes/cinema/w50/masters/$S'));print(round(s['duration']*s['fps']))" 2>/dev/null)
  EXTRA=""
  if [ "$N" = "02-kelp-v4" ]; then EXTRA="--frames 300"; FR=300; fi
  W=0
  while [ $W -lt 80 ]; do
    L=$(sysctl -n vm.loadavg | awk '{print int($2)}')
    [ "$L" -le 20 ] && break
    sleep 30; W=$((W+1))
  done
  LIMIT=$((FR * 3 + 900))
  T0=$(date +%s)
  LOG=/tmp/mira-535-driver/master-$N.log
  echo "$N: frames $FR, load $(sysctl -n vm.loadavg), limit ${LIMIT}s, start $(date +%H:%M:%S)"
  MIRA_HEAVY_TIMEOUT_S=$LIMIT /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema.mjs --scene "tools/scenes/cinema/w50/masters/$S" --out "$OUT" $EXTRA > "$LOG" 2>&1
  RC=$?
  CLIP=$(grep -o "done: [^,]*" "$LOG" | sed 's/done: //')
  echo "$N: rc $RC in $(( $(date +%s) - T0 )) s, $(grep -o 'load average [0-9. ]* at start, [0-9. ]* at end' "$LOG")"
  if [ $RC -eq 0 ] && [ -n "$CLIP" ]; then
    ls -l "$CLIP" | awk '{print "  " $5 " bytes " $9}'
    D=$(/opt/homebrew/bin/ffprobe -v error -show_entries format=duration -of csv=p=0 "$CLIP")
    for P in start mid end; do
      case $P in start) TS=0.2;; mid) TS=$(echo "$D/2" | bc -l);; end) TS=$(echo "$D-0.2" | bc -l);; esac
      /opt/homebrew/bin/ffmpeg -loglevel error -y -ss "$TS" -i "$CLIP" -frames:v 1 -vf scale=1280:-1 "$OUT/stills/$N-$P.png"
    done
  else echo "  FAILED: $(grep -v safe-chain "$LOG" | tail -3 | tr '\n' ' ' | cut -c1-300)"; fi
done
echo "masters done"

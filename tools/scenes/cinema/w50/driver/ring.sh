#!/bin/sh
# Recurring ring crane, unchanged scene, draft only on the fix build (comparison, not a log entry).
O=/Users/vtn/dev/Mira-media/weeks/2026-W50/drafts
L=/tmp/mira-535-driver/one-ring-crane.log
cd /private/tmp/mira-535-film603 || exit 1
timeout 1500 node tools/cinema.mjs --scene tools/scenes/cinema/recurring/ring-crane.json --draft --channel beta --port 5391 --out $O > $L 2>&1
grep -E "filming|done:|Error|Refus" $L | cut -c1-240
F=$(grep -o "done: [^,]*" $L | tail -1 | sed 's/done: //')
[ -n "$F" ] || { tail -8 $L; exit 1; }
B=${F%.*}
/opt/homebrew/bin/ffmpeg -loglevel error -y -i "$F" -vf "fps=1.2,scale=400:-1,tile=6x2,format=rgb24" -frames:v 1 "$B-sheet.png"
echo "sheet: $B-sheet.png"

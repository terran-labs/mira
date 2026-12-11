#!/bin/sh
# One shot per job: one.sh SCENE [extra cinema args...]. Writes the draft and its 8-bit sheet to drafts/.
S=$1; shift
O=/Users/vtn/dev/Mira-media/weeks/2026-W50/drafts
cd /private/tmp/mira-535-film603 || exit 1
timeout 1500 node tools/cinema.mjs --scene tools/scenes/cinema/w50/$S.json --draft --open-gate --port 5391 --out $O "$@" > /tmp/mira-535-driver/one-$S.log 2>&1
grep -E "filming|done:|Error|Refus|stamp" /tmp/mira-535-driver/one-$S.log | cut -c1-240
F=$(grep -o "done: [^,]*" /tmp/mira-535-driver/one-$S.log | tail -1 | sed 's/done: //')
[ -n "$F" ] || { tail -8 /tmp/mira-535-driver/one-$S.log; exit 1; }
B=${F%.*}
/opt/homebrew/bin/ffmpeg -loglevel error -y -i "$F" -vf "fps=12/$(/opt/homebrew/bin/ffprobe -v error -show_entries format=duration -of csv=p=0 "$F"),scale=400:-1,tile=6x2,format=rgb24" -frames:v 1 "$B-sheet.png"
echo "sheet: $B-sheet.png"

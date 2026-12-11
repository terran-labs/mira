#!/bin/sh
# one-in.sh WORKTREE SCENE [args]: one.sh for another worktree, log named by worktree.
W=$1; S=$2; shift 2
O=/Users/vtn/dev/Mira-media/weeks/2026-W50/drafts
L=/tmp/mira-535-driver/one-$(basename $W)-$S.log
cd $W || exit 1
timeout 1500 node tools/cinema.mjs --scene tools/scenes/cinema/w50/$S.json --draft --open-gate --port 5391 --out $O "$@" > $L 2>&1
grep -E "filming|done:|Error|Refus" $L | cut -c1-240
F=$(grep -o "done: [^,]*" $L | tail -1 | sed 's/done: //')
[ -n "$F" ] || { tail -8 $L; exit 1; }
B=${F%.*}
/opt/homebrew/bin/ffmpeg -loglevel error -y -i "$F" -vf "fps=12/$(/opt/homebrew/bin/ffprobe -v error -show_entries format=duration -of csv=p=0 "$F"),scale=400:-1,tile=6x2,format=rgb24" -frames:v 1 "$B-sheet.png"
echo "sheet: $B-sheet.png"

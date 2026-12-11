#!/bin/sh
cd /private/tmp/mira-535-film603 || exit 1
D=/tmp/mira-535-driver/scout-meadow
for n in m p; do
  timeout 300 node tools/cinema.mjs --scene $D/roll-$n.json --draft --open-gate --port 5391 --out $D > $D/roll-$n.log 2>&1
  F=$(grep -o "done: [^,]*" $D/roll-$n.log | sed 's/done: //')
  [ -n "$F" ] && /opt/homebrew/bin/ffmpeg -loglevel error -y -ss 1.7 -i "$F" -vf "scale=480:-1,format=rgb24" -frames:v 1 $D/roll-still-$n.png
  echo "$n ${F:-FAILED}"
done
cd $D && /opt/homebrew/bin/ffmpeg -loglevel error -y -i roll-still-m.png -i roll-still-p.png -filter_complex "hstack=inputs=2,format=rgb24" roll.png && echo sheet ok

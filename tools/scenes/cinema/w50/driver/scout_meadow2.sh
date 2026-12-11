#!/bin/sh
cd /private/tmp/mira-535-film603 || exit 1
D=/tmp/mira-535-driver/scout-meadow
for h in 200 225 250; do
  timeout 300 node tools/cinema.mjs --scene $D/s2-h$h.json --draft --open-gate --port 5391 --out $D > $D/s2-h$h.log 2>&1
  F=$(grep -o "done: [^,]*" $D/s2-h$h.log | sed 's/done: //')
  [ -n "$F" ] && /opt/homebrew/bin/ffmpeg -loglevel error -y -ss 1.7 -i "$F" -vf "scale=480:-1,format=rgb24" -frames:v 1 $D/s2-still-h$h.png
  echo "h$h ${F:-FAILED}"
done
cd $D && /opt/homebrew/bin/ffmpeg -loglevel error -y -i s2-still-h200.png -i s2-still-h225.png -i s2-still-h250.png -filter_complex "hstack=inputs=3,format=rgb24" scout2.png && echo sheet ok

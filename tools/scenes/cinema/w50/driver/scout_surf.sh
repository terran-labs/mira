#!/bin/sh
cd /private/tmp/mira-535-film603 || exit 1
D=/tmp/mira-535-driver/scout-surf
for k in a b c d e f; do
  timeout 300 node tools/cinema.mjs --scene $D/$k.json --draft --open-gate --port 5391 --out $D > $D/$k.log 2>&1
  F=$(grep -o "done: [^,]*" $D/$k.log | sed 's/done: //')
  [ -n "$F" ] && /opt/homebrew/bin/ffmpeg -loglevel error -y -ss 2.5 -i "$F" -vf "scale=480:-1,format=rgb24" -frames:v 1 $D/still-$k.png
  echo "$k ${F:-FAILED}"; [ -n "$F" ] || tail -3 $D/$k.log
done
cd $D && /opt/homebrew/bin/ffmpeg -loglevel error -y -i still-a.png -i still-b.png -i still-c.png -i still-d.png -i still-e.png -i still-f.png -filter_complex "[0][1][2][3][4][5]xstack=inputs=6:layout=0_0|w0_0|w0+w1_0|0_h0|w0_h0|w0+w1_h0,format=rgb24" surf.png && echo sheet ok

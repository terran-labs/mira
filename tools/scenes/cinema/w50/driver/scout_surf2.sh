#!/bin/sh
cd /private/tmp/mira-535-film603 || exit 1
D=/tmp/mira-535-driver/scout-surf
for k in g h i; do
  timeout 300 node tools/cinema.mjs --scene $D/$k.json --draft --open-gate --port 5391 --out $D > $D/$k.log 2>&1
  F=$(grep -o "done: [^,]*" $D/$k.log | sed 's/done: //')
  [ -n "$F" ] && /opt/homebrew/bin/ffmpeg -loglevel error -y -i "$F" -vf "fps=0.5,scale=400:-1,tile=3x1,format=rgb24" -frames:v 1 $D/strip-$k.png
  echo "$k ${F:-FAILED}"; [ -n "$F" ] || tail -3 $D/$k.log
done
cd $D && /opt/homebrew/bin/ffmpeg -loglevel error -y -i strip-g.png -i strip-h.png -i strip-i.png -filter_complex "vstack=inputs=3,format=rgb24" surf2.png && echo sheet ok

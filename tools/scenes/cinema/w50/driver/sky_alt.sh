#!/bin/sh
cd /private/tmp/mira-535-film603 || exit 1
D=/tmp/mira-535-driver/scout-meadow
for y in 300 420 520 650; do
  timeout 300 node tools/cinema.mjs --scene $D/skyalt-$y.json --draft --open-gate --port 5391 --out $D > $D/skyalt-$y.log 2>&1
  F=$(grep -o "done: [^,]*" $D/skyalt-$y.log | sed 's/done: //')
  [ -n "$F" ] && /opt/homebrew/bin/ffmpeg -loglevel error -y -ss 0.8 -i "$F" -vf "scale=480:-1,format=rgb24" -frames:v 1 $D/skyalt-still-$y.png
  echo "$y ${F:-FAILED}"
done
cd $D && /opt/homebrew/bin/ffmpeg -loglevel error -y -i skyalt-still-300.png -i skyalt-still-420.png -i skyalt-still-520.png -i skyalt-still-650.png -filter_complex "hstack=inputs=4,format=rgb24" skyalt.png && echo sheet ok

#!/bin/sh
cd /private/tmp/mira-535-film603 || exit 1
for h in 0 60 120 180 240 300; do
  timeout 300 node tools/cinema.mjs --scene /tmp/mira-535-driver/scout-meadow/h$h.json --draft --open-gate --port 5391 --out /tmp/mira-535-driver/scout-meadow > /tmp/mira-535-driver/scout-meadow/h$h.log 2>&1
  F=$(grep -o "done: [^,]*" /tmp/mira-535-driver/scout-meadow/h$h.log | sed 's/done: //')
  [ -n "$F" ] && /opt/homebrew/bin/ffmpeg -loglevel error -y -i "$F" -vf "scale=480:-1,format=rgb24" -frames:v 1 /tmp/mira-535-driver/scout-meadow/still-h$h.png
  echo "h$h ${F:-FAILED}"
done
cd /tmp/mira-535-driver/scout-meadow && /opt/homebrew/bin/ffmpeg -loglevel error -y -i still-h0.png -i still-h60.png -i still-h120.png -i still-h180.png -i still-h240.png -i still-h300.png -filter_complex "[0][1][2][3][4][5]xstack=inputs=6:layout=0_0|w0_0|w0+w1_0|0_h0|w0_h0|w0+w1_h0,format=rgb24" scout.png && echo sheet ok

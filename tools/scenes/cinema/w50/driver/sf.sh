#!/bin/sh
# One bounded job: each test scene at 4, 8 and 16 sub-frames, 4K, ProRes.
cd /private/tmp/mira-535-scenes || exit 1
for s in ramp aurora; do for n in 4 8 16; do
  timeout 1200 node tools/cinema.mjs --scene /tmp/mira-535-driver/sf/$s.json --subframes $n --port 5379 --out /tmp/mira-535-driver/sf/out-$s-$n 2>&1 | grep -E "done:|Error"
done; done

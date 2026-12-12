#!/bin/sh
cd /private/tmp/mira-535-scenes || exit 1
for y in 450 380 320; do timeout 600 node tools/cinema.mjs --scene /tmp/mira-535-driver/ripple/alt-$y.json --draft --port 5355 --out /tmp/mira-535-driver/ripple/alt 2>&1 | grep -E "done:|Error"; done

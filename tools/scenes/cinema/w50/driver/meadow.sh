#!/bin/sh
cd /private/tmp/mira-535-scenes || exit 1
for w in swamp badlands; do timeout 600 node tools/cinema.mjs --scene /tmp/mira-535-driver/meadow/$w.json --draft --port 5385 --out /tmp/mira-535-driver/meadow/out 2>&1 | grep -E "done:|Error"; done

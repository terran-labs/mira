#!/bin/sh
cd /private/tmp/mira-535-film603 || exit 1
for f in swamp-6 badlands-6 badlands-18; do timeout 600 node tools/cinema.mjs --scene /tmp/mira-535-driver/meadow/$f.json --draft --port 5385 --out /tmp/mira-535-driver/meadow/out 2>&1 | grep -E "done:|Error|Refus"; done

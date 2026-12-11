#!/bin/sh
cd /private/tmp/mira-535-scenes || exit 1
for f in /tmp/mira-535-driver/check43/*.json; do timeout 900 node tools/cinema.mjs --scene $f --draft --port 5377 --out /tmp/mira-535-driver/check43/out 2>&1 | grep -E "done:|Error"; done

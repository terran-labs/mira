#!/bin/sh
cd /private/tmp/mira-535-scenes || exit 1
for f in /tmp/mira-535-driver/sweeps/*.json; do timeout 600 node tools/cinema.mjs --scene $f --draft --out /tmp/mira-535-driver/sweeps/out 2>&1 | grep -E "done:|Error"; done

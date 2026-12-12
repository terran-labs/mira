#!/bin/sh
cd /private/tmp/mira-535-scenes || exit 1
for h in 166 170 174; do timeout 900 node tools/cinema.mjs --scene tools/scenes/cinema/w50/19c-hover-kelp-$h.json --draft --port 5363 --trace 150-269 --out /Users/vtn/dev/Mira-media/weeks/2026-W50/drafts 2>&1 | grep -E "done:|Error|trace frame (150|180|210|240) sub 0"; done

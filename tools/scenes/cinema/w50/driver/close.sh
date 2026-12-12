#!/bin/sh
cd /private/tmp/mira-535-film603 || exit 1
for s in 26a-close-meadow-alpine 26b-close-meadow-swamp; do timeout 900 node tools/cinema.mjs --scene tools/scenes/cinema/w50/$s.json --draft --open-gate --port 5391 --out /Users/vtn/dev/Mira-media/weeks/2026-W50/drafts 2>&1 | grep -E "filming|done:|Error|Refus"; done

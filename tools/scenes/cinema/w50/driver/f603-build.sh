#!/bin/sh
cd /private/tmp/mira-535-film603 || exit 1
timeout 900 npx tsc --noEmit > /tmp/mira-535-driver/f603-tsc.log 2>&1 || { echo "typecheck failed"; tail -15 /tmp/mira-535-driver/f603-tsc.log; exit 1; }
echo "typecheck ok"
timeout 900 npm run build > /tmp/mira-535-driver/f603-build.log 2>&1 || { echo "build failed"; tail -15 /tmp/mira-535-driver/f603-build.log; exit 1; }
echo "built"
O=/Users/vtn/dev/Mira-media/weeks/2026-W50/drafts/brightness-603
for s in 04-night 14-mushrooms; do timeout 600 node tools/cinema.mjs --scene tools/scenes/cinema/w50/$s.json --draft --open-gate --channel beta --frames 45 --port 5387 --out $O 2>&1 | grep -E "filming|done:|Error|Refus"; done

#!/bin/sh
# One heavy job: build dist/ from the filming checkout, then one beta draft of an accepted scene.
cd /private/tmp/mira-535-scenes || exit 1
timeout 900 npx tsc --noEmit > /tmp/mira-535-driver/tsc.log 2>&1 || { echo "typecheck failed"; tail -20 /tmp/mira-535-driver/tsc.log; exit 1; }
echo "typecheck ok"
timeout 900 npm run build > /tmp/mira-535-driver/build.log 2>&1 || { echo "build failed"; tail -20 /tmp/mira-535-driver/build.log; exit 1; }
echo "built"
timeout 1500 node tools/cinema.mjs --scene tools/scenes/cinema/w50/18-cold-open-flight.json --draft --channel beta --out /Users/vtn/dev/Mira-media/weeks/2026-W50/drafts

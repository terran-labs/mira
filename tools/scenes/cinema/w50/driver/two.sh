#!/bin/sh
cd /private/tmp/mira-535-scenes || exit 1
O=/Users/vtn/dev/Mira-media/weeks/2026-W50/drafts
timeout 900 node tools/cinema.mjs --scene tools/scenes/cinema/w50/19e-hover-mantas-day.json --draft --port 5363 --out $O 2>&1 | grep -E "done:|Error"
timeout 900 node tools/cinema.mjs --scene tools/scenes/cinema/w50/21-plants-alpine.json --draft --port 5365 --trace 0-269 --out $O 2>&1 | grep -E "done:|Error|trace frame (0|30|60|90|120|150|180|210|240) sub 0"

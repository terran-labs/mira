#!/bin/sh
# One bounded job: each old scene re-rendered unchanged on v26.12.1012, beta and production defaults.
cd /private/tmp/mira-535-scenes || exit 1
O=/tmp/mira-535-driver/lc
for c in "05-cave 151" "04-night 151" "14-mushrooms 91" "01-cold-open 151"; do
  set -- $c
  for ch in beta production; do
    timeout 900 node tools/cinema.mjs --scene tools/scenes/cinema/w50/$1.json --draft --frames $2 --channel $ch --port 5383 --out $O/$1-$ch 2>&1 | grep -E "filming|done:|Error"
  done
done

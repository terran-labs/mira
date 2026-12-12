#!/bin/sh
cd /private/tmp/mira-535-scenes || exit 1
O=/tmp/mira-535-driver/ripple/out
for v in a-draft c-notemporal d-nocirrus e-noiono; do timeout 600 node tools/cinema.mjs --scene /tmp/mira-535-driver/ripple/$v.json --draft --out $O 2>&1 | grep -E "done:|Error|not in this build"; done
timeout 1200 node tools/cinema.mjs --scene /tmp/mira-535-driver/ripple/b-master.json --out $O 2>&1 | grep -E "done:|Error|not in this build"

#!/bin/bash
# nexus-rest.sh <commit> [name] [smoke url suffix]: the release's local checks on a built commit, as one browser job.
# Boots the real Workers runtime (wrangler from the repo, on 127.0.0.1, no account, no deploy), runs the
# two player smoke test against it, then the startup profile for the lobby and the world.
set -eu
[ $# -ge 1 ] || { sed -n 2,5p "$0"; exit 2; }
R="$HOME/mira-runner"
BUILD="$("$R/nexus-build.sh" "$1" | tail -1)"
export NEXUS_BUILD="$BUILD"
exec "$R/nexus-capture.sh" "$1" "${2:-rest-${1:0:9}}" --limit 1500 \
  --server 'env CI=1 WRANGLER_SEND_METRICS=false node tools/dry-run-server.mjs --dir "$NEXUS_BUILD" --port "$NEXUS_PORT" --ip 127.0.0.1' -- '
# Archive the smoke diagnostics. Only older checkouts need the source rewrite.
export MIRA_SMOKE_OUT="$NEXUS_OUT"
grep -q MIRA_SMOKE_OUT tools/net-smoke.mjs || sed -i "" "s#/tmp/syn3h#$NEXUS_OUT/syn3h#g" tools/net-smoke.mjs
S=0
node tools/net-smoke.mjs "$NEXUS_URL" > "$NEXUS_OUT/net-smoke.log" 2>&1 || S=$?
tail -25 "$NEXUS_OUT/net-smoke.log"; echo "NET SMOKE rc=$S"
P=0
for mode in lobby world; do node tools/startup-profile.mjs "$NEXUS_URL" --mode $mode --runs 3 --label "$mode desktop M3 Ultra" --json "$NEXUS_OUT/startup-$mode.json" 2>&1 | tee "$NEXUS_OUT/startup-$mode.log" || P=1; done
echo "STARTUP PROFILE rc=$P"
exit $((S + P))'

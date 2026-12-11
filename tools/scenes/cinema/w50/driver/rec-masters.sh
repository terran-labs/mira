#!/bin/sh
OUT=/Users/vtn/Movies/MiraWeekly/recurring/2026-W50
cd /private/tmp/mira-535-scenes || exit 1
for S in ring-crane ring-crane-vertical; do
  W=0; while [ $W -lt 80 ]; do L=$(sysctl -n vm.loadavg | awk '{print int($2)}'); [ "$L" -le 20 ] && break; sleep 30; W=$((W+1)); done
  T0=$(date +%s); echo "$S: start $(date +%H:%M:%S), load $(sysctl -n vm.loadavg)"
  MIRA_HEAVY_TIMEOUT_S=2700 /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema.mjs --scene tools/scenes/cinema/recurring/$S.json --out "$OUT" > /tmp/mira-535-driver/recm-$S.log 2>&1
  echo "$S: rc $? in $(( $(date +%s) - T0 )) s; $(grep -o 'done: [^,]*, [0-9.]* [A-Za-z]*' /tmp/mira-535-driver/recm-$S.log); $(grep -o 'load average [0-9. ]* at start, [0-9. ]* at end' /tmp/mira-535-driver/recm-$S.log)"
done
echo "recurring masters done"

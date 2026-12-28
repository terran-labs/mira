: "${TOP:?run it with all.sh}" "${NEW:?run it with all.sh}"  # without them it would write at the root of the disk, and its git commands would reach the clone
# There are no quiet times: the command is refused and a leftover window changes nothing. A release's suite still cuts a cost run off.
H=$(mktemp -d "$TOP/quiet.XXXX") || exit 1; export HOME=$H PATH=$H/bin:$PATH; mkdir -p $H/bin $H/mira-runner $H/mira-queue/waiting
echo '{"file": "x.tgz", "by": "thread-one", "sha256": "0", "size": 1, "at": 1, "why": "a list has to be there"}' > $H/mira-queue/keep.jsonl
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > $H/bin/iostat; chmod +x $H/bin/iostat
for s in suite capture run rest; do printf '#!/bin/bash\nsleep 2; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > $H/mira-runner/nexus-$s.sh; done
printf '#!/bin/bash\nsleep 14; echo "NEXUS COST rc=0 out=/none"\n' > $H/mira-runner/nexus-cost.sh
N=$(date +%s); J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"$3\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"y\"],\"added\":$((N - $4 * 60))}" > $H/mira-queue/waiting/$1.json; }
Q() { python3 -I $NEW "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
Q quiet; Q quiet 25:00 03:00; Q quiet 23:59 00:30; Q quiet off
J old-suite suite b 50; J cost-1 cost b 40; J cost-2 cost b 30; echo "$((N - 5)) $((N + 3600))" > $H/mira-queue/quiet
Q list | tail -2
( sleep 9; J beta-suite suite release/beta-9 0 ) &
Q work --hours 0.02 --memory 40; Q quiet

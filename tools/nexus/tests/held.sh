: "${TOP:?run it with all.sh}" "${NEW:?run it with all.sh}"  # without them it would write at the root of the disk, and its git commands would reach the clone
H=$(mktemp -d "$TOP/held.XXXX") || exit 1; export HOME=$H PATH=$H/bin:$PATH; mkdir -p $H/bin $H/mira-runner $H/mira-queue/waiting
echo '{"file": "x.tgz", "by": "thread-one", "sha256": "0", "size": 1, "at": 1, "why": "a list has to be there"}' > $H/mira-queue/keep.jsonl
# Under one idle core, whatever the machine has. It was 25 percent: 3 cores on the release Mac, but 8 on Nexus, where a `run` rightly starts beside.
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n78 20 %s 1 1 1\\n"\n' "$(python3 -I -c 'import os; print(max(1, 60 // os.cpu_count()))')" > $H/bin/iostat; chmod +x $H/bin/iostat
for s in suite capture run cost rest; do printf '#!/bin/bash\nsleep 6; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > $H/mira-runner/nexus-$s.sh; done
N=$(date +%s); J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\"],\"added\":$((N - $3 * 60))}" > $H/mira-queue/waiting/$1.json; }
J first-capture capture 60; J old-suite suite 50; J young-capture capture 5; J young-run run 1; J run-b run 1; J run-c run 1
python3 -I $NEW work --hours 0.016 --memory 40

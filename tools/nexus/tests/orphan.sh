: "${TOP:?run it with all.sh}" "${NEW:?run it with all.sh}"  # without them it would write at the root of the disk, and its git commands would reach the clone
H=$(mktemp -d "$TOP/or.XXXX") || exit 1; export HOME=$H
mkdir -p $H/mira-runner $H/mira-queue/{running,results}
echo '{"file": "x.tgz", "by": "thread-one", "sha256": "0", "size": 1, "at": 1, "why": "a list has to be there"}' > $H/mira-queue/keep.jsonl
for s in suite capture run cost rest; do printf '#!/bin/bash\nsleep ${T:-1}; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > $H/mira-runner/nexus-$s.sh; done
git init -q $H/mira; cd $H/mira || exit 1; git -c user.name=t -c user.email=t@t commit -q --allow-empty -m "$H"; A=$(git rev-parse HEAD)  # a commit no other test has: a job counts as going on when any process runs that script on that commit
J() { echo "{\"id\":\"$1\",\"kind\":\"$2\",$4\"args\":[\"$A\"$3],\"added\":1}" > $H/mira-queue/running/$1.json; }
J done-capture capture ',"n1","--","x"'; echo "NEXUS CAPTURE FAILED $A rc=3 wall=9s out=/nonexistent" > $H/mira-queue/results/done-capture.log
J done-suite suite '' '"type":"suite","worker":999999,'; echo "NEXUS SUITE PASS $A typecheck=0" > $H/mira-queue/results/done-suite.log
J cut suite ''
J cut-twice capture ',"n2","--","x"' '"type":"capture","again":true,'
J alive capture ',"n3","--","x"' '"type":"capture",'
T=70 bash $H/mira-runner/nexus-capture.sh $A n3 & L=$!
python3 -I $NEW work --hours 0.0125 --memory 40 2>&1 | grep -v -i 'safe-chain\|npm install'
python3 -I $NEW list 2>&1 | grep -v -i 'safe-chain\|npm install'
kill $L

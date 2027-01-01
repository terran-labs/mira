: "${TOP:?run it with all.sh}" "${NEW:?run it with all.sh}"  # without them it would write at the root of the disk, and its git commands would reach the clone
H=$(mktemp -d "$TOP/v2.XXXX") || exit 1; export HOME=$H
mkdir -p $H/mira-runner $H/mira-queue/waiting
echo '{"file": "x.tgz", "by": "thread-one", "sha256": "0", "size": 1, "at": 1, "why": "a list has to be there"}' > $H/mira-queue/keep.jsonl
for s in suite capture run cost rest; do printf '#!/bin/bash\nsleep ${T:-1}; echo "NEXUS CAPTURE DONE $*" | cut -c1-80\n' > $H/mira-runner/nexus-$s.sh; done
git init -q $H/mira; cd $H/mira || exit 1; g() { git -c user.name=t -c user.email=t@t "$@"; }
c() { g commit -q --allow-empty -m "$1"; git rev-parse HEAD; }
A=$(c a); git update-ref refs/remotes/origin/feat/900-look $A; B=$(c b); git update-ref refs/remotes/origin/fix/829-ice $B; C=$(c c); git update-ref refs/remotes/origin/release/beta-3528 $C
D=$(c d)
Q="python3 -I $NEW"; q() { $Q "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
echo "{\"id\":\"old1\",\"kind\":\"capture\",\"args\":[\"$A\",\"fleet831-before\",\"--\",\"node x\"],\"added\":1}" > $H/mira-queue/waiting/old1.json
echo "{\"id\":\"old2\",\"kind\":\"capture\",\"args\":[\"$C\",\"825-new\",\"--\",\"node tools/gear-fx-clips.mjs\"],\"added\":2}" > $H/mira-queue/waiting/old2.json
q adopt; q accept add 829 '#831'; q urgent add feat/900-look
q add suite $A; S=$(q add suite $B); echo "$S"; q add suite $C; q add cost $A $B
q add run $A look -- 'x'; q add capture $A look1 -- 'node a'; q add capture $A look1 -- 'node a'; q add capture $B look1 -- 'node b'
git update-ref refs/remotes/origin/fix/829-ice $D; q add suite $D
q list; echo "--- replaced:"; cat $H/mira-queue/results/*.txt
q work --hours 0.008 --memory 40
q list

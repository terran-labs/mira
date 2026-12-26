: "${TOP:?run it with all.sh}" "${NEW:?run it with all.sh}"  # without them it would write at the root of the disk, and its git commands would reach the clone
H=$(mktemp -d "$TOP/ord.XXXX") || exit 1; export HOME=$H; mkdir -p $H/mira-queue/waiting; echo 5 > $H/mira-queue/accept
echo '{"file": "x.tgz", "by": "thread-one", "sha256": "0", "size": 1, "at": 1, "why": "a list has to be there"}' > $H/mira-queue/keep.jsonl
N=$(date +%s)
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"$3\",\"issues\":[\"$4\"],\"name\":\"\",$6\"args\":[\"x\"],\"added\":$((N - $5 * 60))}" > $H/mira-queue/waiting/$1.json; }
J later-45 suite b 9 45; J accepted-20 suite b 5 20; J accepted-10 suite b 5 10; J later-35 suite b 9 35; J later-5 suite b 9 5
J cost-60 cost b 5 60; J cost-1 cost b 9 1 '"first":true,'; J release-1 suite release/beta-1 9 1; J near-2 capture b 9 2
Q() { python3 -I $NEW "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
Q next --by t near-2 word; Q accept 882; Q accept add 6 later-35; Q accept remove 6; Q list

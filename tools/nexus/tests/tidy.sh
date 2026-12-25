#!/bin/bash
# tidy.sh <nexus-queue.py>: a capture's folder goes once it is old and its archive holds all of it, and stays in every other case
# (nexus-tidy.py, #1066). It deletes what builders look at, so each reason to stay has a case. In a throwaway home folder.
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; H="$(cd "$H" && pwd -P)"; REAL_HOME="$HOME"
export HOME="$H" PATH="$H/bin:$PATH" NEXUS_NIGHT=off NEXUS_LOAD_FOR_TEST=5 NEXUS_BUSY_LIMIT=1000; unset NEXUS_TIDY_S NEXUS_TIDY_EVERY_S NEXUS_QUEUE_JOB
Q="$H/mira-queue"; O="$H/mira-out"; R="$Q/results"; mkdir -p "$H/bin" "$H/mira-runner" "$Q/waiting" "$Q/running" "$R" "$O" "$H/elsewhere"
tidy() { python3 -I "$HERE/nexus-tidy.py" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
F=0; T=0; ok() { T=$((T + 1)); if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; }
# made <name>: a capture's folder with its archive, as the queue makes it, seven hours old.
old() { find "$O/$1" -exec touch -h -t "$(date -v-7H +%Y%m%d%H%M)" {} +; }
pack() { echo log > "$H/log.txt"; tar -C "$O" -czf "$R/$1.tgz" -s "#^$1#out#" "$1"; echo "NEXUS CAPTURE DONE abc rc=0 wall=1s checkout=fresh out=$O/$1" > "$R/$1.txt"; }
made() { mkdir -p "$O/$1/shots"; head -c 70000 /dev/urandom > "$O/$1/shots/a.png"; echo "$1" > "$O/$1/capture.log"; pack "$1"; old "$1"; }
for n in whole young added changed shrunk none waits runs shots-before listed in-json by-var by-trim by-path by-pick by-star quoted beside cut broken inside open link-in; do made "$n"; done
touch "$O/young/shots/a.png"                                                                # somebody works on it
echo mine > "$O/added/judged.md"; old added                                                 # a file of a builder's own
printf x | dd of="$O/changed/shots/a.png" bs=1 seek=65000 conv=notrunc 2>/dev/null; old changed  # the same size, one other byte
: > "$O/shrunk/capture.log"; old shrunk
rm "$R/none.tgz"
echo '{"id": "1", "args": ["abc", "later", "--", "compare ~/mira-out/waits/shots"]}' > "$Q/waiting/1.json"
echo '{"id": "2", "args": ["abc", "runs"]}' > "$Q/running/2.json"
echo '{"id": "3", "args": ["abc", "pair", "--", "ls ~/mira-out/shots-*"]}' > "$Q/waiting/3.json"
echo 'cp $HOME/mira-out/listed/shots/a.png .' > "$H/pair.sh"; echo '{"id": "4", "args": ["abc", "p", "--", "bash ~/pair.sh"]}' > "$Q/waiting/4.json"
mkdir "$H/lists"; echo '{"before": "in-json"}' > "$H/lists/pairs.json"; echo '{"id": "5", "args": ["abc", "p5", "--", "cd ~/lists && node $T/pair.mjs pairs.json"]}' > "$Q/waiting/5.json"
echo '["by-var"]' > "$H/lists/var-1.json"; echo '["by-trim"]' > "$H/lists/trim-1.json"; echo by-star > "$H/lists/star-1.txt"; echo '["by-path"]' > "$H/lists/path.json"; echo by-pick > "$H/lists/pick-b.txt"; mkdir "$H/heap"; for n in $(seq 201); do echo "$n" > "$H/heap/$n.txt"; done
echo '{"id": "7", "args": ["abc", "p7", "--", "for n in 1 2; do node pair.mjs ~/lists/var-$n.json ~/lists/trim-$(basename $(dirname $n)).json; done; cat ~/lists/st*.txt ~/lists/$n.csv; C=~/heap; C=~/lists; D=~/lists; D=~/heap; E=$D/; cat ${E}path.json $C/pick-{a,b}.txt"]}' > "$Q/waiting/7.json"
printf '%s' '{"id": "6", "args": ["abc", "p6", "--", "ls ~/mira-out/\"quot\"*/a.png; ls \"$NEXUS_OUT\"/../'"'bes'"'*"]}' > "$Q/waiting/6.json"
head -c 40000 "$R/cut.tgz" > "$H/half"; mv "$H/half" "$R/cut.tgz"                            # an archive that is half written
printf '\0\0\0\0' | dd of="$R/broken.tgz" bs=1 seek=$(($(stat -f %z "$R/broken.tgz") - 8)) conv=notrunc 2>/dev/null  # whole, but its checksum is wrong
echo keep > "$H/elsewhere/file"; ln -s "$H/elsewhere" "$O/inside/there"; pack inside; old inside  # a link in it, also in the archive
made target; ln -s "$O/target" "$O/a-link"; touch "$O/target/capture.log"
ln -s "$H/elsewhere/file" "$O/link-in/new"; old link-in                                     # a link that the archive does not have
(cd "$O/open" && exec sleep 60) & OPEN=$!
A="$(ls "$R" | cksum)"
tidy --look > "$H/look.txt"; ok '--look names what would go and removes nothing' 'grep -q "^would remove 2 folders" "$H/look.txt" && [ -d "$O/whole" ] && [ ! -e "$Q/tidied.tsv" ]'
printf '#!/bin/bash\nexit 1\n' > "$H/bin/lsof"; chmod +x "$H/bin/lsof"; tidy > "$H/deaf.txt"; rm "$H/bin/lsof"
ok 'nothing goes when lsof does not answer' 'grep -q "^removed 0 folders" "$H/deaf.txt" && grep -q "lsof did not answer.: 3" "$H/deaf.txt" && [ -d "$O/whole" ]'
tidy > "$H/said.txt"
ok 'one whose archive holds all of it goes' '[ ! -e "$O/whole" ]'
ok 'and it can be had back as it was' 'mkdir "$O/whole" && tar -xzf "$R/$(awk -F"\t" "\$2 == \"whole\" { print \$5 }" "$Q/tidied.tsv")" -C "$O/whole" --strip-components 1 out && [ "$(cat "$O/whole/capture.log")" = whole ] && [ "$(stat -f %z "$O/whole/shots/a.png")" = 70000 ]'
ok 'a link inside goes, and not what it points to' '[ ! -e "$O/inside" ] && [ "$(cat "$H/elsewhere/file")" = keep ]'
for c in "young: a file in it is new" "added: a file is not in the archive" "changed: one byte is another" "shrunk: a file has another size" "link-in: a link is not in the archive" "none: it has no archive" \
  "waits: a waiting job names it" "runs: a running job writes it" "shots-before: a waiting job names it by a pattern" "listed: a script names it that a waiting job runs" "in-json: a .json list names it" "by-var: a list names it that is named with a variable" "by-trim: or with a command" "by-path: or by way of a variable for its folder" "by-pick: or with a choice" "by-star: or with a star" "quoted: with quotes in the middle" "beside: by way of the job's own folder" "cut: its archive is half written" \
  "broken: its archive fails its checksum" "open: a program has it open" "a-link: it is a link" "target: a link points to it and it is new"; do ok "stays, $c" '[ -e "$O/${c%%:*}/capture.log" ]'; done
ok 'and for these very reasons' 'grep -q "^cut stays: its archive cannot be read" "$H/deaf.txt" && grep -q "^broken stays: its archive cannot be read" "$H/deaf.txt" && grep -q "^changed stays: 1 of 2 not in its archive" "$H/deaf.txt" && grep -q "^shrunk stays: 1 of 2" "$H/deaf.txt" && grep -q "^link-in stays: 1 of 3" "$H/deaf.txt" && grep -q "no archive.: 1[,}]" "$H/said.txt" && grep -q "in use.: 1[,}]" "$H/said.txt"'
ok 'no archive was removed' '[ "$(ls "$R" | cksum)" = "$A" ]'
tidy > "$H/again.txt"; ok 'one that is not all in its archive is not read again while nothing is new' 'grep -q "^added stays" "$H/deaf.txt" && ! grep -q "stays: [0-9]" "$H/again.txt" && [ -e "$O/added/judged.md" ]'
rm "$O/added/judged.md"; old added; tidy > "$H/third.txt"; ok 'and is when something is' '[ ! -e "$O/added" ]'
# A job that may read any of them, however it says so, keeps them all, and the last line names it.
all() { made any; python3 -I -c 'import json, sys; print(json.dumps({"id": "9", "args": ["abc", "p9", "--", sys.argv[1]]}))' "$1" 2>/dev/null | grep '^{' > "$Q/waiting/9-any.json"; tidy > "$H/any.txt"
  ok "one job keeps all of them: $1" '[ -e "$O/any" ] && grep -q "^removed 0 folders" "$H/any.txt" && grep -q "^9-any may read any folder" "$H/any.txt"'; rm "$Q/waiting/9-any.json"; }
all 'for n in a b; do ls ~/mira-out/"$n"/a.png; done'; all 'cd ~/mira-out && cat an*/capture.log'; all 'D=$HOME/mira-out; cat $D/any/x'; all 'ls "$(dirname "$NEXUS_OUT")"'; all "node -e 'path.join(home, \"mira-out\", n)'"; all 'cat ~/heap/*.txt'; all 'cat "${NEXUS_OUT%/*}"/any/a.png'
# What only an archive has to fear keeps no folder: a file outside our home folder, the queue's own list of all jobs, a script that is not found.
AWAY="$(mktemp -d)"; echo x > "$AWAY/x.json"; for n in $(seq 3); do echo '"mira-out/any"'; done > "$Q/ended.jsonl"
for c in "node a.mjs $AWAY/x.json" "sh $AWAY/not-there" 'tail -1 ~/mira-queue/ended.jsonl' 'cd ~/lists && bash not-there'; do
  made any; python3 -I -c 'import json, sys; print(json.dumps({"id": "9", "args": ["abc", "p9", "--", sys.argv[1]]}))' "$c" 2>/dev/null | grep '^{' > "$Q/waiting/9-any.json"; tidy > "$H/any.txt"
  ok "one job does not keep them: ${c/$AWAY/elsewhere}" '[ ! -e "$O/any" ] && ! grep -q "may read any folder" "$H/any.txt"'; rm "$Q/waiting/9-any.json"
done; rm -r "$AWAY" "$Q/ended.jsonl"
# On 24 December 2026 the 201st build ended all cleaning: `~/mira-builds/$1/dist/build.json` could be any of them, and that was too many.
for n in $(seq 201); do mkdir -p "$H/mira-builds/b$n/dist"; echo {} > "$H/mira-builds/b$n/dist/build.json"; done; echo '["in-builds"]' > "$H/mira-builds/list-1.json"; made in-builds; echo '["by-way-up"]' > "$H/mira-builds/up.json"; made by-way-up
made any; echo '{"id": "9", "args": ["abc", "p9", "--", "[ -f ~/mira-builds/$1/dist/build.json ] && node a.mjs ~/mira-builds/list-$1.json ~/mira-builds/$1/../up.json; cd ~/mira-builds && cat $1/dist/build.json"]}' > "$Q/waiting/9-any.json"; tidy > "$H/builds.txt"
ok 'a job that picks a build by a variable keeps no folder, however many builds there are' '[ ! -e "$O/any" ] && ! grep -q "may read any folder" "$H/builds.txt"'
ok 'and a list beside the builds is still read, also by way of a build' '[ -e "$O/in-builds" ] && [ -e "$O/by-way-up" ]'; rm "$Q/waiting/9-any.json"; rm -r "$H/mira-builds"
echo '{"id": "9"' > "$Q/waiting/9-half.json"; made any; tidy > "$H/any.txt"; ok 'and one whose record cannot be read' '[ -e "$O/any" ] && grep -q "^9-half may read any" "$H/any.txt"'; rm "$Q/waiting/9-half.json"
for c in '"[" + ",".join(str(n * 7919 % 100003) for n in range(700000)) + "]"' '"a7" * 2000000' '"~/shots/a7.png," * 270000'; do
  python3 -I -c "print('one line:' + $c)" 2>/dev/null | grep '^one line' > "$H/lists/long.txt"
  made any; echo '{"id": "9", "args": ["abc", "p9", "--", "node a.mjs ~/lists/long.txt"]}' > "$Q/waiting/9-any.json"; AT=$(date +%s); tidy > "$H/slow.txt"
  ok "one line of $(($(stat -f %z "$H/lists/long.txt") / 1000000)) MB does not hold it up" '[ $(($(date +%s) - AT)) -lt 20 ] && [ "$(stat -f %z "$H/lists/long.txt")" -gt 3900000 ] && [ ! -e "$O/any" ]'; rm "$Q/waiting/9-any.json"
done; made any
# A folder that gives an error ends itself and not the run. The first is met before `any`, and so is the second.
made a-shut; chmod 000 "$O/a-shut/shots"; made a-stuck; chmod 500 "$O/a-stuck/shots"; old a-stuck; tidy > "$H/errors.txt"; chmod 700 "$O/a-shut/shots" "$O"/.tidied/a-stuck.*/shots
ok 'a folder that cannot be listed stays, and is no reason to stop' '[ -e "$O/a-shut/shots/a.png" ] && grep -q "^a-shut: .*Permission denied" "$H/errors.txt" && [ ! -e "$O/any" ]'
ok 'nor is one that cannot be deleted, and it goes the next time' 'grep -q "^a-stuck: " "$H/errors.txt" && tidy > /dev/null && [ -z "$(ls "$O/.tidied")" ]'
# Builds: made again from their commit, so an old one goes. One of a release stays, and one that a job names or something uses.
rm "$Q"/waiting/*.json "$Q"/running/*.json; M="$H/mira"; B="$H/mira-builds"; mkdir "$B"; export NEXUS_TIDY_REST_S=0 NEXUS_TIDY_OWN_S=1 GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
git init -q "$M"; commit() { git -C "$M" commit -q --allow-empty -m "$1" && git -C "$M" rev-parse HEAD; }
built() { D="$B/${1:0:9}"; mkdir -p "$D/dist" "$D/node_modules"; echo "$1" > "$D/dist/build.json"; touch -t "$(date -v-"${2:-13}"H +%Y%m%d%H%M)" "$D/dist/build.json" "$D"; }
IN_LEDGER=$(commit ledger); git -C "$M" checkout -q -b release/beta-1; mkdir "$M/release-notes"; { echo "1 $IN_LEDGER"; for n in $(seq 30); do echo "$n" | shasum | cut -c1-40; done; } > "$M/release-notes/betas.tsv"
echo > "$M/release-notes/history.tsv"; git -C "$M" add -A; ON_BRANCH=$(commit released); LATER=$(commit record); git -C "$M" checkout -q -b work
PLAIN=$(commit plain); YOUNG=$(commit young); WHOLE=$(commit whole); SHORT=$(commit short); OPENED=$(commit opened); LINKED=$(commit linked); TRIED=$(commit tried); SHUT=$(commit shut)
LOOSE=$(git -C "$M" commit-tree -m loose "HEAD^{tree}"); for c in "$IN_LEDGER" "$ON_BRANCH" "$PLAIN" "$WHOLE" "$SHORT" "$OPENED" "$LINKED" "$LOOSE" "$TRIED" 0123456789abcdef; do built "$c"; done
mkdir -p "$B/${SHUT:0:9}/src/shut"; built "$SHUT"; chmod 000 "$B/${SHUT:0:9}/src/shut"; built "$YOUNG" 11
echo mine > "$H/try.ts"; touch -t 202601010000 "$H/try.ts"; sleep 2; mkdir -p "$B/${TRIED:0:9}/src/deep"; cp -p "$H/try.ts" "$B/${TRIED:0:9}/src/deep/"; touch -t "$(date -v-13H +%Y%m%d%H%M)" "$B/${TRIED:0:9}/src/deep" "$B/${TRIED:0:9}/src" "$B/${TRIED:0:9}"; echo packed > "$B/pixel-${PLAIN:0:9}-dist.tgz"; touch -t 202612010000 "$B"/*.tgz
echo "{\"id\": \"1\", \"args\": [\"$WHOLE\", \"x\", \"--\", \"node a.mjs ${SHORT:0:7}\"]}" > "$Q/waiting/1.json"; ln -s "$B/${LINKED:0:9}/node_modules" "$H/elsewhere/borrowed"
(cd "$B/${OPENED:0:9}/dist" && exec sleep 60) & USER_PID=$!
there() { [ -e "$B/${1:0:9}/dist/build.json" ]; }
tidy --look > "$H/b-look.txt"; ok '--look names the build that would go' 'grep -q "^would remove 1 builds" "$H/b-look.txt" && there "$PLAIN"'
echo '{"id": "2", "args": ["abc", "y", "--", "ls ~/mira-builds | head -3"]}' > "$Q/waiting/2.json"; tidy > "$H/b-all.txt"; ok 'a job that looks at all of them keeps all of them' 'grep -q "^removed 0 builds" "$H/b-all.txt" && there "$PLAIN"'
echo '{"id": "2", "args": ["abc", "y", "--", "cat ~/heap/*.txt"]}' > "$Q/waiting/2.json"; tidy > "$H/b-all.txt"; ok 'and so does one that may say any name' 'grep -q "^removed 0 builds" "$H/b-all.txt" && there "$PLAIN"'; rm "$Q/waiting/2.json"
git -C "$M" branch -q -m release/beta-1 other; tidy > "$H/b-none.txt"; ok 'none goes while the released ones cannot be told' 'grep -q "cannot be told.: 11" "$H/b-none.txt" && there "$PLAIN"'; git -C "$M" branch -q -m other release/beta-1
git -C "$M" checkout -q release/beta-1; git -C "$M" rm -q release-notes/betas.tsv; for n in $(seq 30); do commit "$n"; done > /dev/null; git -C "$M" branch -q short; tidy > "$H/b-none.txt"
ok 'nor while the ledger cannot be read, however many commits a release branch has' 'grep -q "cannot be told.: 11" "$H/b-none.txt" && there "$PLAIN"'; git -C "$M" reset -q --hard "$LATER"; git -C "$M" checkout -q work
tidy > "$H/b.txt"; ok 'an old build goes, and the log says how it is made again' '[ ! -e "$B/${PLAIN:0:9}" ] && grep -q "nexus-build.sh ${PLAIN:0:9}$" "$Q/tidied.tsv" && grep -q "^removed 1 builds" "$H/b.txt"'
ok 'released ones stay, from the ledger and from the branch' 'there "$IN_LEDGER" && there "$ON_BRANCH" && grep -q "released.: 2[,}]" "$H/b.txt"'
ok 'named ones stay, by the whole commit and by seven letters' 'there "$WHOLE" && there "$SHORT" && grep -q "named by a job.: 2[,}]" "$H/b.txt"'
ok 'one in use stays, and one that a link borrows from' 'there "$OPENED" && there "$LINKED" && grep -q "in use.: 2[,}]" "$H/b.txt"'
ok 'one that somebody copied an older file into stays, and the line names the file' 'there "$TRIED" && grep -q "^${TRIED:0:9} stays: src/deep/try.ts came after" "$H/b.txt"'
ok 'and one with a folder that cannot be listed' 'there "$SHUT" && grep -q "^${SHUT:0:9}: .*Permission denied" "$H/b.txt"'; chmod 700 "$B/${SHUT:0:9}/src/shut"
ok 'and a young one, two that no branch holds, and what was packed by hand' 'there "$YOUNG" && there 0123456789abcdef && there "$LOOSE" && grep -q "on no branch here.: 2[,}]" "$H/b.txt" && [ -e "$B/pixel-${PLAIN:0:9}-dist.tgz" ]'
kill "$OPEN" "$USER_PID"; wait "$OPEN" "$USER_PID" 2>/dev/null; made late
# The worker does it by itself.
rm -f "$Q"/waiting/*.json "$Q"/running/*.json; cp "$HERE"/*.py "$H/mira-runner/"; printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
( for _ in $(seq 60); do [ -e "$O/late" ] || break; sleep 0.5; done; python3 -I "$H/mira-runner/nexus-queue.py" drain ) > /dev/null 2>&1 &
python3 -I "$H/mira-runner/nexus-queue.py" work --hours 0.02 --memory 40 > "$H/work.log" 2>&1; wait
ok 'the worker starts it' '[ ! -e "$O/late" ] && [ ! -e "$O/open" ] && grep -q "^removed" "$H/work.log"'
export HOME="$REAL_HOME"
if [ "$F" = 0 ]; then rm -rf "$H"; echo "TIDY TEST PASS $T/$T"; else echo "scratch $H"; echo "TIDY TEST FAIL $((T - F))/$T"; exit 1; fi

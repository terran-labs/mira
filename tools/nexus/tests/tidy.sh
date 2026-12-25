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
for n in whole young added changed shrunk none waits runs shots-before listed in-json by-var by-cut by-star quoted beside cut broken inside open link-in; do made "$n"; done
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
echo '["by-var"]' > "$H/lists/var-1.json"; echo '["by-cut"]' > "$H/lists/cut-1.json"; echo by-star > "$H/lists/star-1.txt"; mkdir "$H/many"; for n in $(seq 201); do echo "$n" > "$H/many/$n.txt"; done
echo '{"id": "7", "args": ["abc", "p7", "--", "for n in 1 2; do node pair.mjs ~/lists/var-$n.json ~/lists/cut-${n%.old}.json; done; cat ~/lists/st*.txt ~/lists/$none.csv"]}' > "$Q/waiting/7.json"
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
  "waits: a waiting job names it" "runs: a running job writes it" "shots-before: a waiting job names it by a pattern" "listed: a script names it that a waiting job runs" "in-json: a .json list names it" "by-var: a list names it that is named with a variable" "by-cut: or with a variable that is cut" "by-star: or with a star" "quoted: with quotes in the middle" "beside: by way of the job's own folder" "cut: its archive is half written" \
  "broken: its archive fails its checksum" "open: a program has it open" "a-link: it is a link" "target: a link points to it and it is new"; do ok "stays, $c" '[ -e "$O/${c%%:*}/capture.log" ]'; done
ok 'no archive was removed' '[ "$(ls "$R" | cksum)" = "$A" ]'
tidy > "$H/again.txt"; ok 'one that is not all in its archive is not read again while nothing is new' 'grep -q "^added stays" "$H/deaf.txt" && ! grep -q "stays: [0-9]" "$H/again.txt" && [ -e "$O/added/judged.md" ]'
rm "$O/added/judged.md"; old added; tidy > "$H/third.txt"; ok 'and is when something is' '[ ! -e "$O/added" ]'
# A job that may read any of them, however it says so, keeps them all, and the last line names it.
all() { made any; python3 -I -c 'import json, sys; print(json.dumps({"id": "9", "args": ["abc", "p9", "--", sys.argv[1]]}))' "$1" 2>/dev/null | grep '^{' > "$Q/waiting/9-any.json"; tidy > "$H/any.txt"
  ok "one job keeps all of them: $1" '[ -e "$O/any" ] && grep -q "^removed 0 folders" "$H/any.txt" && grep -q "^9-any may read any folder" "$H/any.txt"'; rm "$Q/waiting/9-any.json"; }
all 'for n in a b; do ls ~/mira-out/"$n"/a.png; done'; all 'cd ~/mira-out && cat an*/capture.log'; all 'D=$HOME/mira-out; cat $D/any/x'; all 'ls "$(dirname "$NEXUS_OUT")"'; all "node -e 'path.join(home, \"mira-out\", n)'"; all 'cat ~/many/*.txt'; all 'cat "${NEXUS_OUT%/*}"/any/a.png'
echo '{"id": "9"' > "$Q/waiting/9-half.json"; tidy > "$H/any.txt"; ok 'and one whose record cannot be read' '[ -e "$O/any" ] && grep -q "^9-half may read any" "$H/any.txt"'; rm "$Q/waiting/9-half.json"
# A folder that gives an error ends itself and not the run. The first is met before `any`, and so is the second.
made a-shut; chmod 000 "$O/a-shut/shots"; made a-stuck; chmod 500 "$O/a-stuck/shots"; old a-stuck; tidy > "$H/errors.txt"; chmod 700 "$O/a-shut/shots" "$O"/.tidied/a-stuck.*/shots
ok 'a folder that cannot be listed stays, and is no reason to stop' '[ -e "$O/a-shut/shots/a.png" ] && grep -q "^a-shut: .*Permission denied" "$H/errors.txt" && [ ! -e "$O/any" ]'
ok 'nor is one that cannot be deleted, and it goes the next time' 'grep -q "^a-stuck: " "$H/errors.txt" && tidy > /dev/null && [ -z "$(ls "$O/.tidied")" ]'
kill "$OPEN"; wait "$OPEN" 2>/dev/null; made late
# The worker does it by itself.
rm "$Q"/waiting/*.json "$Q"/running/*.json; cp "$HERE"/*.py "$H/mira-runner/"; printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
( for _ in $(seq 60); do [ -e "$O/late" ] || break; sleep 0.5; done; python3 -I "$H/mira-runner/nexus-queue.py" drain ) > /dev/null 2>&1 &
python3 -I "$H/mira-runner/nexus-queue.py" work --hours 0.02 --memory 40 > "$H/work.log" 2>&1; wait
ok 'the worker starts it' '[ ! -e "$O/late" ] && [ ! -e "$O/open" ] && grep -q "^removed" "$H/work.log"'
export HOME="$REAL_HOME"
if [ "$F" = 0 ]; then rm -rf "$H"; echo "TIDY TEST PASS $T/$T"; else echo "scratch $H"; echo "TIDY TEST FAIL $((T - F))/$T"; exit 1; fi

#!/bin/bash
# place.sh <nexus-queue.py>: a job added with --replaces withdraws a waiting one of its own thread, issue and kind and takes
# over the time that one has waited since it was itself added, and no more, so a tip pushed again and again does not live at
# the front. And a Mac on the list `closed` gets no job. In a throwaway home folder; nothing is started.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"; export HOME="$H" NEXUS_NIGHT=off; mkdir -p "$H/mira-queue/waiting"
git init -q "$H/mira"; C=$(git -C "$H/mira" -c user.name=t -c user.email=t@t commit -q --allow-empty -m a; git -C "$H/mira" rev-parse HEAD)
W="$H/mira-queue/waiting"; D="$H/mira-queue/done"
A() { python3 -I "$NEW" add "$@" 2> "$H/said.txt" | tail -1; }                   # prints the id
back() { python3 -I -c 'import json, sys; p, m = sys.argv[1:]; j = json.load(open(p)); t = 60 * int(m); j["added"] -= t; j.update({"own": j["own"] - t} if "own" in j else {}); json.dump(j, open(p, "w"))' "$W/$1.json" "$2"; }
age() { python3 -I -c 'import json, sys, time; j = json.load(open(sys.argv[1])); print(round((time.time() - j["added"]) / 60), j.get("next", False))' "$W/$1.json"; }
one=$(A --by t1 capture "$C" 900-look-a -- 'node a'); back "$one" 50; python3 -I "$NEW" next --by t1 "$one" word > /dev/null 2>&1
two=$(A --by t1 --replaces "$one" capture "$C" 900-look-b -- 'node b'); cp "$H/said.txt" "$H/two.txt"; age "$two" > "$H/two.age"; back "$two" 20
three=$(A --by t1 --replaces "$two" capture "$C" 900-look-c -- 'node c'); age "$three" > "$H/three.age"
ls "$W" > "$H/waits.txt"
# Refused, and nothing has changed: another thread, another issue, another kind, a job that is gone, an odd id.
for try in "t2 $three capture 900-look-d" "t1 $three capture 901-look-d" "t1 $three run 900-look-d" "t1 $one capture 900-look-d" "t1 ../x capture 900-look-d"; do
  set -- $try; python3 -I "$NEW" add --by "$1" --replaces "$2" "$3" "$C" "$4" -- 'node d' > "$H/no.txt" 2>&1; echo "$? $(grep -c 'nothing was\|not the id' "$H/no.txt")"; done > "$H/refused.txt"
python3 -I "$NEW" add --replaces "$three" capture "$C" 900-look-d -- 'node d' > /dev/null 2>&1; echo "$?" >> "$H/refused.txt"
ls "$W" > "$H/still.txt"
# Again under the same name on the same branch: the same rule, and the mark is lost there too.
git -C "$H/mira" update-ref refs/remotes/origin/feat/903 "$C"
same=$(A --by t1 capture "$C" 903-same -- 'node 1'); back "$same" 40; python3 -I "$NEW" next --by t1 "$same" word > /dev/null 2>&1
again=$(A --by t1 capture "$C" 903-same -- 'node 2'); cp "$H/said.txt" "$H/again.txt"; age "$again" > "$H/again.age"; back "$again" 10
last=$(A --by t1 capture "$C" 903-same -- 'node 3'); age "$last" > "$H/last.age"; python3 -I "$NEW" drop "$last" > /dev/null 2>&1
git -C "$H/mira" update-ref -d refs/remotes/origin/feat/903
# With the issue's eight places full, a ninth is refused and one that replaces is not.
for i in 1 2 3 4 5 6 7; do A --by t1 capture "$C" "900-more$i" -- "node $i" > /dev/null; done
A --by t1 capture "$C" 900-ninth -- 'node 9' > "$H/ninth.txt"; A --by t1 --replaces "$three" capture "$C" 900-instead -- 'node 10' > "$H/instead.txt"
# A job that the full line refuses withdraws nothing: the older one of its name, which was let in before, still waits.
git -C "$H/mira" update-ref refs/remotes/origin/feat/900 "$C"
python3 -I -c 'import json, sys; from pathlib import Path; w = Path(sys.argv[1]); j = json.load(open(next(w.glob("*.json")))); [(w / f"x{i}.json").write_text(json.dumps({**j, "id": f"x{i}", "name": f"900-x{i}", "branch": "feat/900"})) for i in range(4)]' "$W"
A --by t1 capture "$C" 900-x1 -- 'node newer' > "$H/tenth.txt"; [ -e "$W/x1.json" ] && echo "$(grep -c 'nothing was added' "$H/said.txt")" > "$H/kept.txt"; rm "$W"/x[0-3].json
git -C "$H/mira" update-ref -d refs/remotes/origin/feat/900
# A commit in a job's name is not its issue.
issues() { python3 -I -c 'import json, sys; print(*json.load(open(sys.argv[1]))["issues"])' "$W/$1.json"; }
{ issues "$(A --by t3 run "$C" bf1099-8392bd6ee-reach -- 'node 1')"; issues "$(A --by t3 run "$C" pixel-eb719bc17 -- 'node 2')"; issues "$(A --by t3 run "$C" 904-look-1012 -- 'node 3')"; } > "$H/issues.txt"
# Lending.
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
Q closed add m5 > "$H/unknown.txt"; Q beat m5 ready; Q closed add M5 > "$H/closed.txt"; Q lend m5 capture > "$H/lent.txt"; Q list | grep '^M5' > "$H/list.txt"; Q closed remove m5 > /dev/null; Q lend m5 capture > "$H/open.txt"
N=0; F=0; ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; N=$((N + 1)); }
ok 'the new job counts as waiting since the old one came, and says so' '[ "$(cat "$H/two.age")" = "50 False" ] && grep -q "replaces $one and counts as waiting since" "$H/two.txt"'
ok 'a mark does not go along' 'grep -q False "$H/two.age"'
ok 'what a job took over it does not pass on, only its own time' '[ "$(cat "$H/three.age")" = "20 False" ]'
ok 'the old ones are withdrawn, and their results name the new one' '[ "$(cat "$H/waits.txt")" = "$three.json" ] && grep -q "NEXUS REPLACED $one by $two" "$H/mira-queue/results/$one.txt" && grep -q "\"rc\": \"replaced\"" "$D/$two.json"'
ok 'another thread, issue or kind, a job that is gone, an odd id and no --by are refused' '[ "$(tr "\n" " " < "$H/refused.txt")" = "1 1 1 1 1 1 1 1 1 1 1 " ]'
ok 'and then nothing has changed' 'cmp -s "$H/waits.txt" "$H/still.txt"'
ok 'the same name on the same branch: the place goes on once, and the mark is lost and said to be' '[ "$(cat "$H/again.age" "$H/last.age" | tr "\n" " ")" = "40 False 10 False " ] && grep -q "Its mark .next. does not go along" "$H/again.txt"'
ok 'the record of ends names both, for every kind of replacement' '[ "$(grep -c "NEXUS REPLACED $one by $two\|NEXUS REPLACED $same by the newer $again" "$H/mira-queue/ended.jsonl")" = 2 ]'
ok 'a full issue takes a job that replaces one of its own, and no other' '[ ! -s "$H/ninth.txt" ] && [ -s "$H/instead.txt" ] && [ "$(ls "$W" "$H/mira-queue/running" | grep -c capture)" = 8 ]'
ok 'a refused job withdraws nothing, not even an older one of its own name' '[ ! -s "$H/tenth.txt" ] && [ "$(cat "$H/kept.txt")" = 1 ]'
ok 'a commit in a name is not read as an issue' '[ "$(tr "\n" "," < "$H/issues.txt")" = "1099,,904 1012," ]'
ok 'the list takes no machine that nobody knows, and the letters may be large' 'grep -q "no machine here is called m5, so nothing was changed" "$H/unknown.txt"'
ok 'a machine on the list `closed` gets nothing, and `list` says so' '! grep -q "{" "$H/lent.txt" && grep -q "M5: CLOSED, it gets no new job" "$H/list.txt" && [ "$(cat "$H/closed.txt")" = "closed: m5" ]'
ok 'once it is off the list it gets jobs again' 'grep -q "\"host\": \"m5\"" "$H/open.txt"'
[ "$F" -eq 0 ] && echo "PLACE TEST PASS $N/$N" || echo "PLACE TEST FAIL $((N - F))/$N"
export HOME="$REAL_HOME"; [ "$F" -eq 0 ] && rm -rf "$H"
exit "$F"

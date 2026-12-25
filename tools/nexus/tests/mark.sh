#!/bin/bash
# mark.sh <nexus-queue.py>: a mark goes ahead of age, and its record says who set it, when and on whose word. And a newer
# suite withdraws the older one of its branch also when that branch came only in a bundle, but then only its own thread's.
# In a throwaway home folder; nothing is started.
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"; export HOME="$H" NEXUS_NIGHT=off; W="$H/mira-queue/waiting"; mkdir -p "$W"
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
N=$(date +%s)
# J <id> <branch> <minutes ago>
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"suite\",\"branch\":\"$2\",\"issues\":[],\"name\":\"\",\"args\":[\"$1\"],\"added\":$((N - $3 * 60))}" > "$W/$1.json"; }
J four-hours b1 240; J asked-late b2 5; J asked-early b3 60; J release-now release/beta-1 1; J two-hours b4 120; J asked-last b5 90
Q next asked-late > "$H/nobody.txt"; Q next --by thread-late asked-late >> "$H/nobody.txt"; cp "$W/asked-late.json" "$H/untouched.json"
Q next --by thread-early asked-early the coordinator, 6:19 PM > "$H/early.txt"; Q next --by thread-late asked-late the coordinator > /dev/null; Q next --by thread-last asked-last the coordinator > /dev/null
Q list > "$H/list.txt"; sed -n 's/^waiting  \([^ ]*\)  .*/\1/p' "$H/list.txt" | tr '\n' ' ' > "$H/order.txt"; cp "$W/asked-early.json" "$H/early.json"; rm "$W"/*.json
# The repository as Nexus has it: `work` came in a bundle, `feat/7` is a copy of GitHub's, `release/beta-9` came in a bundle.
G() { git -C "$H/mira" -c user.name=t -c user.email=t@t "$@"; }
C() { G commit -q --allow-empty -m "$1"; G rev-parse HEAD; }
git init -q "$H/mira"; A() { python3 -I "$NEW" add "$@" 2> "$H/said.txt" | tail -1; }; branch() { python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("branch"))' "$W/$1.json"; }
c1=$(C 1); G update-ref refs/heads/fix/12-work "$c1"; old=$(A --by t1 suite "$c1"); was=$(branch "$old")
c2=$(C 2); G update-ref refs/heads/fix/12-work "$c2"; other=$(A --by t2 suite "$c2"); two=$(ls "$W" | grep -c .)
Q drop "$other" > /dev/null; new=$(A --by t1 suite "$c2"); left=$(ls "$W"); Q drop "$new" > /dev/null
c3=$(C 3); G update-ref refs/heads/fix/12-work "$c3"; G update-ref refs/remotes/origin/feat/7 "$c3"; copy=$(A --by t1 suite "$c3"); copied=$(branch "$copy")
c4=$(C 4); G update-ref refs/heads/release/beta-9 "$c4"; none=$(A --by t1 suite "$c4"); fake=$(branch "$none"); Q urgent add fix/13-work > /dev/null
c5=$(C 5); G update-ref refs/heads/fix/13-work "$c5"; loud=$(A --by t1 suite "$c5"); Q list > "$H/fake.txt"; Q urgent remove fix/13-work > /dev/null
# The "before" of a comparison on a branch whose copy from GitHub is newer: it is not skipped for that.
c6=$(C 6); G update-ref refs/heads/feat/8 "$c6"; c7=$(C 7); G update-ref refs/remotes/origin/feat/8 "$c7"; before=$(A --by t1 suite "$c6"); Q stale | grep "$before" > "$H/stale.txt"
K=0; F=0; ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; K=$((K + 1)); }
ok 'behind the release the marked ones, in the order they were marked, then what waited three hours, then the rest' '[ "$(cat "$H/order.txt")" = "release-now asked-early asked-late asked-last four-hours two-hours " ]'
ok 'a mark without a name or without a word is refused, says how, and changes nothing' '[ "$(grep -c "nothing was changed: .* next --by <your thread id> asked-late" "$H/nobody.txt")" = 2 ] && ! grep -q next "$H/untouched.json"'
ok 'its record says who, when and on whose word' 'grep -q "\"by\": \"thread-early\"" "$H/early.json" && grep -q "\"word\": \"the coordinator, 6:19 PM\"" "$H/early.json" && grep -q "\"at\": [0-9]" "$H/early.json"'
ok 'and the list says who and when' 'grep -q "asked-early  2. next, marked [0-9][0-9]:[0-9][0-9] by thread-e  b3" "$H/list.txt"'
ok 'a job on a branch that came in a bundle knows its branch' '[ "$was" = fix/12-work ]'
ok 'a newer suite of another thread on a branch of that name withdraws nothing' '[ "$two" = 2 ]'
ok 'one of its own thread does' '[ "$left" = "$new.json" ] && grep -q "NEXUS REPLACED $old by the newer $new" "$H/mira-queue/ended.jsonl"'
ok "GitHub's name goes before the bundle's" '[ "$copied" = feat/7 ]'
ok 'a release branch in a bundle makes no release' '[ "$fake" = None ] && grep -q "$none  [0-9]*. in turn" "$H/fake.txt"'
ok 'nor does its name on the list `urgent`' '[ "$(branch "$loud")" = fix/13-work ] && grep -q "$loud  [0-9]*. in turn" "$H/fake.txt"'
ok 'an older commit is not called stale by the name of a branch in a bundle' '[ "$(branch "$before")" = feat/8 ] && grep -q "^base? *$before" "$H/stale.txt"'
[ "$F" -eq 0 ] && echo "MARK TEST PASS $K/$K" || echo "MARK TEST FAIL $((K - F))/$K"
export HOME="$REAL_HOME"; [ "$F" -eq 0 ] && rm -rf "$H" || echo "kept: $H"
exit "$F"

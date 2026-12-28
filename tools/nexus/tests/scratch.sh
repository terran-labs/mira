#!/bin/bash
# scratch.sh <nexus-queue.py>: what lies in our folders for things of jobs goes two days after its last use, and stays in every other case (nexus-tidy.py,
# #1066). On 27 December 2026 30 GiB of it lay on Nexus that nothing would ever have removed. It deletes what builders put there, so each reason to stay
# has a case. In a throwaway home folder whose folders lie on another disk behind links, as they do on Nexus. Two days are ten seconds here.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" && D="$(mktemp -d)" || exit 1; D="$(cd "$D" && pwd -P)/me"; mkdir "$D"
export HOME="$H" COPYFILE_DISABLE=1 NEXUS_NIGHT=off NEXUS_FREE_FOR_TEST="$H/free" NEXUS_TIDY_REST_S=0 NEXUS_TIDY_SCRATCH_S=10 NEXUS_TIDY_TEMP_S=10 NEXUS_TIDY_HEAVY=50000 GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t; unset NEXUS_TIDY_S NEXUS_QUEUE_JOB
echo '90 100' > "$H/free"
for f in mira-queue mira-out mira-builds bundles mira-in npc-out mira-tmp mira-logs mira-wt.noindex mira .tmp; do mkdir "$D/$f"; ln -s "$D/$f" "$H/$f"; done; mkdir "$H/mira-runner"
Q="$H/mira-queue"; B="$H/bundles"; M="$H/mira"; mkdir "$Q/waiting" "$Q/running" "$Q/done" "$Q/results"
quiet() { grep -v -i 'safe-chain\|npm install'; }
tidy() { python3 -I "$HERE/nexus-tidy.py" --all "$@" 2>&1 | quiet; }
queue() { python3 -I "$NEW" "$@" 2>&1 | quiet; }
F=0; T=0; ok() { T=$((T + 1)); if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; }
heavy() { mkdir -p "$(dirname "$1")"; head -c 90000 /dev/urandom > "$1"; }
git init -q "$M"; G() { git -C "$M" "$@"; }; G commit -q --allow-empty -m one; G branch work; C=$(G rev-parse HEAD)
job() { echo "{\"id\": \"$2\", \"added\": 1, \"needs\": [], \"args\": [\"$C\", \"x$2\", \"--\", \"$3\"]}" > "$Q/$1/$2.json"; }
for f in plain.tgz kept.tgz locked.tgz waits.tgz begins-1.tgz late.tgz linked.tgz open/a.tgz marked/a.tgz tree/a.tgz bare/a.tgz whole/deep/a.tgz inner/a.tgz; do heavy "$B/$f"; done
echo 'node x.mjs' > "$B/small.sh"; touch "$B/marked/.keep"; mkdir "$B/tree/.git" "$B/bare/objects"; touch "$B/bare/HEAD"; chflags uchg "$B/locked.tgz"; ln -s "$B/linked.tgz" "$H/borrowed"; ln -s "$B/plain.tgz" "$B/a-link"
queue keep --by thread-one bundles/kept.tgz -- 'for the phone' > "$H/keep.txt"; ok 'a file is kept by its old path in a folder that lies on the other disk' 'grep -q "^bundles/kept.tgz .* by thread-one" "$H/keep.txt"'
G bundle create -q "$B/known.bundle" work; cp "$B/known.bundle" "$B/kept.bundle"; cp "$B/known.bundle" "$B/half.bundle"; head -c 20 "$B/half.bundle" > "$H/half"; mv "$H/half" "$B/half.bundle"; echo x > "$M/a"; G add a; G commit -q -m 'held by no ref'; G bundle create -q "$B/loose.bundle" HEAD; G reset -q --hard work; heavy "$H/w/noise"; O="$(mktemp -d)"; git init -q "$O"; cp "$H/w/noise" "$O/"; git -C "$O" add -A; git -C "$O" commit -q -m 'nowhere else'; git -C "$O" branch other; git -C "$O" bundle create -q "$B/only.bundle" other; cp "$B/only.bundle" "$B/inner/"
for b in known kept half loose; do cat "$H/w/noise" >> "$B/$b.bundle"; done  # each is over the size, and git reads its heads all the same
queue keep --by thread-two bundles/kept.bundle -- 'another copy was removed on its word' > /dev/null
job waiting 1 'tar -xf ~/bundles/waits.tgz; for n in 1 2; do tar -xf ~/bundles/begins-$n.tgz; done'; echo 'tar -xf $HOME/bundles/late.tgz' > "$H/late.sh"; job done 0 'bash ~/late.sh'; touch -t 203001010000 "$Q/done/0.json"
heavy "$H/mira-in/data/a.bin"; heavy "$H/npc-out/sheet/a.png"; heavy "$H/mira-tmp/x.bin"; heavy "$H/mira-logs/long.log"; echo short > "$H/mira-logs/short.log"; heavy "$H/mira-builds/x-dist.tgz"; heavy "$H/.tmp/left/a"; echo little > "$H/.tmp/left-small"; heavy "$H/.tmp/tsx-501/a"; heavy "$H/mira-out/loose.png"
heavy "$H/mira-out/hand/a.png"; heavy "$H/mira-out/hand-kept/a.png"; touch "$H/mira-out/hand-kept/.keep"; find "$H/mira-out/hand" "$H/mira-out/hand-kept" -exec touch -t "$(date -v-1d +%Y%m%d%H%M)" {} +
# Checkouts: one that nothing came back to, one with a change, one that waits for its next job and one with a commit of its own.
W="$H/mira-wt.noindex"; mkdir "$W/kept"; echo node_modules > "$M/.git/info/exclude"; for n in left changed waits own; do G worktree add -q --detach "$W/$n" work; mkdir "$W/$n/node_modules"; done
echo mine > "$W/changed/a.txt"; echo "$W/waits" > "$W/kept/x.waits.ready"; git -C "$W/own" commit -q --allow-empty -m mine
USER_PID=""; trap '[ -z "$USER_PID" ] || kill $USER_PID 2>/dev/null; nexus_test_folder_goes' EXIT; (cd "$B/open" && exec sleep 7200) & USER_PID=$!
NEXUS_TIDY_SCRATCH_S=900 NEXUS_TIDY_TEMP_S=900 tidy > "$H/young.txt"; ok 'nothing that is young goes' '[ -e "$B/plain.tgz" ] && [ -e "$W/left" ] && grep -q "^bundles: removed 0, 0.00 GiB" "$H/young.txt"'
sleep 11; heavy "$B/young.tgz"
tidy --look > "$H/look.txt"; ok '--look removes nothing' '[ -e "$B/plain.tgz" ] && [ -e "$W/left" ] && [ -e "$H/mira-out/hand" ] && ! [ -e "$Q/tidied.tsv" ] && grep -q "^bundles: would remove 3, " "$H/look.txt"'
echo '{"id": "9"' > "$Q/waiting/9.json"; tidy > "$H/half.txt"; ok 'nor while the record of a waiting job cannot be read' '[ -e "$B/plain.tgz" ]'; rm "$Q/waiting/9.json"; NEXUS_TIDY_SCRATCH_FOR_S=0 tidy > "$H/short.txt"; ok 'nor when the time is up, and the rest waits for the next run' '[ -e "$B/plain.tgz" ] && grep -q "^bundles: removed 0, .*their turn comes with the next run" "$H/short.txt"'; heavy "$B/young.tgz"
mv "$Q/keep.jsonl" "$H/list"; tidy > "$H/nolist.txt"; ok 'nor while the list of what threads keep is gone' '[ -e "$B/plain.tgz" ] && grep -q "^nothing is removed" "$H/nolist.txt"'; mv "$H/list" "$Q/keep.jsonl"
tidy > "$H/said.txt"
ok 'a large file that nobody used goes, and a folder with everything in it' '[ ! -e "$B/plain.tgz" ] && [ ! -e "$B/whole" ]'
ok 'a bundle of commits goes when our clone has them on a branch, and the log has its sha256 and its commits' '[ ! -e "$B/known.bundle" ] && grep -q "	bundles/known.bundle	[0-9a-f]\{64\}	$C	refs/heads/work$" "$Q/bundles-removed.tsv" && [ "$(grep -c . "$Q/bundles-removed.tsv")" = 1 ]'
ok 'but not when a thread keeps it' '[ -e "$B/kept.bundle" ]'
ok 'nor when git cannot read it, or our clone has its commit under no ref' '[ -e "$B/half.bundle" ] && [ -e "$B/loose.bundle" ]'
ok 'and stays when they are nowhere else, also inside a folder, and the log names it' '[ -e "$B/only.bundle" ] && [ -e "$B/inner/only.bundle" ] && grep "^bundles: " "$H/said.txt" | grep -q "look at these:.* only.bundle 0 MB"'
for x in "young.tgz:it is young" "small.sh:it is small and not two weeks old" "kept.tgz:a thread keeps it" "locked.tgz:somebody locked it" "waits.tgz:a waiting job names it" "begins-1.tgz:a waiting job names it by a variable" \
  "late.tgz:a script of a job that ended just now names it" "linked.tgz:a link leads to it" "a-link:it is a link" "open/a.tgz:somebody works in it" "marked/a.tgz:it is marked with .keep" "tree/a.tgz:it is a checkout" "bare/a.tgz:it is a bare one"; do
  ok "stays, ${x#*:}" '[ -e "$B/${x%%:*}" ] || [ -L "$B/${x%%:*}" ]'; done
ok 'the other folders are cleaned the same way' '[ ! -e "$H/mira-in/data" ] && [ ! -e "$H/npc-out/sheet" ] && [ ! -e "$H/mira-tmp/x.bin" ] && [ ! -e "$H/mira-logs/long.log" ] && [ -e "$H/mira-logs/short.log" ] && [ ! -e "$H/mira-builds/x-dist.tgz" ] && [ ! -e "$H/mira-out/loose.png" ]'
ok 'what is left in the folder for temporary files goes, small or not, but not the caches, which have a rule of their own' '[ ! -e "$H/.tmp/left" ] && [ ! -e "$H/.tmp/left-small" ] && [ -e "$H/.tmp/tsx-501/a" ]'
ok 'a folder in mira-out that no archive holds goes too, unless it is marked' '[ ! -e "$H/mira-out/hand" ] && [ -e "$H/mira-out/hand-kept/a.png" ]'
ok 'a checkout that nothing came back to goes, and git knows it' '[ ! -e "$W/left" ] && ! G worktree list | grep -q "/left "'
ok 'one with a change, one with a commit of its own and one that waits for its next job stay' '[ -e "$W/changed/a.txt" ] && [ -e "$W/own/.git" ] && [ -e "$W/waits/.git" ]'
ok 'what went is written down, and nothing is left lying about' 'grep -q "	bundles/plain.tgz	1	90000	none: nobody used it" "$Q/tidied.tsv" && [ -z "$(ls -d "$B/.tidied" "$H/.tmp/.tidied" 2>/dev/null)" ]'
queue add --by thread-one run $C 9-look -- 'tar -xf ~/bundles/plain.tgz; ls ~/bundles/kept.tgz' > "$H/a.txt"; ok 'who adds a job that names what went is told so' 'grep -q "^~/bundles/plain.tgz is gone: nobody had used it" "$H/a.txt" && ! grep -q "kept.tgz is gone" "$H/a.txt"'; rm "$Q"/waiting/*run*.json
kill $USER_PID; wait $USER_PID 2>/dev/null; USER_PID=""; rm "$H/borrowed" "$Q/waiting/1.json"; queue keep --by thread-one --release bundles/kept.tgz -- done > /dev/null; chflags nouchg "$B/locked.tgz"; rm "$B/marked/.keep"; echo '{"upto": 9999999999, "used": {}}' > "$Q/scratch.json"; sleep 11
tidy > "$H/after.txt"; ok 'and each goes when its reason has gone' '[ -z "$(cd "$B" && ls -d kept.tgz locked.tgz waits.tgz begins-1.tgz late.tgz linked.tgz open marked 2>/dev/null)" ] && [ -e "$B/tree/a.tgz" ]'
NEXUS_TIDY_SMALL_S=1 tidy > "$H/small.txt"; ok 'small ones go after their longer time' '[ ! -e "$B/small.sh" ] && [ ! -e "$H/mira-logs/short.log" ]'
# The numbers of our home folder count what lies behind the links, once.
ok 'the measurement counts the folders on the other disk' 'python3 -I -c "import json, sys; k = json.load(open(sys.argv[1]))[\"kinds\"]; sys.exit(not (k[\"bundles\"] > 0.0001 and k[\"mira\"] > 0))" "$Q/space.json" 2>/dev/null'
# A result goes a week after its job ended, unless somebody keeps it or a waiting job needs it.
R="$Q/results"; for n in 1 2 3 4; do heavy "$R/1220-10000$n-capture-aaaaaaaa$n.tgz"; touch -t "$(date -v-8d +%Y%m%d%H%M)" "$R/1220-10000$n-capture-aaaaaaaa$n.tgz"; done; mv "$R/1220-100001-capture-aaaaaaaa1.tgz" "$R/1220-100001-capture-aaaaaaaa1.no-pictures.tar.gz"; echo last > "$R/1220-100001-capture-aaaaaaaa1.txt"; touch "$R/1220-100004-capture-aaaaaaaa4.tgz"
queue keep --by thread-one 1220-100002-capture-aaaaaaaa2 -- why > /dev/null; job waiting 3 'tar -xzf ~/mira-queue/results/1220-100003-capture-aaaaaaaa3.tgz'; tidy > "$H/week.txt"
ok 'a result goes a week after its job ended, and its last lines stay' '[ ! -e "$R/1220-100001-capture-aaaaaaaa1.no-pictures.tar.gz" ] && [ -e "$R/1220-100001-capture-aaaaaaaa1.txt" ] && grep -q "^removed 1 old results" "$H/week.txt"'
ok 'and stays when it is kept, needed or younger' '[ -e "$R/1220-100002-capture-aaaaaaaa2.tgz" ] && [ -e "$R/1220-100003-capture-aaaaaaaa3.tgz" ] && [ -e "$R/1220-100004-capture-aaaaaaaa4.tgz" ]'
[ "$F" = 0 ] && echo "SCRATCH TEST PASS $T/$T" || { echo "SCRATCH TEST FAIL $((T - F))/$T"; cat "$H/young.txt" "$H/look.txt" "$H/said.txt" "$H/after.txt" "$H/week.txt" | cut -c1-600; exit 1; }

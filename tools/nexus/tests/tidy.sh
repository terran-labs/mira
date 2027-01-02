#!/bin/bash
# tidy.sh <nexus-queue.py>: a capture's folder goes once it is old and its archive holds all of it, and stays in every other case
# (nexus-tidy.py, #1066). It deletes what builders look at, so each reason to stay has a case. In a throwaway home folder.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; REAL_HOME="$HOME"
export HOME="$H" PATH="$H/bin:$PATH" NEXUS_FREE_FOR_TEST="$H/free" NEXUS_NIGHT=off NEXUS_LOAD_FOR_TEST=5 NEXUS_BUSY_LIMIT=1000; unset NEXUS_TIDY_S NEXUS_TIDY_EVERY_S NEXUS_QUEUE_JOB
Q="$H/mira-queue"; O="$H/mira-out"; R="$Q/results"; mkdir -p "$H/bin" "$H/mira-runner" "$Q/waiting" "$Q/running" "$R" "$O" "$H/elsewhere"
tidy() { python3 -I "$HERE/nexus-tidy.py" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
F=0; T=0; ok() { T=$((T + 1)); if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; }
# made <name>: a capture's folder with its archive, as the queue makes it, seven hours old.
old() { find "$O/$1" $(ls "$R/$1.tgz" 2>/dev/null) -exec touch -h -t "$(date -v-7H +%Y%m%d%H%M)" {} +; }
pack() { echo log > "$H/log.txt"; tar -C "$O" -czf "$R/$1.tgz" -s "#^$1#out#" "$1"; echo "NEXUS CAPTURE DONE abc rc=0 wall=1s checkout=fresh out=$O/$1" > "$R/$1.txt"; }
made() { mkdir -p "$O/$1/shots"; head -c 70000 /dev/urandom > "$O/$1/shots/a.png"; echo "$1" > "$O/$1/capture.log"; pack "$1"; old "$1"; }
for n in whole young added changed shrunk none waits runs shots-before listed in-json by-var by-trim by-path by-pick by-star quoted beside cut broken inside open link-in; do made "$n"; done
# In the archive of `whole` one file stands apart, because it lay in the folder before that job began (finish() in nexus-queue.py).
X="$(mktemp -d)"; echo before > "$O/whole/older.txt"; cp -Rp "$O/whole" "$X/out"; mkdir "$X/earlier"; mv "$X/out/older.txt" "$X/earlier/"; echo log > "$X/log.txt"
tar -czf "$R/whole.tgz" -C "$X" log.txt out earlier; old whole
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
old cut; old broken                                                                         # both were written just now
echo keep > "$H/elsewhere/file"; ln -s "$H/elsewhere" "$O/inside/there"; pack inside; old inside  # a link in it, also in the archive
made target; ln -s "$O/target" "$O/a-link"; touch "$O/target/capture.log"
ln -s "$H/elsewhere/file" "$O/link-in/new"; old link-in                                     # a link that the archive does not have
# Whoever has a folder open here has it until the test ends that process itself (`kill` near the end). At 400 s it was gone before its turn on a slow
# Mac, and "one in use stays" was red without a fault in the cleaning.
USER_PID=""; trap '[ -z "$OPEN$USER_PID" ] || kill $OPEN $USER_PID 2>/dev/null; nexus_test_folder_goes' EXIT  # also when this test is stopped half way
(cd "$O/open" && exec sleep 7200) & OPEN=$!
A="$(ls "$R" | cksum)"
# Nothing goes without the list of what threads keep, and nothing while it is not whole.
echo '200 298' > "$H/free"; tidy > "$H/k-none.txt"; ok 'nothing goes while there is no list of what threads keep' 'grep -q "^nothing is removed, because the list of what threads keep is missing" "$H/k-none.txt" && [ -d "$O/whole" ]'
mkdir -p "$H/bundles" "$H/mira-builds"; echo packed > "$H/bundles/x-dist.tgz"; echo packed > "$H/mira-builds/pixel-x-dist.tgz"; keep() { python3 -I "$NEW" keep "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
W="$(shasum -a 256 "$H/bundles/x-dist.tgz" | cut -c1-64)"; ln -s "$H/bundles/x-dist.tgz" "$H/bundles/by-link.tgz"; mv "$H/elsewhere" "$H/mira-builds/not-ours"; ln -s "$H/mira-builds/not-ours" "$H/elsewhere"
for f in bundles/by-link.tgz bundles/missing.tgz "bundles/x-dist.tgz=$(printf '%064d' 0)" bundles/../mira-out/whole/capture.log mira-builds/not-ours/file mira-rescue/x /etc/hosts whole; do
  keep --by thread-one bundles/x-dist.tgz "$f" -- a reason > "$H/k-no.txt"; ok "and none is kept with one that cannot be: ${f:0:40}" 'grep -q "^nothing was changed, for none of the 2" "$H/k-no.txt" && [ ! -e "$Q/keep.jsonl" ]'; done
keep --by thread-one "bundles/x-dist.tgz=$W" mira-builds/pixel-x-dist.tgz -- 'the only copy, #1063' > "$H/k-yes.txt"; ok 'packed files are kept by their way from home, and the answer says so' '[ "$(grep -c "by thread-one .* the only copy, #1063$" "$H/k-yes.txt")" = 2 ] && grep -q "^bundles/x-dist.tgz  $W" "$H/k-yes.txt" && grep -q "^2 files are kept" "$H/k-yes.txt"'
cp "$Q/keep.jsonl" "$H/list"; for how in 'printf "{\"file\": \"b" >> "$Q/keep.jsonl"' 'head -1 "$H/list" > "$Q/keep.jsonl"' ': > "$Q/keep.jsonl"' 'rm "$Q/keep.jsonl"'; do
  eval "$how"; tidy > "$H/k-torn.txt"; keep --by thread-two mira-builds/pixel-x-dist.tgz -- x > "$H/k-new.txt"; L="$(cksum < "$H/list")"
  ok "nothing goes while it is not whole, and nobody begins a new one: $how" '[ -d "$O/whole" ] && grep -q "^nothing is removed, because the list" "$H/k-torn.txt" && grep -q "Nothing was changed" "$H/k-new.txt"'; cp "$H/list" "$Q/keep.jsonl"; done
keep --by thread-two --release bundles/x-dist.tgz -- done > "$H/k-other.txt"; ok 'nobody releases what another thread keeps' 'grep -q "is not kept by thread-two, but by thread-one" "$H/k-other.txt"'
keep --by thread-one --release bundles/x-dist.tgz -- done > "$H/k-free.txt"; ok 'and the thread that keeps it does' 'grep -q "^1 released by thread-one" "$H/k-free.txt" && keep | grep -q "^1 files are kept"'
chflags -R nouchg "$H/"; rm "$H/elsewhere"; mv "$H/mira-builds/not-ours" "$H/elsewhere"; rm -r "$H/mira-builds"  # what is still kept is locked
tidy --look > "$H/look.txt"; ok '--look names what would go and removes nothing' 'grep -q "^would remove 2 folders" "$H/look.txt" && [ -d "$O/whole" ] && [ ! -e "$Q/tidied.tsv" ]'
printf '#!/bin/bash\nexit 1\n' > "$H/bin/lsof"; chmod +x "$H/bin/lsof"; tidy > "$H/deaf.txt"; rm "$H/bin/lsof"
ok 'nothing goes when lsof does not answer' 'grep -q "^removed 0 folders" "$H/deaf.txt" && grep -q "lsof did not answer.: 3" "$H/deaf.txt" && [ -d "$O/whole" ]'
tidy > "$H/said.txt"
ok 'one whose archive holds all of it goes' '[ ! -e "$O/whole" ]'
ok 'and it can be had back as it was' 'mkdir "$O/whole" && tar -xzf "$R/$(awk -F"\t" "\$2 == \"whole\" { print \$5 }" "$Q/tidied.tsv")" -C "$O/whole" --strip-components 1 && [ "$(cat "$O/whole/older.txt")" = before ] && [ ! -e "$O/whole/log.txt" ] && [ "$(cat "$O/whole/capture.log")" = whole ] && [ "$(stat -f %z "$O/whole/shots/a.png")" = 70000 ]'
ok 'a link inside goes, and not what it points to' '[ ! -e "$O/inside" ] && [ "$(cat "$H/elsewhere/file")" = keep ]'
for c in "young: a file in it is new" "added: a file is not in the archive" "changed: one byte is another" "shrunk: a file has another size" "link-in: a link is not in the archive" "none: it has no archive" \
  "waits: a waiting job names it" "runs: a running job writes it" "shots-before: a waiting job names it by a pattern" "listed: a script names it that a waiting job runs" "in-json: a .json list names it" "by-var: a list names it that is named with a variable" "by-trim: or with a command" "by-path: or by way of a variable for its folder" "by-pick: or with a choice" "by-star: or with a star" "quoted: with quotes in the middle" "beside: by way of the job's own folder" "cut: its archive is half written" \
  "broken: its archive fails its checksum" "open: a program has it open" "a-link: it is a link" "target: a link points to it and it is new"; do ok "stays, $c" '[ -e "$O/${c%%:*}/capture.log" ]'; done
ok 'and for these very reasons' 'grep -q "^cut stays: its archive cannot be read" "$H/deaf.txt" && grep -q "^broken stays: its archive cannot be read" "$H/deaf.txt" && grep -q "^changed stays: 1 of 2 not in its archive" "$H/deaf.txt" && grep -q "^shrunk stays: 1 of 2" "$H/deaf.txt" && grep -q "^link-in stays: 1 of 3" "$H/deaf.txt" && grep -q "no archive.: 1[,}]" "$H/said.txt" && grep -q "in use.: 1[,}]" "$H/said.txt"'
ok 'no archive was removed' '[ "$(ls "$R" | cksum)" = "$A" ]'
tidy > "$H/again.txt"; ok 'one that is not all in its archive is not read again while nothing is new' 'grep -q "^added stays" "$H/deaf.txt" && ! grep -q "stays: [0-9]" "$H/again.txt" && [ -e "$O/added/judged.md" ]'
rm "$O/added/judged.md"; old added; tidy > "$H/third.txt"; ok 'and is when something is' '[ ! -e "$O/added" ]'
# What was compared with its archive waits for the others, and may change until it goes: one byte with its old date put back, or the archive itself.
for n in late-byte late-swap late-none late-link; do made "$n"; done; mv "$R/late-link.tgz" "$H/late-link.tgz"; ln -s "$H/late-link.tgz" "$R/late-link.tgz"; touch -h -t "$(date -v-7H +%Y%m%d%H%M)" "$R/late-link.tgz"
python3 -I - "$HERE" 2>&1 <<'PY' | grep -v -i 'safe-chain\|npm install' > "$H/late.txt"
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location('tidy', f'{sys.argv[1]}/nexus-tidy.py'); t = importlib.util.module_from_spec(spec); spec.loader.exec_module(t)
was = t.missing
def missing(held, archive):
    said = was(held, archive)
    f = {'late-byte.tgz': held.get('shots/a.png'), 'late-swap.tgz': str(archive)}.get(archive.name)
    if f and not said:
        s = os.stat(f)
        with open(f, 'r+b') as file:
            file.seek(30000); one = file.read(1); file.seek(30000); file.write(bytes([one[0] ^ 1]))
        os.utime(f, ns=(s.st_atime_ns, s.st_mtime_ns)); print('changed', archive.name, os.stat(f).st_mtime_ns == s.st_mtime_ns, os.stat(f).st_size == s.st_size)
    return said
t.missing, sys.argv = missing, ['nexus-tidy.py']
t.main()
PY
ok 'one in which a byte changes after it was compared stays, though its date and size are the old ones' 'grep -q "^changed late-byte.tgz True True$" "$H/late.txt" && [ -e "$O/late-byte/shots/a.png" ]'
ok 'and one whose archive changes then' 'grep -q "^changed late-swap.tgz True True$" "$H/late.txt" && [ -e "$O/late-swap/shots/a.png" ]'
ok 'a link to an archive proves nothing, so that one stays too' '[ -L "$R/late-link.tgz" ] && [ -e "$O/late-link/shots/a.png" ]'
ok 'no line says that they went, and the third one goes' '! grep -q "	late-\(byte\|swap\|link\)	" "$Q/tidied.tsv" && [ ! -e "$O/late-none" ] && grep -q "	late-none	" "$Q/tidied.tsv" && grep -q "changed meanwhile.: 2[,}]" "$H/late.txt"'; rm -r "$O/late-byte" "$O/late-swap" "$O/late-link" "$R"/late-*
# A job that may read any of them, however it says so, keeps them all, and the last line names it.
all() { made any; python3 -I -c 'import json, sys; print(json.dumps({"id": "9", "args": ["abc", "p9", "--", sys.argv[1]]}))' "$1" 2>/dev/null | grep '^{' > "$Q/waiting/9-any.json"; tidy > "$H/any.txt"
  ok "one job keeps all of them: $1" '[ -e "$O/any" ] && grep -q "^removed 0 folders" "$H/any.txt" && grep -q "^9-any may read any folder" "$H/any.txt"'; rm "$Q/waiting/9-any.json"; }
all 'for n in a b; do ls ~/mira-out/"$n"/a.png; done'; all 'cd ~/mira-out && cat an*/capture.log'; all 'D=$HOME/mira-out; cat $D/any/x'; all 'ls "$(dirname "$NEXUS_OUT")"'; all "node -e 'path.join(home, \"mira-out\", n)'"; all 'cat ~/heap/*.txt'; all 'cat "${NEXUS_OUT%/*}"/any/a.png'
# On 24 December 2026 the 201st build ended all cleaning: `~/mira-builds/$1/dist/build.json` could be any of them, and that was too many.
for n in $(seq 201); do mkdir -p "$H/mira-builds/b$n/dist"; echo {} > "$H/mira-builds/b$n/dist/build.json"; done; echo '["in-builds"]' > "$H/mira-builds/list-1.json"; made in-builds
made any; echo '{"id": "9", "args": ["abc", "p9", "--", "[ -f ~/mira-builds/$1/dist/build.json ] && node a.mjs ~/mira-builds/list-$1.json; cd ~/mira-builds && cat $1/dist/build.json"]}' > "$Q/waiting/9-any.json"; tidy > "$H/builds.txt"
ok 'a job that picks a build by a variable keeps no folder, however many builds there are' '[ ! -e "$O/any" ] && ! grep -q "may read any folder" "$H/builds.txt"'
ok 'and a list beside the builds is still read' '[ -e "$O/in-builds" ]'; rm "$Q/waiting/9-any.json"; rm -r "$H/mira-builds"
echo '{"id": "9"' > "$Q/waiting/9-half.json"; made any; tidy > "$H/any.txt"; ok 'and one whose record cannot be read' '[ -e "$O/any" ] && grep -q "^9-half may read any" "$H/any.txt"'; rm "$Q/waiting/9-half.json"
# What one cleaning takes differs from machine to machine, so the same one with a short line is timed first.
reads() { made any; echo '{"id": "9", "args": ["abc", "p9", "--", "node a.mjs ~/lists/long.txt"]}' > "$Q/waiting/9-any.json"; AT=$(date +%s); tidy > "$H/slow.txt"; TOOK=$(($(date +%s) - AT)); rm "$Q/waiting/9-any.json"; }
echo 'one line' > "$H/lists/long.txt"; reads; SHORT_LINE_S=$TOOK
for c in '"[" + ",".join(str(n * 7919 % 100003) for n in range(700000)) + "]"' '"a7" * 2000000' '"~/shots/a7.png," * 270000'; do
  python3 -I -c "print('one line:' + $c)" 2>/dev/null | grep '^one line' > "$H/lists/long.txt"
  reads
  ok "one line of $(($(stat -f %z "$H/lists/long.txt") / 1000000)) MB does not hold it up ($TOOK s, a short one $SHORT_LINE_S s)" '[ "$TOOK" -lt $((2 * SHORT_LINE_S + 20)) ] && [ "$(stat -f %z "$H/lists/long.txt")" -gt 3900000 ] && [ ! -e "$O/any" ]'
done; made any
# A folder that gives an error ends itself and not the run. The first is met before `any`, and so is the second.
made a-shut; chmod 000 "$O/a-shut/shots"; made a-stuck; chmod 500 "$O/a-stuck/shots"; old a-stuck; tidy > "$H/errors.txt"; chmod 700 "$O/a-shut/shots" "$O"/.tidied/a-stuck.*/shots
ok 'a folder that cannot be listed stays, and is no reason to stop' '[ -e "$O/a-shut/shots/a.png" ] && grep -q "^a-shut: .*Permission denied" "$H/errors.txt" && [ ! -e "$O/any" ]'
ok 'nor is one that cannot be deleted, and it goes the next time' 'grep -q "/[.]tidied/a-stuck[.][0-9]*: " "$H/errors.txt" && tidy > /dev/null && [ -z "$(ls "$O/.tidied")" ]'
# Builds: made again from their commit, so an old one goes. One of a release stays, and one that a job names or something uses.
rm "$Q"/waiting/*.json "$Q"/running/*.json; M="$H/mira"; B="$H/mira-builds"; mkdir -p "$B"; export NEXUS_TIDY_REST_S=0 NEXUS_TIDY_OWN_S=1 GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
git init -q "$M"; commit() { git -C "$M" commit -q --allow-empty -m "$1" && git -C "$M" rev-parse HEAD; }
built() { D="$B/${1:0:9}"; mkdir -p "$D/dist" "$D/node_modules"; echo "$1" > "$D/dist/build.json"; touch -t "$(date -v-"${2:-13}"H +%Y%m%d%H%M)" "$D/dist/build.json" "$D"; }
IN_LEDGER=$(commit ledger); git -C "$M" checkout -q -b release/beta-1; mkdir "$M/release-notes"; { echo "1 $IN_LEDGER"; for n in $(seq 30); do echo "$n" | shasum | cut -c1-40; done; } > "$M/release-notes/betas.tsv"
OUT_NOW=(); for n in live beta-1 beta-2; do OUT_NOW+=("$(git -C "$M" commit-tree -m "$n" "HEAD^{tree}")"); done; for n in 1 2; do echo "$n ${OUT_NOW[$n]}"; done >> "$M/release-notes/betas.tsv"
echo "1 ${OUT_NOW[0]}" > "$M/release-notes/history.tsv"; git -C "$M" add -A; ON_BRANCH=$(commit released); LATER=$(commit record); git -C "$M" checkout -q -b work
PLAIN=$(commit plain); YOUNG=$(commit young); WHOLE=$(commit whole); SHORT=$(commit short); OPENED=$(commit opened); LINKED=$(commit linked); TRIED=$(commit tried); SHUT=$(commit shut)
LOOSE=$(git -C "$M" commit-tree -m loose "HEAD^{tree}"); for c in "$IN_LEDGER" "$ON_BRANCH" "$PLAIN" "$WHOLE" "$SHORT" "$OPENED" "$LINKED" "$LOOSE" "$TRIED" 0123456789abcdef; do built "$c"; done
mkdir -p "$B/${SHUT:0:9}/src/shut"; built "$SHUT"; chmod 000 "$B/${SHUT:0:9}/src/shut"; built "$YOUNG" 1
echo mine > "$H/try.ts"; touch -t 202601010000 "$H/try.ts"; sleep 2; mkdir -p "$B/${TRIED:0:9}/src/deep"; cp -p "$H/try.ts" "$B/${TRIED:0:9}/src/deep/"; touch -t "$(date -v-13H +%Y%m%d%H%M)" "$B/${TRIED:0:9}/src/deep" "$B/${TRIED:0:9}/src" "$B/${TRIED:0:9}"; echo packed > "$B/pixel-${PLAIN:0:9}-dist.tgz"; touch -t 202612010000 "$B"/*.tgz
echo "{\"id\": \"1\", \"args\": [\"$WHOLE\", \"x\", \"--\", \"node a.mjs ${SHORT:0:7}\"]}" > "$Q/waiting/1.json"; ln -s "$B/${LINKED:0:9}/node_modules" "$H/elsewhere/borrowed"
(cd "$B/${OPENED:0:9}/dist" && exec sleep 7200) & USER_PID=$!
there() { [ -e "$B/${1:0:9}/dist/build.json" ]; }
tidy --look > "$H/b-look.txt"; ok '--look names the build that would go' 'grep -q "^would remove 1 builds" "$H/b-look.txt" && there "$PLAIN"'
echo '{"id": "2", "args": ["abc", "y", "--", "ls ~/mira-builds | head -3"]}' > "$Q/waiting/2.json"; tidy > "$H/b-all.txt"; ok 'a job that looks at all of them keeps all of them' 'grep -q "^removed 0 builds" "$H/b-all.txt" && there "$PLAIN"'
echo '{"id": "2", "args": ["abc", "y", "--", "cat ~/heap/*.txt"]}' > "$Q/waiting/2.json"; tidy > "$H/b-all.txt"; ok 'and so does one that may say any name' 'grep -q "^removed 0 builds" "$H/b-all.txt" && there "$PLAIN"'; rm "$Q/waiting/2.json"
git -C "$M" branch -q -m release/beta-1 other; tidy > "$H/b-none.txt"; ok 'none goes while the released ones cannot be told' 'grep -q "cannot be told.: 12" "$H/b-none.txt" && there "$PLAIN"'; git -C "$M" branch -q -m other release/beta-1
git -C "$M" checkout -q release/beta-1; git -C "$M" rm -q release-notes/betas.tsv; for n in $(seq 30); do commit "$n"; done > /dev/null; git -C "$M" branch -q short; tidy > "$H/b-none.txt"
ok 'nor while the ledger cannot be read, however many commits a release branch has' 'grep -q "cannot be told.: 12" "$H/b-none.txt" && there "$PLAIN"'; git -C "$M" reset -q --hard "$LATER"; git -C "$M" checkout -q work
tidy > "$H/b.txt"; ok 'an old build goes, and the log says how it is made again' '[ ! -e "$B/${PLAIN:0:9}" ] && grep -q "nexus-build.sh ${PLAIN:0:9}$" "$Q/tidied.tsv" && grep -q "^removed 1 builds" "$H/b.txt"'
ok 'released ones stay, from the ledger and from the branch' 'there "$IN_LEDGER" && there "$ON_BRANCH" && grep -q "released.: 2[,}]" "$H/b.txt"'
ok 'named ones stay, by the whole commit and by seven letters' 'there "$WHOLE" && there "$SHORT" && grep -q "named by a job.: 2[,}]" "$H/b.txt"'
ok 'one in use stays, and one that a link borrows from' 'there "$OPENED" && there "$LINKED" && grep -q "in use.: 2[,}]" "$H/b.txt"'
ok 'one that somebody copied an older file into stays, and the line names the file' 'there "$TRIED" && grep -q "^${TRIED:0:9} stays: src/deep/try.ts came after" "$H/b.txt"'
ok 'and one with a folder that cannot be listed' 'there "$SHUT" && grep -q "^${SHUT:0:9}: .*Permission denied" "$H/b.txt"'; chmod 700 "$B/${SHUT:0:9}/src/shut"
ok 'and a young one, two that no branch holds, and what was packed by hand' 'there "$YOUNG" && there 0123456789abcdef && there "$LOOSE" && grep -q "on no branch here.: 2[,}]" "$H/b.txt" && [ -e "$B/pixel-${PLAIN:0:9}-dist.tgz" ]'
# The limits: ten that nobody names, and so much disk. The oldest go first, and none is stronger than a reason to stay.
for n in $(seq 12); do M_N[$n]=$(commit "more $n"); built "${M_N[$n]}" 1; touch -t "$(date -v-"$((100 - n))"M +%Y%m%d%H%M)" "$B/${M_N[$n]:0:9}/dist/build.json" "$B/${M_N[$n]:0:9}"; done
touch -t "$(date -v-20M +%Y%m%d%H%M)" "$B/${YOUNG:0:9}/dist/build.json" "$B/${YOUNG:0:9}"; tidy > "$H/b-ten.txt"
ok 'of thirteen young ones that nobody names the three oldest go, and an old one' '! there "${M_N[1]}" && ! there "${M_N[2]}" && ! there "${M_N[3]}" && there "${M_N[4]}" && there "$YOUNG" && grep -q "^removed 4 builds.*within the limits.: 10" "$H/b-ten.txt" && [ ! -e "$B/${SHUT:0:9}" ]'
echo '{"at": 1, "home": 9, "kinds": {"mira-builds": 9}}' > "$Q/space.json"; touch "$B/${M_N[12]:0:9}/dist/build.json"; tidy > "$H/b-full.txt"
ok 'while all of them take too much all go that may, but none of the last ten minutes' '! there "${M_N[4]}" && ! there "$YOUNG" && there "${M_N[12]}" && grep -q "^removed 9 builds" "$H/b-full.txt"'
ok 'and those with a reason to stay do, whatever the limit says' 'there "$IN_LEDGER" && there "$ON_BRANCH" && there "$WHOLE" && there "$OPENED" && there "$LINKED" && there "$TRIED" && there "$LOOSE"'
# Two of three go for the limit of 3 MB. The next run does not remove as much again for the same old measurement.
for n in 1 2 3; do M_N[$n]=$(commit "big $n"); built "${M_N[$n]}" 1; head -c 2097152 /dev/zero > "$B/${M_N[$n]:0:9}/dist/a.js"; touch -t "$(date -v-"$((60 - n))"M +%Y%m%d%H%M)" "$B/${M_N[$n]:0:9}/dist/build.json" "$B/${M_N[$n]:0:9}"; done
echo '{"at": 1, "home": 0.00586, "kinds": {"mira-builds": 0.00586}}' > "$Q/space.json"; echo '{"builds_gib": 0.003}' > "$H/mira-runner/limits.json"; tidy > /dev/null; tidy > "$H/b-again.txt"
ok 'and no more than the limit asks for, also before our home folder is measured again' '! there "${M_N[1]}" && ! there "${M_N[2]}" && there "${M_N[3]}" && grep -q "^removed 0 builds" "$H/b-again.txt"'
bash "$HERE/nexus-build.sh" "${M_N[3]}" > "$H/b-wanted.txt" 2>&1; ok 'one that is asked for again is a new one from then on' '[ "$(tail -1 "$H/b-wanted.txt")" = "$B/${M_N[3]:0:9}" ] && [ $(($(date +%s) - $(stat -f %m "$B/${M_N[3]:0:9}"))) -lt 60 ]'
rm "$Q/space.json" "$H/mira-runner/limits.json"
# A released one goes a day later like any other. What is out now stays, whatever its age: the live production, the last two betas, the tip of the last branch.
for c in "${OUT_NOW[@]}" "$LATER"; do git -C "$M" branch -q "out-${c:0:9}" "$c"; built "$c" 40; done; MARKED=$(commit marked); built "$MARKED"; touch "$B/${MARKED:0:9}/.keep"; touch -t "$(date -v-13H +%Y%m%d%H%M)" "$B/${MARKED:0:9}"
HAND=$(commit hand); mkdir "$B/${HAND:0:9}"; echo mine > "$B/${HAND:0:9}/notes.md"; touch -t "$(date -v-5d +%Y%m%d%H%M)" "$B/${HAND:0:9}/notes.md" "$B/${HAND:0:9}"
# Three tags that are newer than any release branch take no branch its place among the last three, and one branch without its ledgers stops all of it.
for n in 1 2 3; do git -C "$M" tag "release-900$n" "$(GIT_COMMITTER_DATE="$(($(date +%s) + n * 3600)) +0000" git -C "$M" commit-tree -m "tagged $n" "HEAD^{tree}" < /dev/null)"; done
git -C "$M" branch -q release/beta-2 "$(git -C "$M" commit-tree -m bare "$(git -C "$M" mktree < /dev/null)" < /dev/null)"; NEXUS_TIDY_RELEASED_S=60 tidy > "$H/b-bare.txt"; git -C "$M" branch -q -D release/beta-2
ok 'none goes while one of the last three release branches does not say what was released' 'there "$IN_LEDGER" && there "$ON_BRANCH" && grep -q "^removed 0 builds" "$H/b-bare.txt" && grep -q "^which commits were released cannot be read" "$H/b-bare.txt"'
NEXUS_TIDY_RELEASED_S=60 tidy > "$H/b-day.txt"; ok 'a released build goes a day after it was made or last asked for' '! there "$IN_LEDGER" && ! there "$ON_BRANCH"'
ok 'the live production, the last two betas and the tip of the last release branch stay' 'there "${OUT_NOW[0]}" && there "${OUT_NOW[1]}" && there "${OUT_NOW[2]}" && there "$LATER" && grep -q "out now.: 4[,}]" "$H/b-day.txt"'
ok 'and one that somebody packed by hand, however old it is' '[ -e "$B/${HAND:0:9}/notes.md" ] && grep -q "^${HAND:0:9} stays: notes.md came after the build" "$H/b-day.txt"'
ok 'and one with a file .keep in it' 'there "$MARKED" && grep -q "marked with .keep.: 1[,}]" "$H/b-day.txt"'
# A folder whose job has just ended stays, however old its files are.
made ended-now; touch "$R/ended-now.tgz"; tidy > "$H/ended.txt"; ok 'the folder of a job that has just ended stays, however old its files are' '[ -e "$O/ended-now" ]'; old ended-now; tidy > /dev/null; ok 'and goes ten minutes later' '[ ! -e "$O/ended-now" ]'
# Two caches of ours, and what our home folder holds. The packages of a build are clones: `du` would count them each time.
mkdir -p "$H/.tmp/tsx-503/a" "$H/.tmp/node-compile-cache" "$H/.tmp/other"; for f in tsx-503/a/old tsx-503/new node-compile-cache/old other/old; do echo x > "$H/.tmp/$f"; done
for f in tsx-503/a/old node-compile-cache/old other/old; do touch -t 202601010000 "$H/.tmp/$f"; done; tidy > "$H/c0.txt"; ok 'a cache is looked at only with --all' '! grep -q caches "$H/c0.txt" && [ ! -e "$Q/space.json" ]'
python3 -I - "$HERE" "$H" > "$H/c1.txt" 2>&1 <<'PY'
import importlib.util, sys
here, h = sys.argv[1:]
spec = importlib.util.spec_from_file_location('tidy', f'{here}/nexus-tidy.py'); t = importlib.util.module_from_spec(spec); spec.loader.exec_module(t)
t.CACHE_OLD_S = -5; t.CACHES = ('node-compile-cache',); t.tidy_caches(False)
PY
tidy --all > "$H/c2.txt"; ok 'what a cache has written within a day stays, by when it was put there and not by the date it carries' '[ -e "$H/.tmp/tsx-503/a/old" ] && [ -e "$H/.tmp/tsx-503/new" ] && grep -q "^removed 0 files of caches" "$H/c2.txt"'
ok 'older ones go, and nothing beside the caches' '[ ! -e "$H/.tmp/node-compile-cache/old" ] && [ -e "$H/.tmp/other/old" ]'
dd if=/dev/zero of="$B/${WHOLE:0:9}/node_modules/big" bs=1m count=20 2>/dev/null; dd if=/dev/zero of="$H/lane-things" bs=1m count=30 2>/dev/null; tidy --all > "$H/c3.txt"
ok 'our home folder is measured with everything in it, and without the packages of the builds' 'python3 -I -c "import json, sys; s = json.load(open(sys.argv[1])); sys.exit(not (0.028 < s[\"kinds\"][\"lane-things\"] < 0.032 and s[\"kinds\"][\"mira-builds\"] < 0.01 and s[\"home\"] > 0.03))" "$Q/space.json"'
kill "$OPEN" "$USER_PID"; wait "$OPEN" "$USER_PID" 2>/dev/null; OPEN="" USER_PID=""; made late
# The worker does it by itself. It is stopped once the cleaning has said so: a cleaning takes a second on Nexus and most of a minute on a slow Mac.
rm -f "$Q"/waiting/*.json "$Q"/running/*.json; cp "$HERE"/*.py "$H/mira-runner/"; printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
( for _ in $(seq 600); do grep -q "^removed .* folders" "$H/work.log" 2>/dev/null && break; sleep 0.5; done; python3 -I "$H/mira-runner/nexus-queue.py" drain ) > /dev/null 2>&1 &
python3 -I "$H/mira-runner/nexus-queue.py" work --hours 0.1 --memory 40 > "$H/work.log" 2>&1; wait
ok 'the worker starts it' '[ ! -e "$O/late" ] && [ ! -e "$O/open" ] && grep -q "^removed" "$H/work.log"'
export HOME="$REAL_HOME"
chflags -R nouchg "$H/"; if [ "$F" = 0 ]; then rm -rf "$H"; echo "TIDY TEST PASS $T/$T"; else echo "TIDY TEST FAIL $((T - F))/$T"; tail -n 20 "$H"/b-look.txt "$H"/b.txt "$H"/b-day.txt | cut -c1-600; exit 1; fi

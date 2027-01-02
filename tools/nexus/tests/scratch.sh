#!/bin/bash
# scratch.sh <nexus-queue.py>: what lies in our folders for things of jobs goes two days after its last use, and stays in every other case (nexus-tidy.py,
# #1066). On 27 December 2026 30 GiB of it lay on Nexus that nothing would ever have removed. It deletes what builders put there, so each reason to stay
# has a case. In a throwaway home folder whose folders lie on another disk behind links, as they do on Nexus. Two days are ten seconds here.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" && D="$(mktemp -d)" || exit 1; D="$(cd "$D" && pwd -P)/me"; mkdir "$D"
export HOME="$H" COPYFILE_DISABLE=1 NEXUS_NIGHT=off NEXUS_FREE_FOR_TEST="$H/free" NEXUS_TIDY_REST_S=0 NEXUS_TIDY_SCRATCH_S=10 NEXUS_TIDY_TEMP_S=10 NEXUS_TIDY_HEAVY=50000 GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t; unset NEXUS_TIDY_S NEXUS_QUEUE_JOB
echo '90 100' > "$H/free"
for f in mira-queue mira-out mira-builds bundles mira-in npc-out mira-tmp mira-logs mira-wt.noindex mira .tmp; do mkdir "$D/$f"; ln -s "$D/$f" "$H/$f"; done; mkdir "$H/mira-runner"; echo "{\"own_disk\": \"$D\"}" > "$H/mira-runner/limits.json"
Q="$H/mira-queue"; B="$H/bundles"; M="$H/mira"; mkdir "$Q/waiting" "$Q/running" "$Q/done" "$Q/results"
quiet() { grep -v -i 'safe-chain\|npm install'; }
tidy() { python3 -I "$HERE/nexus-tidy.py" --all "$@" 2>&1 | quiet; }
queue() { python3 -I "$NEW" "$@" 2>&1 | quiet; }
F=0; T=0; ok() { T=$((T + 1)); if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; }
heavy() { mkdir -p "$(dirname "$1")"; head -c 90000 /dev/urandom > "$1"; }
git init -q "$M"; G() { git -C "$M" "$@"; }; heavy "$M/big"; G add big; G commit -q -m one; G branch work; C=$(G rev-parse HEAD)
job() { echo "{\"id\": \"$2\", \"added\": 1, \"needs\": [], \"args\": [\"$C\", \"x$2\", \"--\", \"$3\"]}" > "$Q/$1/$2.json"; }
for f in plain.tgz kept.tgz locked.tgz waits.tgz begins-1.tgz late.tgz linked.tgz open/a.tgz marked/a.tgz tree/a.tgz bare/a.tgz whole/deep/a.tgz inner/a.tgz quick.tgz nested/deep/a.tgz; do heavy "$B/$f"; done
echo 'node x.mjs' > "$B/small.sh"; touch "$B/marked/.keep" "$B/nested/deep/.keep"; mkdir "$B/tree/.git" "$B/bare/objects"; touch "$B/bare/HEAD"; chflags uchg "$B/locked.tgz"; ln -s "$B/linked.tgz" "$H/borrowed"; ln -s "$B/tree" "$B/a-link"
# Links that say it from where they lie, one by way of another, and two that lead from a folder into itself, which keep nothing.
for f in from-home from-lane by-two; do heavy "$B/$f.tgz"; done; mkdir "$H/lane"; ln -s bundles/from-home.tgz "$H/rel"; ln -s ../bundles/from-lane.tgz "$H/lane/rel"; ln -s "$B" "$H/lane/way"; ln -s way/by-two.tgz "$H/lane/two"; ln -s deep "$B/whole/again"; ln -s "$B/whole/deep" "$B/whole/abs"
queue keep --by thread-one bundles/kept.tgz -- 'for the phone' > "$H/keep.txt"; ok 'a file is kept by its old path in a folder that lies on the other disk' 'grep -q "^bundles/kept.tgz .* by thread-one" "$H/keep.txt"'
G bundle create -q "$B/known.bundle" work; cp "$B/known.bundle" "$B/kept.bundle"; cp "$B/known.bundle" "$B/half.bundle"; cat "$B/half.bundle" | head -c 20 > "$H/half"; head -c 90000 /dev/urandom >> "$H/half"; mv "$H/half" "$B/half.bundle"; echo x > "$M/a"; G add a; G commit -q -m 'held by no ref'; G bundle create -q "$B/loose.bundle" HEAD; G reset -q --hard work; heavy "$H/w/noise"; O="$(mktemp -d)"; git init -q "$O"; cp "$H/w/noise" "$O/"; git -C "$O" add -A; git -C "$O" commit -q -m 'nowhere else'; git -C "$O" branch other; git -C "$O" bundle create -q "$B/only.bundle" other; cp "$B/only.bundle" "$B/inner/"
# Damaged in five ways: one byte in the middle, the end missing, more behind it, nothing but the first four letters of what is packed, and one that names a file.
python3 -I -c 'import sys; b = bytearray(open(sys.argv[1], "rb").read()); b[50000] ^= 1; open(sys.argv[2], "wb").write(b)' "$B/known.bundle" "$B/byte.bundle" 2>/dev/null; head -c 60000 "$B/known.bundle" > "$B/end.bundle"; { cat "$B/known.bundle"; echo more; } > "$B/more.bundle"
BLOB=$(G rev-parse work:big); G update-ref refs/tags/a-file "$BLOB"; mkdir "$B/none"; heavy "$B/none/a.tgz"; LC_ALL=C sed '/^$/q' "$B/known.bundle" > "$B/none/four.bundle"; printf PACK >> "$B/none/four.bundle"
mkdir "$B/file"; heavy "$B/file/a.tgz"; python3 -I - "$B/known.bundle" "$B/file/a.bundle" "$C" "$BLOB" 2>/dev/null <<'PY'
import sys
t = open(sys.argv[1], 'rb').read(); open(sys.argv[2], 'wb').write(t.replace(sys.argv[3].encode(), sys.argv[4].encode(), 1))
PY
# Sound, and its first lines name a commit that our clone has. What is in it is somebody's only copy.
LC_ALL=C sed "1,/^$/s/^[0-9a-f]\{40\} /$C /" "$B/only.bundle" > "$B/forged.bundle"
# One that builds on what we have: git makes it from differences to that. It is large, because a small one stays two weeks.
G checkout -q -b thin; { cat "$M/big"; head -c 60000 /dev/urandom; } > "$H/big"; mv "$H/big" "$M/big"; G commit -q -a -m thin; G bundle create -q "$B/thin.bundle" work..thin; G checkout -q -
G tag -a -m 'a tag of a commit' v-one work; G bundle create -q "$B/tagged.bundle" v-one
queue keep --by thread-two bundles/kept.bundle -- 'another copy was removed on its word' > /dev/null
job waiting 1 'tar -xf ~/bundles/waits.tgz ~/bundles/quick.tgz; for n in 1 2; do tar -xf ~/bundles/begins-$n.tgz; done'; echo 'tar -xf $HOME/bundles/late.tgz; ls ~/mira-wt.noindex/came' > "$H/late.sh"; echo '{"upto": 9999999999, "used": {}}' > "$Q/scratch.json"; job done 0 'bash ~/late.sh'; touch -t 203001010000 "$Q/done/0.json"
heavy "$H/mira-in/data/a.bin"; heavy "$H/npc-out/sheet/a.png"; heavy "$H/mira-tmp/x.bin"; heavy "$H/mira-logs/long.log"; echo short > "$H/mira-logs/short.log"; heavy "$H/mira-builds/x-dist.tgz"; heavy "$H/.tmp/left/a"; echo little > "$H/.tmp/left-small"; heavy "$H/.tmp/tsx-501/a"; heavy "$H/mira-out/loose.png"
heavy "$H/mira-out/hand/a.png"; heavy "$H/mira-out/hand-kept/a.png"; touch "$H/mira-out/hand-kept/.keep"; for f in only known linked; do heavy "$H/mira-out/hand-$f/a.png"; done; cp "$B/only.bundle" "$H/mira-out/hand-only/"; cp "$B/known.bundle" "$H/mira-out/hand-known/work.pack"; ln -s mira-out/hand-linked "$H/hand"; find "$H/mira-out"/hand* -exec touch -t "$(date -v-1d +%Y%m%d%H%M)" {} +
# Checkouts: one that nothing came back to, one with a change, one that waits for its next job and one with a commit of its own.
W="$H/mira-wt.noindex"; mkdir "$W/kept"; echo node_modules > "$M/.git/info/exclude"; for n in left changed waits own came; do G worktree add -q --detach "$W/$n" work; mkdir "$W/$n/node_modules"; done
echo mine > "$W/changed/a.txt"; echo "$W/waits" > "$W/kept/x.waits.ready"; git -C "$W/own" commit -q --allow-empty -m mine
USER_PID=""; trap '[ -z "$USER_PID" ] || kill $USER_PID 2>/dev/null; nexus_test_folder_goes' EXIT; (cd "$B/open" && exec sleep 7200) & USER_PID=$!
NEXUS_TIDY_SCRATCH_S=900 NEXUS_TIDY_TEMP_S=900 tidy > "$H/young.txt"; ok 'nothing that is young goes' '[ -e "$B/plain.tgz" ] && [ -e "$W/left" ] && grep -q "^bundles: removed 0, 0.00 GiB" "$H/young.txt"'
sleep 11; heavy "$B/young.tgz"
tidy --look > "$H/look.txt"; ok '--look removes nothing' '[ -e "$B/plain.tgz" ] && [ -e "$W/left" ] && [ -e "$H/mira-out/hand" ] && ! [ -e "$Q/tidied.tsv" ] && grep -q "^bundles: would remove 5, " "$H/look.txt"'
echo '{"id": "8"' > "$Q/done/8.json"; tidy > "$H/dark.txt"; rm "$Q/done/8.json" "$Q/scratch.json"; ok 'nothing goes while the record of an ended job cannot be read: it may have used anything' '[ -e "$B/plain.tgz" ] && [ -e "$W/left" ] && grep -q "^1 ended jobs cannot be read in full, such as 8, " "$H/dark.txt"'
mv "$H/mira-runner/limits.json" "$H/limits"; tidy > "$H/astray.txt"; ok 'nor while our folders lie on a disk that nobody has named' '[ -e "$B/plain.tgz" ] && grep -q "^nothing is removed, because mira-out lies neither in our home folder nor" "$H/astray.txt"'; mv "$H/limits" "$H/mira-runner/limits.json"
queue space disk "$D" > "$H/disk.txt"; queue space disk /usr > "$H/disk-no.txt"; ok 'only a folder of ours can be named' 'grep -q "^our folders may lie in .* and $D$" "$H/disk.txt" && grep -q "is no folder of ours" "$H/disk-no.txt" && ! grep -q /usr "$H/mira-runner/limits.json"'; echo "{\"own_disk\": \"$D\"}" > "$H/mira-runner/limits.json"
for a in mira-logs mira-wt.noindex; do rm "$H/$a"; ln -s "$B" "$H/$a"; done; tidy --look > "$H/alias.txt"; for a in mira-logs mira-wt.noindex; do rm "$H/$a"; ln -s "$D/$a" "$H/$a"; done; rm "$Q/scratch.json"
ok 'nor anything by way of a name that leads to another folder of ours' 'grep -q "^nothing in mira-logs is removed" "$H/alias.txt" && grep -q "^nothing in mira-wt.noindex is removed" "$H/alias.txt" && ! grep -q "would remove mira-logs/" "$H/alias.txt" && grep -q "^would remove bundles/plain.tgz" "$H/alias.txt"'
echo '{"id": "9"' > "$Q/waiting/9.json"; tidy > "$H/half.txt"; ok 'nor while the record of a waiting job cannot be read' '[ -e "$B/plain.tgz" ]'; rm "$Q/waiting/9.json"; NEXUS_TIDY_SCRATCH_FOR_S=0 tidy > "$H/short.txt"; ok 'nor when the time is up, and the rest waits for the next run' '[ -e "$B/plain.tgz" ] && grep -q "^bundles: removed 0, .*their turn comes with the next run" "$H/short.txt"'; heavy "$B/young.tgz"
mv "$Q/keep.jsonl" "$H/list"; tidy > "$H/nolist.txt"; ok 'nor while the list of what threads keep is gone' '[ -e "$B/plain.tgz" ] && grep -q "^nothing is removed" "$H/nolist.txt"'; mv "$H/list" "$Q/keep.jsonl"
tidy > "$H/said.txt"
ok 'a large file that nobody used goes, and a folder with everything in it' '[ ! -e "$B/plain.tgz" ] && [ ! -e "$B/whole" ]'
ok 'a bundle of commits goes when our clone has them on a branch, and the log has its sha256 and its commits' '[ ! -e "$B/known.bundle" ] && grep -q "	bundles/known.bundle	[0-9a-f]\{64\}	$C	refs/heads/work$" "$Q/bundles-removed.tsv" && [ "$(grep -c "	bundles/" "$Q/bundles-removed.tsv")" = 3 ]'
ok 'one that builds on commits of ours, too' '[ ! -e "$B/thin.bundle" ]'
ok 'but none that names a commit of ours and holds others' '[ "$(LC_ALL=C sed -n 2p "$B/forged.bundle")" = "$C refs/heads/other" ] && [ -e "$B/forged.bundle" ]'
ok 'and nothing of them is left in our clone or beside the queue' '! G cat-file -e "$(git -C "$O" rev-parse other)" 2>/dev/null && [ -z "$(ls -A "$Q" | grep "^[.]bundle")" ]'
ok 'and one that names a tag of a commit' '[ ! -e "$B/tagged.bundle" ] && grep -q "	bundles/tagged.bundle	.*	refs/tags/v-one$" "$Q/bundles-removed.tsv"'
ok 'but none that is damaged, or that names a file' '[ -e "$B/byte.bundle" ] && [ -e "$B/end.bundle" ] && [ -e "$B/more.bundle" ] && [ -e "$B/none/four.bundle" ] && [ -e "$B/file/a.bundle" ]'
ok 'but not when a thread keeps it' '[ -e "$B/kept.bundle" ]'
ok 'nor when git cannot read it, or our clone has its commit under no ref' '[ -e "$B/half.bundle" ] && [ -e "$B/loose.bundle" ]'
ok 'and stays when they are nowhere else, also inside a folder, and the log names it' '[ -e "$B/only.bundle" ] && [ -e "$B/inner/only.bundle" ] && grep "^bundles: " "$H/said.txt" | grep -q "look at these:.* only.bundle 0 MB"'
for x in "young.tgz:it is young" "small.sh:it is small and not two weeks old" "kept.tgz:a thread keeps it" "locked.tgz:somebody locked it" "waits.tgz:a waiting job names it" "begins-1.tgz:a waiting job names it by a variable" \
  "late.tgz:a script of a job that ended just now names it" "linked.tgz:a link leads to it" "from-home.tgz:a link leads to it from beside its folder" "from-lane.tgz:a link leads to it from another folder" "by-two.tgz:a link leads to it by way of another link" "a-link:it is a link" "open/a.tgz:somebody works in it" "marked/a.tgz:it is marked with .keep" "nested/deep/a.tgz:something deep in it is marked with .keep" "tree/a.tgz:it is a checkout" "bare/a.tgz:it is a bare one"; do
  ok "stays, ${x#*:}" '[ -e "$B/${x%%:*}" ] || [ -L "$B/${x%%:*}" ]'; done
ok 'the other folders are cleaned the same way' '[ ! -e "$H/mira-in/data" ] && [ ! -e "$H/npc-out/sheet" ] && [ ! -e "$H/mira-tmp/x.bin" ] && [ ! -e "$H/mira-logs/long.log" ] && [ -e "$H/mira-logs/short.log" ] && [ ! -e "$H/mira-builds/x-dist.tgz" ] && [ ! -e "$H/mira-out/loose.png" ]'
ok 'what is left in the folder for temporary files goes, small or not, but not the caches, which have a rule of their own' '[ ! -e "$H/.tmp/left" ] && [ ! -e "$H/.tmp/left-small" ] && [ -e "$H/.tmp/tsx-501/a" ]'
ok 'a folder in mira-out that no archive holds goes too, unless it is marked' '[ ! -e "$H/mira-out/hand" ] && [ -e "$H/mira-out/hand-kept/a.png" ]'
ok 'and one with a bundle in it whose commits our clone has, whatever the bundle is called, and that is written down' '[ ! -e "$H/mira-out/hand-known" ] && grep -q "	mira-out/hand-known/work.pack	.*	refs/heads/work$" "$Q/bundles-removed.tsv"'
ok 'but not one with commits that are nowhere else, or to which a link leads' '[ -e "$H/mira-out/hand-only/only.bundle" ] && [ -e "$H/mira-out/hand-linked/a.png" ]'
ok 'a checkout that nothing came back to goes, and git knows it' '[ ! -e "$W/left" ] && ! G worktree list | grep -q "/left "'
ok 'one with a change, one with a commit of its own, one that waits for its next job and one that a job named just now stay' '[ -e "$W/changed/a.txt" ] && [ -e "$W/came/.git" ] && [ -e "$W/own/.git" ] && [ -e "$W/waits/.git" ]'
ok 'what went is written down, and nothing is left lying about' 'grep -q "	bundles/plain.tgz	1	90000	none: nobody used it" "$Q/tidied.tsv" && [ -z "$(ls -d "$B/.tidied" "$H/.tmp/.tidied" 2>/dev/null)" ]'
queue add --by thread-one run $C 9-look -- 'tar -xf ~/bundles/plain.tgz; ls ~/bundles/kept.tgz ~/mira-wt.noindex/left' > "$H/a.txt"; ok 'who adds a job that names what went is told so' 'grep -q "^~/bundles/plain.tgz is gone: nobody had used it" "$H/a.txt" && grep -q "^~/mira-wt.noindex/left is not there" "$H/a.txt" && ! grep -q "kept.tgz is gone" "$H/a.txt"'; rm "$Q"/waiting/*run*.json
kill $USER_PID; wait $USER_PID 2>/dev/null; USER_PID=""; rm "$H/borrowed" "$H/rel" "$H/lane/rel" "$H/lane/two" "$Q/waiting/1.json"; queue keep --by thread-one --release bundles/kept.tgz -- done > /dev/null; chflags nouchg "$B/locked.tgz"; rm "$B/marked/.keep"; touch -t 202001010000 "$Q/done/0.json"; rm "$Q/scratch.json"
for f in "$B/hashed.bundle" "$H/mira-out/hand-hashed/work.pack"; do mkdir -p "$(dirname "$f")"; G bundle create -q "$f" work; done; find "$H/mira-out/hand-hashed" -exec touch -t "$(date -v-1d +%Y%m%d%H%M)" {} +
for n in joined refused taken; do G worktree add -q --detach "$W/$n" work; done
for f in by-link by-script; do heavy "$B/$f.tgz"; done; echo true > "$H/lane/run.sh"; job waiting 42 'bash ~/lane/run.sh'; sleep 11
python3 -I - "$HERE" "$C" 2>&1 <<'PY' | quiet > "$H/after.txt"
import fcntl, importlib.util, json, os, shutil, subprocess, sys
spec = importlib.util.spec_from_file_location('tidy', f'{sys.argv[1]}/nexus-tidy.py'); t = importlib.util.module_from_spec(spec); spec.loader.exec_module(t)
was = t.lately_used
def lately_used():  # a job that comes and goes once this has read who uses what
    said = was()
    (t.ROOT / 'done/30.json').write_text('{"args": ["x", "y", "--", "tar -xf ~/bundles/quick.tgz"]}')
    return said
here, commit = sys.argv[1:3]
t.lately_used, sys.argv = lately_used, ['nexus-tidy.py', '--all']
# A job that is added while something it names is read for the last time, which is after everything else was asked. And then somebody makes a link to another
# thing, and a script of a job that waits already comes to name a third one: neither changes the thing or the record of the job.
sha256 = t.nexus_keep.sha256
def hashed(f):
    for n, name in enumerate(('hand-hashed/work.pack', 'bundles/hashed.bundle')):
        if str(f).endswith(name):
            (t.ROOT / f'waiting/{40 + n}.json').write_text(json.dumps({'id': str(40 + n), 'added': 1, 'needs': [], 'args': ['x', 'y', '--', f'cat ~/{"mira-out/" * (not n)}{name}']}))
            if n:
                os.symlink(t.HOME / 'bundles/by-link.tgz', t.HOME / 'lane/current')
                (t.HOME / 'lane/run.sh').write_text('tar -xf ~/bundles/by-script.tgz')
    return sha256(f)
t.nexus_keep.sha256 = hashed
# Each move is made while nobody else can have the lock that `add` takes, and each long delete while anybody can.
rename, rmtree, run = os.rename, shutil.rmtree, subprocess.run
def free():
    with open(t.nexus_keep.LOCK, 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return False
        return True
def said(what, name): print(f'{what} {os.path.basename(str(name))} {"free" if free() else "locked"}')
def moves(a, b): said('MOVE', a); rename(a, b)
def deletes(p, *a, **k): said('DELETE', p); rmtree(p, *a, **k)
def runs(args, *a, **k):
    if 'worktree' in args:
        what, p = args[4], str(args[5]); said('GIT ' + what, p)
        if what == 'move' and p.endswith('/joined'):  # somebody commits in it at the last moment
            run(['git', '-C', p, 'commit', '-q', '--allow-empty', '-m', 'at the last moment'])
        if what == 'remove' and p.endswith(('/.refused.goes', '/.taken.goes')):  # git refuses, and in place of the second one there is another folder
            open(f'{p}/own.txt', 'w').close()
            if 'taken' in p: os.mkdir(p.replace('.taken.goes', 'taken'))
        if what == 'remove' and p.endswith('/.came.goes'):  # somebody adds a job that names it, and no line says yet that it went
            r = run([sys.executable, '-I', f'{here}/nexus-queue.py', 'add', '--by', 'thread-one', 'run', commit, '9-late', '--', 'ls ~/mira-wt.noindex/came'], capture_output=True, text=True)
            print(r.stderr)
    return run(args, *a, **k)
os.rename, shutil.rmtree, subprocess.run = moves, deletes, runs
t.main()
PY
ok 'what a job used that came and went while the cleaning ran stays' '[ -e "$B/quick.tgz" ]'
ok 'and what a job names that was added at the last moment, and no line says that it went' '[ -e "$B/hashed.bundle" ] && [ -e "$H/mira-out/hand-hashed/work.pack" ] && [ -e "$Q/waiting/40.json" ] && [ -e "$Q/waiting/41.json" ] && ! grep -q "hashed" "$Q/tidied.tsv" "$Q/bundles-removed.tsv"'
ok 'and one to which a link leads since that moment, and one that a script of a waiting job names since then' '[ -L "$H/lane/current" ] && [ -e "$B/by-link.tgz" ] && grep -q by-script "$H/lane/run.sh" && [ -e "$B/by-script.tgz" ] && ! grep -q "bundles/by-\(link\|script\)" "$Q/tidied.tsv"'
ok 'who names a checkout while it is being removed is told that it is not there, and the job is added' 'grep -q "^~/mira-wt.noindex/came is not there" "$H/after.txt" && ! grep -q Traceback "$H/after.txt" && [ "$(ls "$Q/waiting" | grep -c run)" = 1 ]'; rm -f "$Q"/waiting/4[012].json "$Q"/waiting/*run*.json
ok 'a checkout in which somebody commits at the last moment is put back with that commit' '[ "$(git -C "$W/joined" log -1 --format=%s)" = "at the last moment" ] && G worktree list | grep -q "/joined "'
ok 'one that git does not remove is put back, one move after the other' '[ -e "$W/refused/own.txt" ] && [ ! -e "$W/.refused.goes" ] && grep -q "^GIT move .refused.goes locked$" "$H/after.txt"'
ok 'but not into a folder that is in its place now: then it is said where it lies' '[ -z "$(ls -A "$W/taken")" ] && [ -e "$W/.taken.goes/own.txt" ] && grep -q "^taken could not go (git refused) nor be put back in its place. It is .*/.taken.goes$" "$H/after.txt"'
ok 'only the one that went is written down' 'grep -q "	mira-wt.noindex/came	.*	git worktree add --detach .*/came $C$" "$Q/tidied.tsv" && ! grep -q "	mira-wt.noindex/\(joined\|refused\|taken\)	" "$Q/tidied.tsv"'
ok 'nobody can add a job between the last question and the move, and everybody can while things are deleted' '[ "$(grep -c "^MOVE .* locked$" "$H/after.txt")" -ge 5 ] && grep -q "^GIT move came locked$" "$H/after.txt" && grep -q "^GIT remove .came.goes free$" "$H/after.txt" && ! grep -q "^\(MOVE\|GIT move\) .* free$\|^\(DELETE\|GIT remove\) .* locked$" "$H/after.txt"'
ok 'and each goes when its reason has gone' '[ -z "$(cd "$B" && ls -d from-home.tgz from-lane.tgz by-two.tgz kept.tgz locked.tgz waits.tgz begins-1.tgz late.tgz linked.tgz open marked 2>/dev/null)" ] && [ -e "$B/tree/a.tgz" ]'
NEXUS_TIDY_SMALL_S=1 tidy > "$H/small.txt"; ok 'small ones go after their longer time' '[ ! -e "$B/small.sh" ] && [ ! -e "$H/mira-logs/short.log" ]'
# The numbers of our home folder count what lies behind the links, once.
ok 'the measurement counts the folders on the other disk' 'python3 -I -c "import json, sys; k = json.load(open(sys.argv[1]))[\"kinds\"]; sys.exit(not (k[\"bundles\"] > 0.0001 and k[\"mira\"] > 0))" "$Q/space.json" 2>/dev/null'
# What a job used counts for as long as the longest limit, and the later of two uses.
python3 -I - "$HERE" "$C" 2>&1 <<'PY' | quiet > "$H/used.txt"
import importlib.util, json, os, sys, time
spec = importlib.util.spec_from_file_location('tidy', f'{sys.argv[1]}/nexus-tidy.py'); t = importlib.util.module_from_spec(spec); spec.loader.exec_module(t)
note, done, now = t.ROOT / 'scratch.json', t.ROOT / 'done', time.time()
def use(jid, days, command, **more):
    (done / f'{jid}.json').write_text(json.dumps({'args': ['x', 'y', '--', command]})); os.utime(done / f'{jid}.json', (now, now - days * 86400))
def days(name): return round((now - t.lately_used().get(name, 0)) / 86400)
note.unlink(missing_ok=True); (t.HOME / 'bundles/used.sh').write_text('x')
use('20', 5, 'bash ~/bundles/used.sh'); use('21', 9, 'bash ~/bundles/used.sh'); print('first', days('bundles/used.sh'))
said = json.loads(note.read_text()); said['upto'] = now - 9.5 * 86400; note.write_text(json.dumps(said)); (done / '20.json').unlink(); print('later of two', days('bundles/used.sh'))
said['from'] = now - 2 * 86400; note.write_text(json.dumps(said)); print('short note', days('bundles/used.sh'))
use('22', 3, 'x'); (done / '22.json').write_text('[1'); os.utime(done / '22.json', (now, now - 3 * 86400)); note.unlink(); print('dark', days('bundles/used.sh'))
for n in ('21', '22'): (done / f'{n}.json').unlink()
note.unlink()
b, packs = t.HOME / 'bundles', t.HOME / 'mira-builds'; (b / 'other.sh').write_text('x'); (b / 'list.json').write_text('"a line of shader text",\n' * 250000 + '"~/bundles/used.sh"')
def when(name): return round((now - used[name]) / 86400) if name in used else 'never'
use('23', 3, 'node ~/bundles/list.json'); used = t.lately_used(); print('large', (b / 'list.json').stat().st_size > 5e6, when('bundles/used.sh'), when('bundles/other.sh'))
said = json.loads(note.read_text()); said['used']['bundles/other.sh'] = now; said.pop('rule'); note.write_text(json.dumps(said)); used = t.lately_used(); print('old rule', when('bundles/other.sh'))
t.READ_MOST = 1 << 22; note.unlink(); used = t.lately_used(); print('too large', when('bundles/other.sh'))
whole = sys.argv[2]; of, wrong = f'-{whole[:9]}-dist.tgz', f'pack-{whole[:9]}{"0" if whole[9] != "0" else "1"}-dist.tgz'  # a commit on a branch, and one that begins like it
def lies(folder, name, at): (folder / name).write_text('x'); os.utime(folder / name, (at, at))
for name, age in ((f'pack-old{of}', 6), (f'pack-new{of}', 3), (f'pack-named{of}', 6), ('pack-list.json', 6), ('pack-sky-on.tgz', 6), ('pack-lost-000000000-dist.tgz', 6), (wrong, 6), (f'pack-{whole}-dist.tar.gz', 6)): lies(packs, name, now - age * 86400)
lies(b, f'pack-old{of}', now - 6 * 86400); (done / '23.json').unlink(); note.unlink()
use('24', 1, f'for n in 1 2; do tar -xf ~/mira-builds/pack-$n.tgz; tar -xf ~/bundles/pack-$n.tgz; done; ls ~/mira-builds/pack-named{of}'); used = t.lately_used()
print('packs', *[when(f'mira-builds/pack-{n}{of}') for n in ('old', 'new', 'named')], 'elsewhere', when(f'bundles/pack-old{of}'))
print('others', *[when(f'mira-builds/{n}') for n in ('pack-list.json', 'pack-sky-on.tgz', 'pack-lost-000000000-dist.tgz', wrong)], 'whole', when(f'mira-builds/pack-{whole}-dist.tar.gz'))
# One gets four days old between two jobs that are looked at together, and only the first of them names it.
at = (now - 86400) // 7200 * 7200 + 600; lies(packs, f'pack-turns{of}', at + 1800 - 4 * 86400); note.unlink(); os.utime(done / '24.json', (at, at)); use('25', 1, 'x'); os.utime(done / '25.json', (at + 3600, at + 3600)); used = t.lately_used()
print('turns', used.get(f'mira-builds/pack-turns{of}') == at + 3600, when(f'mira-builds/pack-old{of}'))
for p in (b / 'other.sh', b / 'list.json', *packs.glob('pack-*'), *b.glob('pack-*'), done / '24.json', done / '25.json', note): p.unlink()
PY
ok 'a use counts for fourteen days, the later one of two, and all are read again when the notes do not reach so far' '[ "$(grep -v ended "$H/used.txt" | head -4 | tr "\n" " ")" = "first 5 later of two 5 short note 9 dark 3 " ]'
ok 'a list of 5 MB that an ended job names is read: what it names was used, and nothing else' 'grep -q "^large True 3 never$" "$H/used.txt"'
ok 'notes that were made by an older rule are not used' 'grep -q "^old rule never$" "$H/used.txt"'
ok 'and when one is too large even for that, everything may have been used' 'grep -q "^too large 3$" "$H/used.txt"'
ok 'a script that names packs beside the builds by the start of their names keeps those of the last four days, and each that it names in full' 'grep -q "^packs never 1 1 elsewhere 1$" "$H/used.txt"'
ok 'what else lies there it keeps however old it is, and a pack whose commit no ref holds or whose tenth letter is another' 'grep -q "^others 1 1 1 1 whole never$" "$H/used.txt"'
ok 'and a pack that got too old only after that job, though it is looked at together with a later one' 'grep -q "^turns True never$" "$H/used.txt"'
# A result goes a week after its last change, unless somebody keeps it, a waiting job needs it, or it has what nobody can make again.
R="$Q/results"; id() { echo "1220-10000$1-capture-aaaaaaaa$1"; }; LOST=$(G commit-tree 'HEAD^{tree}' -m 'on no branch' < /dev/null)
for n in 1 2 3 4 5 6 7 8; do rm -rf "$H/t"; mkdir -p "$H/t/out"; echo log > "$H/t/log.txt"; [ $n != 7 ] || cp "$B/only.bundle" "$H/t/out/work.dat"; tar -C "$H/t" -czf "$R/$(id $n).tgz" log.txt out; job done "$(id $n)" 'node a.mjs'; done
sed -i '' "s/$C/$LOST/" "$Q/done/$(id 6).json"; mv "$R/$(id 1).tgz" "$R/$(id 1).no-pictures.tar.gz"; echo last > "$R/$(id 1).txt"; mv "$R/$(id 5).tgz" "$R/$(id 5).backup.tgz"; rm "$Q/done/$(id 8).json"; ls "$R" > "$H/before.txt"
queue keep --by thread-one "$(id 2)" -- why > /dev/null; job waiting 3 "tar -xzf ~/mira-queue/results/$(id 3).tgz"; sleep 5; touch "$R/$(id 4).tgz"
opened() { python3 -I -c 'import json, sys, time; n = time.time(); print(json.dumps([[n - float(sys.argv[1]), n - float(sys.argv[2])]]))' "$@" 2>/dev/null | grep '^\[' > "$Q/open.json"; }
week() { NEXUS_TIDY_RESULTS_S=4 tidy "$@"; }
opened 900 800; week > "$H/week0.txt"; ok 'no result goes for a week in which the queue stood still' '[ "$(ls "$R")" = "$(cat "$H/before.txt")" ] && grep -q "^removed 0 old results" "$H/week0.txt"'
opened 900 0; touch "$R/$(id 4).tgz"; python3 -I - "$HERE" "$(id 1)" > "$H/week1.txt" 2>&1 <<'PY'
import importlib.util, os, sys
os.environ['NEXUS_TIDY_RESULTS_S'] = '4'
spec = importlib.util.spec_from_file_location('tidy', f'{sys.argv[1]}/nexus-tidy.py'); t = importlib.util.module_from_spec(spec); spec.loader.exec_module(t)
was, here = t.holds_bundle, os.path.expanduser('~/mira-queue/waiting/8.json')
def looked(f):  # a job that needs it comes in while the archives are read
    open(here, 'w').write('{"id": "8", "args": ["a", "b"], "needs": ["%s"]}' % sys.argv[2])
    return was(f)
t.holds_bundle = looked; t.tidy_results(False); os.unlink(here)
PY
ok 'nor one that a new job needs since its archive was read' '[ "$(ls "$R")" = "$(cat "$H/before.txt")" ] && grep -q "^removed 0 old results.*needed by a job.: 2" "$H/week1.txt"'
opened 900 0; touch "$R/$(id 4).tgz"; week > "$H/week.txt"
ok 'a result goes a week after its last change, and its last lines stay' '[ ! -e "$R/$(id 1).no-pictures.tar.gz" ] && [ -e "$R/$(id 1).txt" ] && grep -q "^removed 1 old results" "$H/week.txt"'
ok 'and stays when it is kept, needed or younger' '[ -e "$R/$(id 2).tgz" ] && [ -e "$R/$(id 3).tgz" ] && [ -e "$R/$(id 4).tgz" ]'
ok 'and when it has another name, its commit is on no branch, no job is known, or a bundle of commits is in it' '[ -e "$R/$(id 5).backup.tgz" ] && [ -e "$R/$(id 6).tgz" ] && [ -e "$R/$(id 7).tgz" ] && [ -e "$R/$(id 8).tgz" ] && grep -q "on no branch here.: 2[,}]" "$H/week.txt" && grep -q "a bundle of commits in it.: 1[,}]" "$H/week.txt"'
[ "$F" = 0 ] && echo "SCRATCH TEST PASS $T/$T" || { echo "SCRATCH TEST FAIL $((T - F))/$T"; cat "$H/young.txt" "$H/look.txt" "$H/said.txt" "$H/after.txt" "$H/used.txt" "$H/week0.txt" "$H/week1.txt" "$H/week.txt" "$H/dark.txt" "$H/astray.txt" "$H/disk.txt" "$H/disk-no.txt" "$H/alias.txt" | cut -c1-600; exit 1; }

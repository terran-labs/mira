#!/bin/bash
# moved.sh <nexus-queue.py>: a lane's folder that lies on another disk, with a link at its old place, is still ours to nexus-tidy.py (#1066). On 27
# December 2026 the older lane folders on Nexus moved to a disk of our own. A script there that a waiting job names went unread from then on, and the
# pictures and builds that it needs would have been cleaned away. In a throwaway home folder, with a second folder for the other disk.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" && D="$(mktemp -d)" || exit 1; D="$(cd "$D" && pwd -P)/me"
export HOME="$H" NEXUS_FREE_FOR_TEST="$H/free" NEXUS_TIDY_REST_S=0 NEXUS_TIDY_OWN_S=1 GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t; unset NEXUS_TIDY_S NEXUS_QUEUE_JOB
Q="$H/mira-queue"; O="$H/mira-out"; B="$H/mira-builds"; M="$H/mira"; mkdir -p "$H/mira-runner" "$Q/waiting" "$Q/running" "$Q/results" "$O" "$B" "$D"
tidy() { python3 -I "$HERE/nexus-tidy.py" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
F=0; T=0; ok() { T=$((T + 1)); if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; }
# A capture's folder with its whole archive, seven hours old: it goes unless something names it.
made() {
  mkdir -p "$O/$1"; head -c 9000 /dev/urandom > "$O/$1/a.png"; echo log > "$H/log.txt"; tar -C "$O" -czf "$Q/results/$1.tgz" -s "#^$1#out#" "$1"
  echo "NEXUS CAPTURE DONE abc rc=0 wall=1s checkout=fresh out=$O/$1" > "$Q/results/$1.txt"; find "$O/$1" "$Q/results/$1.tgz" -exec touch -t "$(date -v-7H +%Y%m%d%H%M)" {} +
}
mkdir "$H/bundles"; echo packed > "$H/bundles/x-dist.tgz"; python3 -I "$NEW" keep --by thread-one bundles/x-dist.tgz -- 'without a list of what is kept nothing goes' > /dev/null 2>&1
for n in nobody by-home by-disk by-cd by-star by-var by-inner by-first by-second; do made "$n"; done
# The moved folder, as steward-move-in leaves it: the real one there, a link here, and links the other way for what stayed here.
mkdir -p "$D/lane/lists" "$D/lane/kit/try"; ln -s "$D/lane" "$H/lane"; ln -s "$O" "$D/mira-out"; ln -s /usr/share "$H/not-ours"
echo 'ls ~/mira-out/by-home' > "$D/lane/home.sh"; echo 'ls ~/mira-out/by-disk' > "$D/lane/disk.sh"; echo 'bash inner.sh; ls ~/mira-out/by-cd' > "$D/lane/cd.sh"; echo 'ls ~/mira-out/by-inner' > "$D/lane/inner.sh"
echo '["by-star"]' > "$D/lane/lists/star-1.json"; echo '["by-var"]' > "$D/lane/lists/var-1.json"
job() { echo "{\"id\": \"$1\", \"args\": [\"abc\", \"p$1\", \"--\", \"$2\"]}" > "$Q/waiting/$1.json"; }
job 1 'bash ~/lane/home.sh'; job 2 "bash $D/lane/disk.sh"; job 3 'cd ~/lane && bash cd.sh'; job 4 "node a.mjs $D/lane/lists/star-*.json"; job 5 "L=$D/lane/lists; cat \$L/var-1.json"
# One script called from two folders, and each of them has another list for it.
for n in first second; do mkdir "$D/lane/$n"; echo "by-$n" > "$D/lane/$n/names.txt"; done; echo 'for n in $(cat names.txt); do ls ~/mira-out/shots/$n; done; cat names.txt' > "$H/walk.sh"; echo 'cd ~/lane/second && bash ~/walk.sh' > "$H/other.sh"
job 6 'bash ~/other.sh; cd ~/lane/first && bash ~/walk.sh'
tidy > "$H/out.txt"
ok 'only what is ours counts as moved: not a link to a folder of the system' '[ "$(python3 -I -c "import runpy, sys; print(*runpy.run_path(sys.argv[1])[\"moved\"]())" "$HERE/nexus-tidy.py" 2>/dev/null | tail -1)" = "$D/lane" ]'
ok 'a folder that nobody names goes' '[ ! -e "$O/nobody" ] && grep -q "^removed 1 folders" "$H/out.txt"'
ok 'what a script in the moved folder names stays, by its old path' '[ -e "$O/by-home" ]'
ok 'and by its path on the other disk' '[ -e "$O/by-disk" ]'
ok 'and after a cd into it, also behind a second script' '[ -e "$O/by-cd" ] && [ -e "$O/by-inner" ]'
ok 'and in the list that a script finds in the folder it is called from, for each of two callers' '[ -e "$O/by-first" ] && [ -e "$O/by-second" ]'
ok 'and in lists there, by a star and by a variable' '[ -e "$O/by-star" ] && [ -e "$O/by-var" ]'
rm "$Q"/waiting/*.json; for n in by-home by-disk by-cd by-star by-var by-inner by-first by-second; do find "$O/$n" -exec touch -t "$(date -v-7H +%Y%m%d%H%M)" {} +; done; tidy > "$H/out.txt"
ok 'and goes when the jobs have gone' 'grep -q "^removed 8 folders" "$H/out.txt"'
# Builds: one from which a checkout in the moved folder borrows its packages stays, and one that nobody uses goes.
git init -q "$M"; commit() { git -C "$M" commit -q --allow-empty -m "$1" && git -C "$M" rev-parse HEAD; }
built() { local b="$B/${1:0:9}"; mkdir -p "$b/dist" "$b/node_modules"; echo "$1" > "$b/dist/build.json"; touch -t "$(date -v-13H +%Y%m%d%H%M)" "$b/dist/build.json" "$b"; }
A=$(commit ledger); git -C "$M" checkout -q -b release/beta-1; mkdir "$M/release-notes"; { echo "1 $A"; for n in $(seq 30); do echo "$n" | shasum | cut -c1-40; done; } > "$M/release-notes/betas.tsv"; echo "1 $(echo live | shasum | cut -c1-40)" > "$M/release-notes/history.tsv"
git -C "$M" add -A; commit released > /dev/null; git -C "$M" checkout -q -b work; PLAIN=$(commit plain); LENT=$(commit lent); OLD_COPY=$(commit copy); for c in "$PLAIN" "$LENT" "$OLD_COPY"; do built "$c"; done
ln -s "$B/${LENT:0:9}/node_modules" "$D/lane/kit/try/node_modules"; mkdir -p "$D/.not-moved-yet/other"; ln -s "$B/${OLD_COPY:0:9}/node_modules" "$D/.not-moved-yet/other/node_modules"
mkdir "$H/closed"; for shut in "$D/lane/kit" "$H/closed"; do
  chmod 000 "$shut"; tidy > "$H/b-shut.txt"; chmod 700 "$shut"
  ok "none goes while a folder cannot be searched for links, and the log names it: $(basename "$shut")" '[ "$(ls "$B" | wc -l)" -eq 3 ] && grep -q "^builds: .*$(basename "$shut").*Permission denied" "$H/b-shut.txt"'
done
# The same words from `find`, and only the number at its end says whether it went on after them: a folder that has just gone is no reason to stop.
mkdir "$H/bin"; printf '#!/bin/bash\n/usr/bin/find "$@"; echo "find: $HOME/.tmp/browser: No such file or directory" >&2; exit "$FIND_ENDS"\n' > "$H/bin/find"; chmod 700 "$H/bin/find"
FIND_ENDS=2 PATH="$H/bin:$PATH" tidy > "$H/b-cut.txt"; ok 'nor when the search was cut off, whatever it had said before' '[ "$(ls "$B" | wc -l)" -eq 3 ] && grep -q "^builds: .*find ended with 2" "$H/b-cut.txt"'
FIND_ENDS=1 PATH="$H/bin:$PATH" tidy > "$H/b.txt"
ok 'a build that a checkout in the moved folder borrows from stays' '[ -e "$B/${LENT:0:9}/dist/build.json" ]'
ok 'one that nobody uses goes, also when an outdated copy on the other disk still points at it' '[ ! -e "$B/${PLAIN:0:9}" ] && [ ! -e "$B/${OLD_COPY:0:9}" ] && grep -q "^removed 2 builds" "$H/b.txt"'
[ "$F" = 0 ] && echo "MOVED TEST PASS $T/$T" || { echo "MOVED TEST FAIL $((T - F))/$T"; cat "$H/out.txt" "$H/b.txt"; exit 1; }

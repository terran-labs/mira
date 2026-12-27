#!/bin/bash
# hold.sh <nexus-queue.py>: at night a cost run holds the line although the load is above the cores, because much of that load
# is our own: for so long, once an hour, and never against the release operator. And a release cuts off what runs alone. In a
# throwaway home folder with stand-in scripts; the load is what the file `load` says, 9999 or 5.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export NEXUS_FAST_SLOTS=0 NEXUS_BUSY_LIMIT=1000 NEXUS_NIGHT=0-30 HOME="$H" PATH="$H/bin:$PATH"
mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting"
# Every job is of branch b, whose tip is the second of two commits.
G() { git -C "$H/mira" -c user.name=t -c user.email=t@t "$@"; }
git init -q "$H/mira"; G commit -q --allow-empty -m a; OLD=$(G rev-parse HEAD); G commit -q --allow-empty -m b; G update-ref refs/remotes/origin/b HEAD
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
# How long a stand-in takes, its name says: h-long 14 seconds, any other h- 5, the rest 1.
for s in suite capture run; do printf '#!/bin/bash\ncase "$2" in h-long) sleep 14;; h-*) sleep 5;; *) sleep 1;; esac; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > "$H/mira-runner/nexus-$s.sh"; done
printf '#!/bin/bash\necho "[alone 00:00:00] nothing else of ours is running, load 5.0"; sleep 1; echo "NEXUS COST rc=0 out=/none"\n' > "$H/mira-runner/nexus-cost.sh"
N=$(date +%s); D="$H/mira-queue/done"; W="$H/mira-queue/waiting"; echo operator-thread > "$H/mira-queue/operator"
# J <id> <type> <minutes ago> <limit> <command> [<more of the record>]
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"$1\",\"--limit\",\"$4\",\"--\",\"$5\"],\"added\":$((N - $3 * 60))${6:+,$6}}" > "$W/.$1"; mv "$W/.$1" "$W/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
gone() { local n=0; until [ -e "$D/$1.json" ] || [ $n -gt 80 ]; do sleep 0.5; n=$((n + 1)); done; }
# anew: until a hold has begun since WAS was taken, which it then takes again. The worker touches `held` when one begins.
when() { stat -f %m "$H/mira-queue/held" 2>/dev/null; }
anew() { local n=0; until [ "$(when)" != "$WAS" ] || [ $n -gt 80 ]; do sleep 0.5; n=$((n + 1)); done; WAS=$(when); }
# meanwhile <id> <word>: the word is written into that record once, when the worker looks up a branch, just before it starts a job.
meanwhile() { cat > "$H/bin/git" <<S
#!/bin/bash
if [ "\$3" = for-each-ref ] && [ -e "$W/$1.json" ] && ! [ -e "$H/told" ]; then
  sed 's/"id"/"$2": true,"id"/' "$W/$1.json" > "$H/new" && mv "$H/new" "$W/$1.json" && touch "$H/told"
fi
exec /usr/bin/git "\$@"
S
chmod +x "$H/bin/git"; }
# Holding the line. Two of our captures run when a cost run comes, and the load, 9999, falls to 5 when they have ended:
# it was ours. Then nothing starts before the cost run, in the fast lane neither, but what the release operator sends.
export NEXUS_LOAD_LIMIT=100000 NEXUS_ASIDE_RETRY_S=1 NEXUS_LOAD_FOR_TEST="$H/load"; echo 9999 > "$H/load"; rm -f "$H/mira-queue/held"
R="$H/mira-queue/running"; begun() { local n=0; until [ -e "$R/$1.json" ] || [ -e "$D/$1.json" ] || [ $n -gt 80 ]; do sleep 0.2; n=$((n + 1)); done; }
J h-one capture 9 600 'node a.mjs'; J h-two capture 8 600 'node b.mjs'
( begun h-two; J q-cost cost 1 900 x; J q-line capture 300 600 'node c.mjs' '"next":true'; J q-fast run 7 60 'true'; J q-op capture 1 600 'node d.mjs' '"by":"operator-thread"'; J q-suite suite 1 600 x '"branch":"release/beta-1"'
  n=0; until Q list > "$H/hold.txt"; grep -q 'runs alone' "$H/hold.txt" || [ $n -gt 40 ]; do sleep 0.2; n=$((n + 1)); done; gone h-one; gone h-two; gone q-op; gone q-suite; echo 5 > "$H/load"; gone q-cost; gone q-line; gone q-fast; Q drain ) > /dev/null &
NEXUS_FAST_SLOTS=1 Q work --hours 0.03 --memory 40 > "$H/hold.log"; wait; tail -2 "$H/mira-queue/results/q-cost.txt" > "$H/q-said.txt"; rm -f "$D"/[hq]-*.json
# The load stays although our box is empty: it belongs to others. The line goes on, and no second hold comes within the
# hour, for the next cost run neither, nor from a new worker. With an hour of six seconds a second one comes.
echo 9999 > "$H/load"; rm -f "$H/mira-queue/held"; J r-cost cost 9 900 x; J r-next cost 8 900 x; J r-line capture 7 600 'node c.mjs'
( gone r-line; sleep 3; Q drain ) > /dev/null &
NEXUS_HOLD_EMPTY_S=2 Q work --hours 0.03 --memory 40 > "$H/others.log"; wait
J r-more capture 6 600 'node d.mjs'; ( gone r-more; sleep 1; Q drain ) > /dev/null &
Q work --hours 0.03 --memory 40 > "$H/again.log"; wait
WAS=$(when); ( anew; anew; echo 5 > "$H/load"; gone r-cost; gone r-next; Q drain ) > /dev/null 2>&1 &
NEXUS_HOLD_EMPTY_S=1 NEXUS_HOLD_EVERY_S=6 Q work --hours 0.03 --memory 40 > "$H/hourly.log"; wait; rm -f "$D"/r-*.json
# One of ours takes longer than a hold may last: the line goes on, also when the load has come down and is no reason any more.
for l in 9999 5; do
  echo $l > "$H/load"; rm -f "$H/mira-queue/held"; J h-long capture 9 600 'node a.mjs'
  ( begun h-long; J t-cost cost 8 900 x; J t-line capture 7 600 'node c.mjs'; gone t-line; cp "$R/h-long.json" "$H/t-long-$l.txt"; Q drop t-cost; gone h-long; Q drain ) > /dev/null 2>&1 &
  NEXUS_HOLD_S=2 Q work --hours 0.03 --memory 40 > "$H/long-$l.log"; wait; rm -f "$D"/[ht]-*.json
done
# One that is dropped holds nothing any more, and one on a commit that is no longer a tip never begins to.
echo 9999 > "$H/load"
rm -f "$H/mira-queue/held"; J u-cost cost 8 900 x; J u-line capture 7 600 'node c.mjs'; WAS=; ( anew; ls "$W" > "$H/u-held.txt"; Q drop u-cost; gone u-line; Q drain ) > /dev/null 2>&1 &
Q work --hours 0.03 --memory 40 > "$H/dropped.log"; wait; rm -f "$D"/u-*.json
rm -f "$H/mira-queue/held"; J y-stale capture 9 600 'node a.mjs' "\"alone\":true,\"args\":[\"$OLD\",\"y-stale\",\"--limit\",\"600\",\"--\",\"node a.mjs\"]"; J y-line capture 7 600 'node c.mjs'; ( gone y-line; Q drain ) > /dev/null 2>&1 &
Q work --hours 0.03 --memory 40 > "$H/stale.log"; wait; cp "$D/y-stale.json" "$H/y-stale.txt"; rm -f "$D"/y-*.json
# A release cuts one off that was added with --alone, and its line says so. One that gets --alone while it is being started
# beside another waits for the box.
echo 5 > "$H/load"; J h-cut capture 9 600 'node a.mjs' '"alone":true'; ( begun h-cut; sleep 1; J v-release capture 1 600 'node b.mjs' '"first":true'; gone h-cut; Q drain ) > /dev/null &
Q work --hours 0.03 --memory 40 > "$H/cut.log"; wait; tail -2 "$H/mira-queue/results/h-cut.txt" > "$H/cut.txt"; rm -f "$D"/[hv]-*.json
J h-beside capture 9 600 'node a.mjs'; J w-late capture 8 600 'node b.mjs'; meanwhile w-late alone; ( gone w-late; Q drain ) > /dev/null &
Q work --hours 0.03 --memory 40 > "$H/beside.log"; wait; rm -f "$D"/[hw]-*.json "$H/bin/git"
for f in hold others again hourly long-9999 long-5 dropped stale cut beside; do echo "== $f"; cut -c1-170 "$H/$f.log"; done
python3 -I - "$H" <<'PY'
import re, sys
from pathlib import Path
h = Path(sys.argv[1])
t = lambda f: (h / f).read_text() if (h / f).exists() else ''
started = lambda f: re.findall(r'\] (\S+) \S* ?started', t(f))
told = lambda f, word: len(re.findall(word, t(f)))
checks = {
    'at night a cost run holds the line while the load is ours: nothing but a release and the operator\'s starts before it, in the fast lane neither': started('hold.log')[:2] == ['h-one', 'h-two'] and sorted(started('hold.log')[2:4]) == ['q-op', 'q-suite'] and started('hold.log')[4:5] == ['q-cost'] and sorted(started('hold.log')[5:]) == ['q-fast', 'q-line'],
    'and it is a measurement, for which nobody stood aside': bool(re.search(r'COST LOAD before=5\.0 after=5\.0 cores=\d+ aside=0min: measured', t('q-said.txt'))),
    'the list says who the line is held for': bool(re.search(r'held since \S+ for q-cost, which runs alone: nothing else starts, and \d running finish', t('hold.txt'))),
    'a load that stays when our box is empty is not ours: the line goes on, and the log says so': bool(re.search(r'r-cost held the line for 0 minutes: load 9999, 0 of ours still running', t('others.log'))) and started('others.log') == ['r-line'],
    'one hold an hour for all of them together, also with a new worker': told('others.log', 'holds the line') == 1 and told('again.log', 'holds the line') == 0 and started('again.log') == ['r-more'] and bool(re.search('r-next stands aside', t('others.log'))),
    'and the next one after it': told('hourly.log', 'holds the line') >= 2 and sorted(started('hourly.log')) == ['r-cost', 'r-next'],
    **{f'a hold ends by itself when one of ours takes longer, at a load of {l}': bool(re.search(rf't-cost held the line for 0 minutes: load {l}, 1 of ours still running', t(f'long-{l}.log'))) and 'h-long' in t(f't-long-{l}.txt') and started(f'long-{l}.log')[:2] == ['h-long', 't-line'] for l in (9999, 5)},
    'and at once when its job is dropped': 'u-line' in t('u-held.txt') and started('dropped.log') == ['u-line'],
    'one on a commit that is no longer the tip is skipped and never holds the line': 'stale' in t('y-stale.txt') and told('stale.log', 'holds the line') == 0 and started('stale.log') == ['y-line'],
    'a release cuts off one that runs alone, whose line says so': started('cut.log') == ['h-cut', 'v-release', 'h-cut'] and bool(re.search(r'ALONE LOAD before=5\.0 after=5\.0 cores=\d+ aside=0min cut=1: measured', t('cut.txt'))),
    'one that gets --alone while it is being started waits until the box is empty': re.findall(r'\] (\S+) (?:\S+ )?(started|ended)', t('beside.log')) == [('h-beside', 'started'), ('h-beside', 'ended'), ('w-late', 'started'), ('w-late', 'ended')],
}
bad = [k for k, v in checks.items() if not v]
for k, v in checks.items():
    print('ok  ' if v else 'FAIL', k)
print(f"HOLD TEST {'PASS' if not bad else 'FAIL'} {len(checks) - len(bad)}/{len(checks)}")
sys.exit(bool(bad))
PY
RC=$?
export HOME="$REAL_HOME"
[ $RC = 0 ] && rm -rf "$H"
exit $RC

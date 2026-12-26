# The six older tests and `past`, which only print. Each has its folder in TOP, and what it has to say stands here: a test that says less, prints an error or
# does not run fails. `refuse` reads our real clone and Node, so it counts on Nexus only.
. "$(dirname "$0")/own-folder.sh"; HERE="$(cd "$(dirname "$0")" && pwd)"
export NEXUS_FAST_SLOTS=0 NEXUS_NIGHT=off NEW=$1 TOP=$(mktemp -d) NEXUS_LOAD_FOR_TEST=5 NEXUS_BUSY_LIMIT=1000; T=0; F=0
SIX='v2 orphan order held past quiet'; [ -d "$HOME/mira/.git" ] && [ -d "$HOME/toolchains" ] && SIX="$SIX refuse" || echo 'refuse is left out: no clone and toolchains here'
for t in $SIX; do GIT_COMMITTER_NAME=$t bash "$HERE/$t.sh" > "$TOP/$t.out" 2>&1 & done; wait
says() { T=$((T + 1)); grep -qE "$2" "$TOP/$1.out" || { F=$((F + 1)); echo "FAIL $1 does not say: $2"; }; }
for t in $SIX; do T=$((T + 1)); E="$(grep -hE 'Error|Traceback|Read-only|No such file|command not found' "$TOP/$t.out" | head -3)"; [ -z "$E" ] || { F=$((F + 1)); echo "FAIL $t prints an error: $E"; }; done
says v2 'the same job is waiting already'; says v2 'suite-[0-9a-f]+ ended rc=replaced'; says v2 'capture-[0-9a-f]+ ended rc=stale'; says v2 'old1 ended rc=0'; says v2 'old2 ended rc=0'
says v2 'waiting +old1 +1\. release '; says v2 'cost-[0-9a-f]+ +4\. release, alone'; says v2 '^0 waiting'
says orphan 'done-suite ended rc=0'; says orphan 'done-capture ended rc=3'; says orphan 'cut-twice ended rc=interrupted'; says orphan ' cut was cut off with its worker and waits again'; says orphan '^running +alive( |$)'
n=0; for j in 'release-1 +1\. release' 'cost-1 +2\. release, alone' 'near-2 +3\. next, marked' 'cost-60 +4\. to accept, alone' 'later-35 +5\. to accept' 'accepted-20 +6\. to accept' 'later-45 +7\. in turn' 'accepted-10 +8\. to accept' 'later-5 +9\. in turn'; do says order "^waiting +$j"; done
for j in first-capture old-suite young-capture young-run run-b run-c; do says held " $j ended rc=0"; done
T=$((T + 1)); ! grep -E 'started.* beside [1-9]' "$TOP/held.out" || { F=$((F + 1)); echo 'FAIL held starts a job beside another although the cores are busy'; }
says past '^at most 2 runs together'; says past '^runs before the suite: 3'; says past '^the young capture waited for the suite'
says quiet 'cost-1 was cut off for beta-suite and waits again'; for j in old-suite beta-suite cost-1 cost-2; do says quiet " $j ended rc=0"; done; says quiet '^no quiet time is set, and none can be'
[ "${SIX%refuse}" = "$SIX" ] || { says refuse '^suite with extra: rc=1'; says refuse '^suite: rc=0'; says refuse '^0$'; says refuse '^good: rc=0'; }
[ "$F" = 0 ] && echo "ALL TEST PASS $T/$T" || { echo "ALL TEST FAIL $((T - F))/$T"; for t in $SIX; do echo "== $t"; cut -c1-200 "$TOP/$t.out"; done; exit 1; }

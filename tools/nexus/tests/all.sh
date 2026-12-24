export NEW=$1 TOP=$(mktemp -d) NEXUS_LOAD_FOR_TEST=5 NEXUS_BUSY_LIMIT=1000; for t in v2 orphan order held refuse quiet; do bash $(dirname $0)/$t.sh > $TOP/$t.out 2>&1 & done; wait
grep -hE 'Error|Traceback' $TOP/*.out; for t in v2 orphan order held refuse quiet; do echo "== $t"; grep -E 'started|ended|waits again|open again|quiet|waiting|rc=|parse|capture|^[01]$' $TOP/$t.out | cut -c1-110; done

#!/bin/bash
# fetch.sh <nexus-queue.py>: nexus-fetch.sh tries a failed fetch once more, prints each ref read back from the
# repository, and fails when the fetch fails twice. In a throwaway home folder, with a stand-in git that fails
# the first fetches it is told to and hands everything else to the real one.
. "$(dirname "$0")/own-folder.sh"
SRC="$(cd "$(dirname "$1")" && pwd)"; H="$(mktemp -d)"; REAL_HOME="$HOME"; REAL_GIT="$(command -v git)"
export HOME="$H" GIT_CONFIG_GLOBAL=/dev/null; mkdir -p "$H/bin"
git init -q "$H/src"; git -C "$H/src" -c user.name=t -c user.email=t@t commit -q --allow-empty -m one
git -C "$H/src" branch work; git -C "$H/src" bundle create -q "$H/one.bundle" work
git init -q --bare "$H/mira"
printf '#!/bin/bash\nif [[ " $* " == *" fetch "* ]] && [ "$(cat "%s/fail" 2>/dev/null || echo 0)" -gt 0 ]; then echo $(( $(cat "%s/fail") - 1 )) > "%s/fail"; echo "fatal: bad object worktrees/x/HEAD" >&2; exit 128; fi\nexec "%s" "$@"\n' "$H" "$H" "$H" "$REAL_GIT" > "$H/bin/git"; chmod +x "$H/bin/git"
export PATH="$H/bin:$PATH"
WANT="$(git -C "$H/src" rev-parse HEAD)"
echo 1 > "$H/fail"; OUT1="$(bash "$SRC/nexus-fetch.sh" "$H/one.bundle" 2>"$H/err1")"; RC1=$?
echo 2 > "$H/fail"; OUT2="$(bash "$SRC/nexus-fetch.sh" "$H/one.bundle" 2>"$H/err2")"; RC2=$?
ok=0; n=0
check() { n=$((n + 1)); if [ "$2" = yes ]; then ok=$((ok + 1)); echo "ok   $1"; else echo "FAIL $1"; fi; }
check 'a fetch that fails once is tried again and passes' "$([ $RC1 = 0 ] && grep -q 'trying once more' "$H/err1" && echo yes)"
check 'it prints the ref with the hash the repository now has' "$(echo "$OUT1" | grep -q "^$WANT " && echo yes)"
check 'a fetch that fails twice fails, and says so' "$([ $RC2 = 1 ] && grep -q 'NEXUS FETCH FAILED twice' "$H/err2" && [ -z "$OUT2" ] && echo yes)"
echo "FETCH TEST $([ $ok = $n ] && echo PASS || echo FAIL) $ok/$n"
export HOME="$REAL_HOME"
[ $ok = $n ]

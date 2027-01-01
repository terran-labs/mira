#!/bin/bash
# install-runner.sh <commit>: install tools/nexus/ of that commit as ~/mira-runner on Nexus.
# The commit must already be on Nexus (nexus-fetch.sh). Files are replaced one by one with a rename,
# so a job reading an old script keeps its own copy. A running worker keeps the code it started
# with: drain it and start a new one afterwards.
set -eu
[ $# -eq 1 ] || { sed -n 2,5p "$0"; exit 2; }
SHA="$(git -C "$HOME/mira" rev-parse -q --verify "$1^{commit}")" || { echo "$1 is not on Nexus: ship and fetch it first"; exit 2; }
git -C "$HOME/mira" cat-file -e "$SHA:tools/nexus/nexus-queue.py" 2>/dev/null || { echo "$SHA has no tools/nexus/: it predates the tracked runner"; exit 2; }
mkdir -p "$HOME/mira-runner"
D="$(mktemp -d "$HOME/mira-runner/.new.XXXX")"
git -C "$HOME/mira" archive "$SHA" tools/nexus | tar -x -C "$D"
python3 -I -m py_compile "$D/tools/nexus/nexus-queue.py" "$D/tools/nexus/nexus-alone.py" "$D/tools/nexus/nexus-away.py" "$D/tools/nexus/nexus-tidy.py" "$D/tools/nexus/nexus_keep.py" "$D/tools/nexus/nexus_short.py" "$D/tools/nexus/nexus_space.py" "$D/tools/nexus/heavy.py"
for f in "$D"/tools/nexus/*; do
  [ -f "$f" ] || continue # tests stay in the repository
  case "$(basename "$f")" in *.sh|nexus-chrome-exec) chmod 700 "$f" ;; *) chmod 600 "$f" ;; esac
  mv -f "$f" "$HOME/mira-runner/$(basename "$f")"
done
rm -rf "$D/tools"
rmdir "$D"
set +eu # the library is written for scripts without these
. "$HOME/mira-runner/nexus-lib.sh" 2>/dev/null || true
for s in "$HOME"/mira-nm/*/; do [ -d "$s" ] && node "$HOME/mira-runner/nexus-chrome.mjs" "${s%/}"; done
# After the repair above: a kept checkout older than this file has the packages from before it and is thrown away (nexus-lib.sh).
echo "$SHA" > "$HOME/mira-runner/INSTALLED"
echo "installed tools/nexus/ of $SHA as ~/mira-runner"

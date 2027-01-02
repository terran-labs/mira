# Shared by nexus-suite.sh and nexus-capture.sh. Keep scratch on the configured temporary disk; everything else lives in our home folder.
# A job works with the real path of that folder, also when the folder is a link to another disk. Node knows a script by its real path. So
# one that asks whether it was started itself (`process.argv[1]`, as thirty of our tools do) does nothing when it is called through a link,
# and ends with 0 as if all were well.
real="$(cd "$HOME" && pwd -P)" && export HOME="$real"
NODE_HOME="$HOME/toolchains/node-v24.18.0-darwin-arm64"
[ -d "$NODE_HOME" ] || NODE_HOME="$HOME/.nvm/versions/node/v24.18.0"  # another Mac that lends a hand (nexus-away.py)
RUNNER="$HOME/mira-runner"
# Nested tools must not contend for the lane their parent already holds.
if [ -n "${NEXUS_INNER:-}" ]; then unset MIRA_HEAVY_ROOT; fi
export MIRA_HEAVY_ROOT="${NEXUS_JOB_HEAVY_ROOT:-${MIRA_HEAVY_ROOT:-$HOME/mira-locks/heavy}}"
unset NEXUS_JOB_HEAVY_ROOT MIRA_HEAVY_SLOTS MIRA_HEAVY_LANE MIRA_HEAVY_TIMEOUT_S NEXUS_INNER NEXUS_NESTED
export PATH="$NODE_HOME/bin:$HOME/toolchains/ffmpeg/bin:/usr/bin:/bin:/usr/sbin:/sbin" NO_COLOR=1
export FFMPEG="$HOME/toolchains/ffmpeg/bin/ffmpeg"
[ -x "$FFMPEG" ] || { FFMPEG=/opt/homebrew/bin/ffmpeg; PATH="$PATH:/opt/homebrew/bin"; }  # that other Mac's own
# The box is shared: Vitest gets eight workers only when that many cores were idle over the last five seconds.
# Never fewer than four: a suite keeps this number to its end, and one that began with two in a short spike held
# its slot for 17 minutes. Our jobs run at low priority, so other people's work goes first either way.
FREE="$(iostat -n 0 -c 2 -w 5 | awk -v n="$(sysctl -n hw.ncpu)" 'END { printf "%d", $3 / 100 * n }')"
WORKERS=4; [ "$FREE" -lt 8 ] || WORKERS=8
[ -z "${NEXUS_FAST:-}" ] || WORKERS=4  # the fast lane starts beside a busy box, so it never takes more
export VITEST_MAX_WORKERS=$WORKERS VITEST_MAX_THREADS=$WORKERS VITEST_MAX_FORKS=$WORKERS
ulimit -n 10240
TREES="$HOME/mira-wt.noindex" # a name Spotlight leaves alone
# Keep build, install and suite logs with the job scratch. The queue stores durable receipts separately.
export TMPDIR="${MIRA_TMP_DIR:-${TMPDIR:-/tmp}}"
NEXUS_LOGS="$TMPDIR/mira-logs"
mkdir -p "$TREES" "$HOME/mira-nm" "$NEXUS_LOGS" "$HOME/mira-out" || exit 2
# These two may each be a link to our own disk, and a checkout or a tool of ours has to be called by its real path as well.
TREES="$(cd "$TREES" && pwd -P)" || { echo "no folder for checkouts" >&2; exit 2; }
real="$(cd "$RUNNER" 2>/dev/null && pwd -P)" && RUNNER="$real"
KEPT="$TREES/kept"

say() { echo "[nexus $(date '+%H:%M:%S')] $*"; }
die() { say "ERROR: $*"; exit 2; }

# killtree <pid>: a process we started and its descendants, by recorded PID only.
killtree() { local c; for c in $(pgrep -P "$1" 2>/dev/null); do killtree "$c"; done; kill "$1" 2>/dev/null || true; }
# endtree <pid>: the same, and KILL for whichever of them still runs END_WAITS_S later, with what it started since it was asked. A
# capture that ignored the first stood still for half an hour after its five minutes on 25 December 2026. A process is known by its
# number and the moment it began, so a number that has gone to somebody else's process meanwhile is left alone. For <pid> itself this
# shell is asked, not the number: a server that died hours ago is no running child any more, whoever has its number now.
running_child() { jobs -rp | grep -qx "$1"; }
born() { echo $(ps -o lstart= -p "$1" 2>/dev/null); }  # without quotes: one space between its words
tree_of() { local c at; at="$(born "$1")"; [ -z "$at" ] || echo "$1 $at"; for c in $(pgrep -P "$1" 2>/dev/null); do tree_of "$c"; done; }
still() { local p at; while read -r p at; do [ -n "$p" ] && [ "$(born "$p")" = "$at" ] && echo "$p"; done <<< "$1"; return 0; }
endtree() {
  running_child "$1" || return 0
  local all left p end; all="$(tree_of "$1")"; end=$((SECONDS + ${END_WAITS_S:-10})); killtree "$1"
  while left="$(still "$all")"; { [ -n "$left" ] || running_child "$1"; } && [ "$SECONDS" -lt "$end" ]; do sleep 1; done
  ! running_child "$1" || left="$1 $left"
  [ -n "$left" ] || return 0
  left="$(for p in $left; do echo "$p"; tree_of "$p" | cut -d' ' -f1; done | awk '!seen[$0]++')"
  say "did not stop when asked, ended for certain: $(echo $left)"; kill -9 $left 2>/dev/null || true
}

# deadline <seconds>: tells what starts from here on when it will be stopped, in epoch seconds, as MIRA_HEAVY_DEADLINE. Whatever
# can stop a job lowers it and nothing raises it, so a production tier sees the limit that will really meet it (#1103).
deadline() { local at=$(($(date +%s) + ${1%.*})) had="${MIRA_HEAVY_DEADLINE:-}"; had="${had%.*}"; [ -n "$had" ] && [ "$had" -lt "$at" ] || export MIRA_HEAVY_DEADLINE="$at"; }
# limit <seconds> <command...>: 124 if it had to be stopped. The & starts the one program beside this clock. nexus-queue.py does
# not read this file when it looks for runs that start several, so nothing else in here may run programs side by side.
limit() {
  local max="$1" pid end; shift
  "$@" & pid=$!; end=$((SECONDS + max))
  while kill -0 "$pid" 2>/dev/null; do
    [ "$SECONDS" -lt "$end" ] || { say "stopped after $max s: $*"; endtree "$pid"; wait "$pid" 2>/dev/null; return 124; }
    sleep 1
  done
  wait "$pid"
}

# A job's checkout is kept for a later job instead of being deleted (#1066). Deleting one is 5,300 files and 11,300 of
# packages, 48 million files a day on 24 December 2026, and macOS reports each to a service that had stopped keeping up.
# Moving a kept one to another commit touches the files that differ. The queue decides who may (NEXUS_KEEP=1): never the
# release operator's jobs or one marked `first`, and nothing on another Mac. A job marks its end with ENDED=1; one that was
# stopped leaves nothing to keep. Whoever takes a kept checkout looks first, and throws it away when anything is odd.
export NEXUS_CHECKOUT=fresh  # or reused: nexus-result.py writes it down, and a release reads only a suite that says fresh
WT=""; ENDED=""; KEEP_MOST=7
remove_tree() { git -C "$HOME/mira" worktree remove --force "$1" 2>/dev/null || say "could not remove $1"; rm -f "$KEPT/$(basename "$1").stamp"; }
# What tools keep for themselves among the packages. No job's checkout begins with any of it, fresh or used. The store had
# 4,183 such files on 24 December 2026, of 10,376 in all, from checkouts elsewhere that link to it. Vitest names an entry
# after the folder it ran in, among other things, so no job could ever have read one: each copied and deleted them for nothing.
CACHES=".vite .vite-temp .vitest-cache .cache"
packages() { (cd "$1/node_modules" 2>/dev/null && ls -A | grep -vxF "$(printf '%s\n' $CACHES)" | cksum); }  # the names at the top, to notice one that is gone

drop_tree() {
  [ -n "$WT" ] || return 0
  cd "$HOME"
  if [ -n "$ENDED" ] && [ -f "$KEPT/$(basename "$WT").stamp" ] && [ "$(ls "$KEPT" | grep -c '\.ready$')" -lt "$KEEP_MOST" ]; then
    local c; for c in $CACHES; do rm -rf "$WT/node_modules/$c"; done
    # Off any branch the job went to, which git would refuse to every other job for as long as this one is kept.
    if git -C "$WT" reset -q --hard && git -C "$WT" checkout -q --detach && git -C "$WT" clean -ffdxq -e /node_modules; then
      # Written beside its place and then moved, so nobody reads half of it.
      echo "$WT" > "$KEPT/.$$" && mv "$KEPT/.$$" "$KEPT/$LOCK.$(basename "$WT").ready" && return 0
    fi
  fi
  remove_tree "$WT"
}

# odd <checkout> <its packages' store>: says what an earlier job left in a kept checkout, or nothing.
odd() {
  local dir="$1" found stamp; stamp="$KEPT/$(basename "$1").stamp"
  [ -d "$dir/node_modules" ] && [ -f "$stamp" ] || { echo "it is not whole"; return; }
  # An install of the runner may repair the packages in their store (nexus-chrome.mjs), and somebody may install them again.
  found="$(find "$RUNNER/INSTALLED" "$2/node_modules" -maxdepth 0 -newer "$stamp" 2>/dev/null | head -1)"
  [ -z "$found" ] || { echo "it is older than $found"; return; }
  found="$(find "$dir/node_modules" -mindepth 1 -cnewer "$stamp" -print 2>&1 | head -1)"
  [ -z "$found" ] || { echo "its packages have changed: ${found#"$dir"/}"; return; }
  [ "$(packages "$dir")" = "$(packages "$2")" ] || { echo "a package is gone"; return; }
  found="$(git -C "$dir" status --porcelain --ignored 2>&1 | grep -v '^!! node_modules/$' | head -1)"
  [ -z "$found" ] || { echo "git finds $found"; return; }
  # A file can be hidden from git's own look, and a half finished merge or bisection lives beside the checkout.
  found="$(git -C "$dir" ls-files -v | grep -v '^H' | head -1)"
  [ -z "$found" ] || { echo "a file is hidden from git: $found"; return; }
  found="$(ls "$(git -C "$dir" rev-parse --git-dir)" | grep -vxE 'HEAD|ORIG_HEAD|FETCH_HEAD|COMMIT_EDITMSG|index|commondir|gitdir|logs|refs' | head -1)"
  [ -z "$found" ] || { echo "git has something open: $found"; return; }
  # The shell that asks has a folder too, so a list without it is no answer. Nor is one that was stopped after 20 seconds:
  # it goes to a file, so that nothing lsof has started can hold this up either. The clock is its parent's, because lsof
  # sets the one alarm a process has for itself.
  local list="$KEPT/.lsof.$$"
  perl -e '$t = shift; $p = fork; if (!$p) { exec @ARGV; exit 127 } $SIG{ALRM} = sub { kill 9, $p; exit 142 }; alarm $t; waitpid $p, 0; exit($? & 127 ? 142 : $? >> 8)' \
    "${NEXUS_LSOF_S:-20}" lsof -a -u "$(id -u)" -d cwd -Fpn > "$list" 2>/dev/null
  [ $? -lt 128 ] || : > "$list"
  awk -v me=$$ -v d="$(cd "$dir" && pwd -P)" '
    /^p/ { p = substr($0, 2); if (p == me) seen = 1 }
    /^n/ { n = substr($0, 2); if (!found && (n == d || index(n, d "/") == 1)) found = p }
    END { if (found) print "process " found " still works in it"; else if (!seen) print "lsof did not answer" }' "$list"
  rm -f "$list"
}

# take_kept: a kept checkout with the packages this commit wants, moved to the commit. One rename decides who gets it.
take_kept() {
  local ready dir why was
  for ready in "$KEPT/$LOCK."*.ready; do
    [ -f "$ready" ] && mv "$ready" "$KEPT/.taken.$$" 2>/dev/null || continue
    dir="$(cat "$KEPT/.taken.$$")"; WT="$dir"; rm -f "$KEPT/.taken.$$"  # $WT from here on: a job stopped while it looks removes it
    why="$(odd "$dir" "$HOME/mira-nm/$LOCK")"; was="$(git -C "$dir" rev-parse HEAD 2>/dev/null)"
    if [ -z "$why" ] && git -C "$dir" checkout -q --detach -f "$SHA" 2>/dev/null && [ -z "$(git -C "$dir" status --porcelain 2>&1)" ]; then
      NEXUS_CHECKOUT=reused
      say "checkout reused, $(git -C "$dir" diff --name-only "$was" "$SHA" | wc -l | tr -d ' ') files changed for ${SHA:0:9}"
      return 0
    fi
    say "a kept checkout is thrown away: ${why:-it did not move to ${SHA:0:9}}"
    remove_tree "$dir"; WT=""
  done
  return 1
}

# make_tree <commit>: a worktree of its own with dependencies, in $WT; full hash in $SHA. $NEXUS_CHECKOUT says fresh or reused.
make_tree() {
  SHA="$(git -C "$HOME/mira" rev-parse -q --verify "$1^{commit}")" || die "$1 is not on Nexus; ship it first (nexus-ship.sh on the host, then nexus-fetch.sh here)"
  local short="${SHA:0:9}" lock store new at=$SECONDS old
  if [ "${NEXUS_KEEP:-}" = 1 ]; then
    mkdir -p "$KEPT"
    LOCK="$(git -C "$HOME/mira" show "$SHA:package-lock.json" | shasum -a 256 | cut -c1-16)"
    # Kept ones for packages nobody has asked for in a day go, one at each start. When all places are taken and none is for
    # this job's packages, the oldest one goes at once: after a change of packages nothing would be kept for a day.
    old="$(find "$KEPT" -name '*.ready' -mtime +0 ! -name "$LOCK.*" 2>/dev/null | head -1)"
    [ -n "$old" ] || [ "$(ls "$KEPT" | grep -c '\.ready$')" -lt "$KEEP_MOST" ] || ls "$KEPT/$LOCK."*.ready >/dev/null 2>&1 || old="$(ls -tr "$KEPT"/*.ready 2>/dev/null | head -1)"
    [ -z "$old" ] || ! mv "$old" "$KEPT/.old.$$" 2>/dev/null || { WT="$(cat "$KEPT/.old.$$")"; rm -f "$KEPT/.old.$$"; remove_tree "$WT"; WT=""; }
    if take_kept; then say "ready in $((SECONDS - at)) s"; cd "$WT" || die "no $WT"; return; fi
    short=tree  # it will hold other commits as well
  fi
  WT="$(mktemp -d "$TREES/$short-$$-XXXX")" || die "no folder for a worktree"  # a kept one outlives its job, whose number macOS gives out again
  # Git first reads its notes on every other worktree, and gives up on one that another job is writing at that moment.
  local try; for try in 1 2 3; do
    git -C "$HOME/mira" worktree add -q --detach "$WT" "$SHA" && break
    [ "$try" -lt 3 ] || die "no worktree for ${SHA:0:9}"; sleep 1
  done
  # One install per lockfile, then a copy-on-write clone, so two jobs never write to one folder.
  lock="$(shasum -a 256 "$WT/package-lock.json" | cut -c1-16)"; store="$HOME/mira-nm/$lock"
  if [ ! -d "$store" ]; then
    say "new lockfile $lock: installing"
    new="$store.$$"; mkdir -p "$new"; cp "$WT/package.json" "$WT/package-lock.json" "$new/"
    ( cd "$new" && limit 900 npm ci --no-audit --no-fund && limit 600 npx playwright-core install chromium webkit && node "$RUNNER/nexus-chrome.mjs" "$new" ) >"$NEXUS_LOGS/install-$lock.log" 2>&1 \
      || { tail -20 "$NEXUS_LOGS/install-$lock.log"; die "install failed"; }
    # Another job may have finished the same install first: keep one.
    if [ -d "$store" ]; then rm -rf "$new"; else mv "$new" "$store"; fi
  fi
  local tree=$((SECONDS - at)); at=$SECONDS
  # One call for each package, on the same volume, instead of one for each of its files.
  python3 -I -c 'import ctypes, os, sys
clone, (there, here, caches) = ctypes.CDLL(None).clonefile, sys.argv[1:]
os.mkdir(here)
sys.exit(any(clone(os.path.join(there, n).encode(), os.path.join(here, n).encode(), 1) for n in os.listdir(there) if n not in caches.split()))' "$store/node_modules" "$WT/node_modules" "$CACHES" \
    || { rm -rf "$WT/node_modules"; cp -Rc "$store/node_modules" "$WT/node_modules" && (cd "$WT/node_modules" && rm -rf $CACHES); } || die "could not clone node_modules"
  [ "${NEXUS_KEEP:-}" != 1 ] || { sleep 0.05; touch "$KEPT/$(basename "$WT").stamp"; }  # what changes in the packages from here on is newer
  say "worktree in $tree s, dependencies in $((SECONDS - at)) s"
  cd "$WT" || die "no $WT"
}

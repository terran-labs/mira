# Shared by nexus-suite.sh and nexus-capture.sh. Everything lives in our own home folder.
NODE_HOME="$HOME/toolchains/node-v24.18.0-darwin-arm64"
[ -d "$NODE_HOME" ] || NODE_HOME="$HOME/.nvm/versions/node/v24.18.0"  # another Mac that lends a hand (nexus-away.py)
RUNNER="$HOME/mira-runner"
unset MIRA_HEAVY_ROOT MIRA_HEAVY_SLOTS MIRA_HEAVY_LANE MIRA_HEAVY_TIMEOUT_S NEXUS_INNER NEXUS_NESTED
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
mkdir -p "$TREES" "$HOME/mira-nm" "$HOME/mira-logs" "$HOME/mira-out"

say() { echo "[nexus $(date '+%H:%M:%S')] $*"; }
die() { say "ERROR: $*"; exit 2; }

# killtree <pid>: a process we started and its descendants, by recorded PID only.
killtree() { local c; for c in $(pgrep -P "$1" 2>/dev/null); do killtree "$c"; done; kill "$1" 2>/dev/null || true; }

# deadline <seconds>: tells what starts from here on when it will be stopped, in epoch seconds, as MIRA_HEAVY_DEADLINE. Whatever
# can stop a job lowers it and nothing raises it, so a production tier sees the limit that will really meet it (#1103).
deadline() { local at=$(($(date +%s) + ${1%.*})) had="${MIRA_HEAVY_DEADLINE:-}"; had="${had%.*}"; [ -n "$had" ] && [ "$had" -lt "$at" ] || export MIRA_HEAVY_DEADLINE="$at"; }
# limit <seconds> <command...>: 124 if it had to be stopped. The & starts the one program beside this clock. nexus-queue.py does
# not read this file when it looks for runs that start several, so nothing else in here may run programs side by side.
limit() {
  local max="$1" pid end; shift
  "$@" & pid=$!; end=$((SECONDS + max))
  while kill -0 "$pid" 2>/dev/null; do
    [ "$SECONDS" -lt "$end" ] || { say "stopped after $max s: $*"; killtree "$pid"; wait "$pid" 2>/dev/null; return 124; }
    sleep 1
  done
  wait "$pid"
}

WT=""
drop_tree() { [ -z "$WT" ] || { cd "$HOME"; git -C "$HOME/mira" worktree remove --force "$WT" 2>/dev/null || say "could not remove $WT"; }; }

# make_tree <commit>: a worktree of its own with dependencies, in $WT; full hash in $SHA.
make_tree() {
  SHA="$(git -C "$HOME/mira" rev-parse -q --verify "$1^{commit}")" || die "$1 is not on Nexus; ship it first (nexus-ship.sh on the host, then nexus-fetch.sh here)"
  local short="${SHA:0:9}" lock store new
  WT="$TREES/$short-$$"; local at=$SECONDS
  git -C "$HOME/mira" worktree add -q --detach "$WT" "$SHA" || die "no worktree for $short"
  # One install per lockfile, then a copy-on-write clone, so two jobs never write to one folder.
  lock="$(shasum -a 256 "$WT/package-lock.json" | cut -c1-16)"; store="$HOME/mira-nm/$lock"
  if [ ! -d "$store" ]; then
    say "new lockfile $lock: installing"
    new="$store.$$"; mkdir -p "$new"; cp "$WT/package.json" "$WT/package-lock.json" "$new/"
    ( cd "$new" && limit 900 npm ci --no-audit --no-fund && limit 600 npx playwright-core install chromium webkit && node "$RUNNER/nexus-chrome.mjs" "$new" ) >"$HOME/mira-logs/install-$lock.log" 2>&1 \
      || { tail -20 "$HOME/mira-logs/install-$lock.log"; die "install failed"; }
    # Another job may have finished the same install first: keep one.
    if [ -d "$store" ]; then rm -rf "$new"; else mv "$new" "$store"; fi
  fi
  local tree=$((SECONDS - at)); at=$SECONDS
  # One call for the whole folder, on the same volume, instead of one for each of its files.
  python3 -I -c 'import ctypes, sys; sys.exit(ctypes.CDLL(None).clonefile(sys.argv[1].encode(), sys.argv[2].encode(), 0) != 0)' "$store/node_modules" "$WT/node_modules" \
    || cp -Rc "$store/node_modules" "$WT/node_modules" || die "could not clone node_modules"
  say "worktree in $tree s, dependencies in $((SECONDS - at)) s"
  cd "$WT" || die "no $WT"
}

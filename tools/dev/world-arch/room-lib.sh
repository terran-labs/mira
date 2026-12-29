# World arch (#993): shared by room-smoke.sh and crossing-time.sh. Sourced, not run.
#
# Builds the game, serves the build in the real Workers runtime (workerd, through
# tools/dry-run-server.mjs, as a release's dry run does) and stops that one server by the
# process id recorded when it was started. Nothing is ever stopped by name or by port.
# Every wait has a limit.

ARCH_SERVER_PID=""
ARCH_URL=""
ARCH_STATE=""

# limit <seconds> <command...>: the command, ended if it runs past the limit.
limit() {
  _s=$1; shift
  if command -v timeout >/dev/null 2>&1; then timeout "$_s" "$@"; else perl -e 'alarm shift; exec @ARGV' "$_s" "$@"; fi
}

# limit_start <seconds> <command...>: the same beside this shell, its id in LIMIT_PID, so that the shell hears a stop while
# it waits. A stop to that id reaches the command: `timeout` hands it on, and perl has become the command.
LIMIT_PID=""
limit_start() {
  _s=$1; shift
  if command -v timeout >/dev/null 2>&1; then timeout "$_s" "$@" & else perl -e 'alarm shift; exec @ARGV' "$_s" "$@" & fi
  LIMIT_PID=$!
}

# The command limit_start started, ended and waited for.
limit_stop() {
  [ -z "$LIMIT_PID" ] || { kill "$LIMIT_PID" 2>/dev/null; wait "$LIMIT_PID" 2>/dev/null; LIMIT_PID=""; }
}

# The server started here, and only that one.
arch_stop() {
  if [ -n "$ARCH_SERVER_PID" ]; then
    kill "$ARCH_SERVER_PID" 2>/dev/null
    _i=0
    while kill -0 "$ARCH_SERVER_PID" 2>/dev/null && [ "$_i" -lt 10 ]; do _i=$((_i + 1)); sleep 1; done
    kill -0 "$ARCH_SERVER_PID" 2>/dev/null && kill -9 "$ARCH_SERVER_PID" 2>/dev/null
    echo "stopped the Workers runtime server, pid $ARCH_SERVER_PID"
    ARCH_SERVER_PID=""
  fi
}

# arch_serve <log dir>: build, start the Workers runtime on the queue's port or a free-looking one, wait for it.
# Sets ARCH_URL. Returns non-zero, with the reason printed, if the build or the boot fails.
arch_serve() {
  _logs=$1
  echo "== build"
  if limit "${ARCH_BUILD_S:-900}" npx vite build >"$_logs/build.log" 2>&1; then echo "PASS build"; else tail -20 "$_logs/build.log"; echo "FAIL build"; return 1; fi
  # The upload list a release writes: no source maps. One of them over 25 MiB and the local Workers runtime answers nothing.
  printf '*.map\n' > dist/.assetsignore
  _port=${NEXUS_PORT:-$((8800 + $$ % 400))}
  ARCH_STATE="$_logs/room-state"
  echo "== Workers runtime on port $_port"
  node tools/dry-run-server.mjs --dir "$(pwd)" --port "$_port" --ip 127.0.0.1 --persist-dir "$ARCH_STATE" >"$_logs/server.log" 2>&1 &
  ARCH_SERVER_PID=$!
  echo "started the Workers runtime server, pid $ARCH_SERVER_PID"
  _i=0
  until curl -sf -o /dev/null --max-time 5 "http://127.0.0.1:$_port/status"; do
    _i=$((_i + 1))
    if [ "$_i" -gt 90 ] || ! kill -0 "$ARCH_SERVER_PID" 2>/dev/null; then
      tail -30 "$_logs/server.log"; echo "FAIL Workers runtime boot: no answer on /status in 90 s"; return 1
    fi
    sleep 1
  done
  ARCH_URL="http://127.0.0.1:$_port"
  echo "PASS Workers runtime boot: $(curl -s --max-time 5 "$ARCH_URL/status")"
}

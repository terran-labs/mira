#!/bin/bash
# room.sh <nexus-queue.py>: a capture starts only when the room server answers that the dev server starts beside itself. One that
# is late is waited for, one that is silent gets a second start, and after two silences the job ends at once and says why.
# On 24 December 2026 a capture waited 150 seconds for a page that had no room. In a throwaway home folder.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; REAL_HOME="$HOME"; export HOME="$H" NEXUS_NIGHT=off; unset NEXUS_KEEP NEXUS_FAST NEXUS_QUEUE_JOB MIRA_NO_ROOM_SERVER
mkdir -p "$H/toolchains/ffmpeg/bin" "$H/mira-runner"; cp "$HERE"/*.sh "$HERE"/*.py "$H/mira-runner/"
ln -s "$(command -v node)" "$H/toolchains/ffmpeg/bin/node"  # the scripts look for programs in this home folder only
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/toolchains/ffmpeg/bin/iostat"; chmod +x "$H/toolchains/ffmpeg/bin/iostat"
G() { git -C "$H/mira" -c user.name=t -c user.email=t@t "$@"; }
git init -q "$H/mira"; echo '{}' > "$H/mira/package-lock.json"; echo "spawn('npx', ['tsx', 'server/dev.ts']) // MIRA_ROOM_PORT" > "$H/mira/vite.config.ts"; printf 'node_modules\n' > "$H/mira/.gitignore"
G add -A; G commit -qm room; ROOM=$(G rev-parse HEAD); echo 'no room here' > "$H/mira/vite.config.ts"; G add -A; G commit -qm none; NONE=$(G rev-parse HEAD)
echo "spawn('npx', ['tsx', 'server/dev.ts']) // SYN3H_ROOM_PORT" > "$H/mira/vite.config.ts"; G add -A; G commit -qm old; OLD=$(G rev-parse HEAD)
mkdir -p "$H/mira-nm/$(G show "$ROOM:package-lock.json" | shasum -a 256 | cut -c1-16)/node_modules/pkg"
# The stand-in for the dev server: a page that answers at once, and a room server as the file `plan` says, one word for each start.
cat > "$H/mira-runner/nexus-serve.mjs" <<'J'
import { appendFileSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
const H = process.env.HOME, starts = readFileSync(`${H}/starts`, 'utf8').length, word = readFileSync(`${H}/plan`, 'utf8').trim().split(' ')[starts]
appendFileSync(`${H}/starts`, 'x'); appendFileSync(`${H}/pids`, `${process.pid}\n`)
createServer((_, r) => r.end('ok')).listen(Number(process.env.NEXUS_PORT), '127.0.0.1')
const after = { good: 0, late: 2000 }[word]
const child = spawn(process.execPath, ['-e', word === 'broken' ? 'console.error("Error: the commit broke it"); process.exit(1)' : after === undefined ? 'setInterval(() => {}, 1000)' : `setTimeout(() => require("http").createServer((_, r) => r.end("[]")).listen(${process.env.MIRA_ROOM_PORT}, "127.0.0.1"), ${after})`, 'server/dev.ts'], { stdio: 'inherit' })
appendFileSync(`${H}/pids`, `${child.pid}\n`)
J
# C <name> <commit> <plan> [options]: the real capture script.
C() { local n="$1" c="$2"; echo "$3" > "$H/plan"; : > "$H/starts"; shift 3
  NEXUS_INNER=1 NEXUS_ROOM_WAIT_S=4 NEXUS_ROOM_LAST_S=5 bash "$H/mira-runner/nexus-capture.sh" "$c" "$n" "$@" --limit 20 -- 'echo went > "$NEXUS_OUT/went"; curl -s -m 2 -o /dev/null "http://127.0.0.1:$MIRA_ROOM_PORT/" && echo with a room > "$NEXUS_OUT/went"; true' > "$H/$n.said" 2>&1; echo "$? $(cat "$H/mira-out/$n/went" 2>/dev/null || echo never) $(wc -c < "$H/starts" | tr -d ' ')" > "$H/$n.got"; }
C good "$ROOM" good; C late "$ROOM" late; C second "$ROOM" 'silent good'; AT=$SECONDS; C silent "$ROOM" 'silent silent'; TOOK=$((SECONDS - AT))
C broken "$ROOM" 'broken broken'; C none "$NONE" silent; C old "$OLD" silent; C own "$ROOM" silent --server 'exec node "$HOME/mira-runner/nexus-serve.mjs"'
bad=0; n=0; is() { n=$((n + 1)); [ "$2" = "$3" ] || { bad=$((bad + 1)); echo "FAIL $1: $2, not $3"; }; }
is 'a room server that answers' "$(cat "$H/good.got")" '0 with a room 1'
is 'a late one is waited for' "$(cat "$H/late.got")" '0 with a room 1'
is 'a silent one gets a second start' "$(cat "$H/second.got")" '0 with a room 2'
is 'and the log says so' "$(grep -c 'silent after 4 s, so the server starts once more' "$H/second.said")" 1
is 'two silences end the job before the capture' "$(cat "$H/silent.got")" '2 never 2'
is 'with the reason' "$(grep -c 'ERROR: NO ROOM SERVER on port [0-9]*, twice, though it still runs. The capture did not start. Most likely the machine' "$H/silent.said")" 1
is 'and with what hung' "$(grep -c 'setInterval' "$H/silent.said")" 2
is 'soon' "$([ "$TOOK" -lt 25 ] && echo yes || echo "$TOOK s")" yes
is 'one that ends by itself stops the job too' "$(cat "$H/broken.got")" '2 never 2'
is 'and the commit is not cleared' "$(grep -c 'says nothing about the commit' "$H/broken.said") $(grep -c 'ERROR: THE ROOM SERVER ENDED BY ITSELF, twice.*the commit is the likely cause' "$H/broken.said")" '0 1'
is 'with its error' "$(grep -c '^Error: the commit broke it' "$H/broken.said")" 2
is 'a commit from before the port had this name is captured as before' "$(cat "$H/old.got")" '0 went 1'
is 'a commit without a room server is not held up' "$(cat "$H/none.got")" '0 went 1'
is 'nor a server of the job itself' "$(cat "$H/own.got")" '0 went 1'
# On a busy machine one was still there after a second (27 December 2026), so they get ten.
for _ in 1 2 3 4 5 6 7 8 9 10; do sleep 1; left=0; for p in $(cat "$H/pids"); do kill -0 "$p" 2>/dev/null && left=$((left + 1)); done; [ "$left" = 0 ] && break; done; is 'every server is stopped' "$left" 0
export HOME="$REAL_HOME"
if [ "$bad" = 0 ]; then rm -rf "$H"; echo "ROOM TEST PASS $n/$n"; else echo "ROOM TEST FAIL $((n - bad))/$n"; exit 1; fi

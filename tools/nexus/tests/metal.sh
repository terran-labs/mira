#!/bin/bash
# metal.sh <nexus-queue.py>: in a capture Chrome is asked to draw on the graphics chip when its script names no choice, and the
# log says so. A script's own choice stays, and a run, a job added with --alone and a start without the mark get nothing. The
# real capture script and the real nexus-chrome-exec, with a stand-in for the browser, in a throwaway home folder.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; H="$(cd "$H" && pwd -P)"; REAL_HOME="$HOME"; export HOME="$H" NEXUS_NIGHT=off; unset NEXUS_KEEP NEXUS_FAST NEXUS_LENT NEXUS_LANE NEXUS_METAL NEXUS_OUT NEXUS_FULL_CHROME
B="$H/Library/Caches/ms-playwright"; mkdir -p "$H/toolchains/ffmpeg/bin" "$H/mira-runner" "$B/chromium-1/chrome-mac-arm64/Chrome.app/Contents/MacOS" "$B/chromium_headless_shell-1/mac"
cp "$HERE"/*.sh "$HERE"/*.py "$HERE/nexus-chrome-exec" "$H/mira-runner/"
ln -s "$(command -v node)" "$H/toolchains/ffmpeg/bin/node"  # the scripts look for programs in this home folder only
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/toolchains/ffmpeg/bin/iostat"; chmod +x "$H/toolchains/ffmpeg/bin/iostat"
# The stand-in writes down which browser was started and every argument it got.
for f in "$B/chromium-1/chrome-mac-arm64/Chrome.app/Contents/MacOS/full" "$B/chromium_headless_shell-1/mac/chrome-headless-shell"; do printf '#!/bin/bash\necho "$(basename "$0") $*" >> "$HOME/started"\n' > "$f"; chmod +x "$f"; done
G() { git -C "$H/mira" -c user.name=t -c user.email=t@t "$@"; }
git init -q "$H/mira"; echo '{}' > "$H/mira/package-lock.json"; printf 'node_modules\n' > "$H/mira/.gitignore"; G add -A; G commit -qm one; ONE=$(G rev-parse HEAD)
mkdir -p "$H/mira-nm/$(shasum -a 256 "$H/mira/package-lock.json" | cut -c1-16)/node_modules/pkg"
mkdir -p "$H/mira-queue/running"; echo '{"alone": true}' > "$H/mira-queue/running/a.json"; echo '{"type": "capture"}' > "$H/mira-queue/running/b.json"; echo '{"ty' > "$H/mira-queue/running/c.json"
export NEXUS_QUEUE_JOB=b  # an ordinary job, unless a line below says another
E='"$HOME/mira-runner/nexus-chrome-exec"'; M='--use-angle=metal --enable-gpu --ignore-gpu-blocklist'
# C <name> <command>: one job through the real capture script. got: what the browser was started with; log: what the job says.
C() { : > "$H/started"; NEXUS_INNER=1 bash "$H/mira-runner/nexus-capture.sh" "$ONE" "$1" --server none --limit 20 -- "$2" > "$H/$1.said" 2>&1; cp "$H/started" "$H/$1.got"; }
got() { cat "$H/$1.got"; }; log() { grep '^Chrome started' "$H/$1.said"; }; S=chrome-headless-shell
C plain "$E --headless --a='b c' about:blank; $E --headless about:blank"
C metal "$E --headless --use-angle=metal"; C processor "$E --headless --use-angle=swiftshader"; C gl "$E --headless --use-gl=egl"; C none "$E --headless --disable-gpu --disable-software-rasterizer"
C near "$E --headless --disable-gpu-sandbox --enable-unsafe-swiftshader"; C off "NEXUS_METAL=0 $E --headless"; C full "NEXUS_FULL_CHROME=1 $E --headless"; C window "$E about:blank"; C quiet true
NEXUS_LANE=run C run "$E --headless"; NEXUS_METAL=1 NEXUS_LANE=run C marked "$E --headless"
NEXUS_QUEUE_JOB=a C alone "$E --headless"; NEXUS_LENT=1 NEXUS_QUEUE_JOB=d C lent "$E --headless"; NEXUS_QUEUE_JOB=c C torn "$E --headless"; NEXUS_QUEUE_JOB=d C lost "$E --headless"
: > "$H/started"; bash "$H/mira-runner/nexus-chrome-exec" --headless; cp "$H/started" "$H/cost.got"
: > "$H/started"; NEXUS_METAL=1 bash "$H/mira-runner/nexus-chrome-exec" --headless 2> "$H/err"; cp "$H/started" "$H/nowhere.got"
bad=0; n=0; is() { n=$((n + 1)); [ "$2" = "$3" ] || { bad=$((bad + 1)); echo "FAIL $1: $2, not $3"; }; }
is 'a script that names no choice gets metal' "$(got plain)" "$S $M --headless --a=b c about:blank
$S $M --headless about:blank"
is 'and the log says so, with the number of starts' "$(log plain)" 'Chrome started 2 times, asked to draw with metal'
is 'its own metal stays' "$(got metal)" "$S --headless --use-angle=metal"
is 'its own processor stays' "$(got processor)" "$S --headless --use-angle=swiftshader"
is 'its own --use-gl stays' "$(got gl)" "$S --headless --use-gl=egl"
is 'a device that cannot draw stays one' "$(got none)" "$S --headless --disable-gpu --disable-software-rasterizer"
is 'and the log names the choice' "$(log none)" 'Chrome started 1 times, as its script asks: --disable-gpu'
is 'a switch that only looks like a choice is none' "$(got near)" "$S $M --headless --disable-gpu-sandbox --enable-unsafe-swiftshader"
is 'NEXUS_METAL=0 turns it off' "$(got off)" "$S --headless"
is 'and the log says so' "$(log off)" 'Chrome started 1 times, left to the processor, because NEXUS_METAL=0'
is 'the full browser gets it too' "$(got full)" "full $M --headless"
is 'and one that asks for a window' "$(got window)" "$S --headless $M about:blank"
is 'a capture that starts no Chrome says so' "$(log quiet)" 'Chrome started 0 times through nexus-chrome-exec'
is 'a run is left alone' "$(got run)$(log run)" "$S --headless"
is 'also when the mark came from outside' "$(got marked)" "$S --headless"
is 'a job that runs alone is left alone' "$(got alone)" "$S --headless"
is 'and its log says so' "$(grep -c 'Chrome is left as each script starts it' "$H/alone.said")" 1
is 'a job lent to another Mac gets metal, though its record is not there' "$(got lent)" "$S $M --headless"
is 'a record that cannot be read counts as alone' "$(got torn)" "$S --headless"
is 'and so does a missing one' "$(got lost)" "$S --headless"
is 'without the mark nothing changes, as in a cost run' "$(got cost)" "$S --headless"
is 'without an output folder it still starts' "$(got nowhere)$(cat "$H/err")" "$S $M --headless"
is 'every job ends well' "$(grep -l 'NEXUS CAPTURE DONE' "$H"/*.said | wc -l | tr -d ' ')" 16
export HOME="$REAL_HOME"
if [ "$bad" = 0 ]; then rm -rf "$H"; echo "METAL TEST PASS $n/$n"; else echo "METAL TEST FAIL $((n - bad))/$n"; exit 1; fi

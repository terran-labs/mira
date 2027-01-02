#!/bin/sh
# World arch (#993): the pictures and numbers the arch's follow-up still owes, on the built game in the real Workers
# runtime. own-after.mjs says what each run is.
#
#   nexus-queue.py add capture <commit> 993-own-after-look --server none --limit 5400 -- 'sh tools/dev/world-arch/own-after-job.sh sky drives wet'
#   nexus-queue.py add capture <commit> 993-own-follow-pair --server none --limit 2100 -- 'sh tools/dev/world-arch/own-after-job.sh pair'
#   nexus-queue.py add capture <commit> 993-own-after-cost --server none --limit 5400 -- 'sh tools/dev/world-arch/own-after-job.sh film entry'
#
#   nexus-queue.py add capture <commit> 993-own-worlds --server none --limit 2700 -- 'sh tools/dev/world-arch/own-after-job.sh worlds'
#   nexus-queue.py add capture <commit> 993-shader-texts --server none --limit 3600 -- 'sh tools/dev/world-arch/own-after-job.sh shaders'
#
#   circle-desktop or circle-phone   eight front crossings from Alpine back to its own room
#   ways    Alpine to the Moon, then back through the same face or round the ring and on to Ice
#   faces   both sides at 25 m, plus the old and new phone paintings at 25 and 9 m
#   faces-phone   phone comparison only, including the front with shimmer off
#   approach 12 seconds driving toward the ring with one picture and with two
#   sky     no planet a plain disc as a cover lifts: Medium to High in play, and first entries, desktop and phone
#   into    still crossings into Tropic, Alpine and Fire, held, in this build and in OWN_WAS: how long each held and its longest frame
#   drives  four still crossings, held and let go, with their long frames named and the planets without a map counted
#   pair    the Moon's sky as the picture gives way to it, night, dusk and day, desktop and phone, and a low sun in the ring: 1200 s at most
#   ground-fire-desktop, ground-fire-phone, ground-ice-desktop, ground-ice-phone   the land as the picture gives way to it, by day, low sun and night, with its mean colours
#   wet     the ring that stands in water, by day and after dark, and a drive off each end, desktop and phone
#   wet-day the same drive off each end in daylight only, desktop and phone
#   film    three filmed crossings: to Fire held at desktop and phone size, and let go at desktop size
#   entry   what the cover's last wait costs an ordinary entry: OWN_BEFORE and OWN_AFTER, two commits, by turns
#   shaders compare the shader texts of an ordinary entry, OWN_BEFORE and OWN_AFTER, at desktop and phone sizes: OWN_WORLDS
#           (alpine,volcanic) and OWN_BACKENDS (webgpu), by commas
#   worlds  no arch: Alpine to Fire, to Ice and back to Fire by the lobby's own tap, plates, leads and bears judged, in this
#           checkout's build and in OWN_WAS; desktop, with OWN_GL=webgl on WebGL 2
#
# Runs from a checkout with its packages installed, in the queue's folder and port when it gives them. It builds, starts
# the server, makes the runs one after another and stops the server it started, by its recorded process id. A run that
# fails does not stop the others. All of it ends inside OWN_SECONDS and inside the queue's own limit: a run gets what is left
# of that at most, and one with nothing left is SKIPPED and counts as failed. Last an EXITS line, and a non-zero exit if one
# failed. A stop ends what is running, the second build of `worlds` and `entry` with it.
cd "$(dirname "$0")/../../.." || exit 2
. tools/dev/world-arch/room-lib.sh
out=${NEXUS_OUT:-/tmp/world-arch-own-after-$$}
before=${OWN_BEFORE:-b976e929581fe75c0279ec0242d86cc24f2c9a1e}
after=${OWN_AFTER:-56e609ef7a7ffc41c51b8fc6fe2fe9cbacd048b6}
was=${OWN_WAS:-d617c5f18315c145fb50316a1e431233f1428944}
started=$(date +%s)
# Under the queue's own 5400, with room to stop the server and save. A job queued with less (--limit, which the queue hands on) has less.
total=${OWN_SECONDS:-5200}
[ $((${MIRA_HEAVY_TIMEOUT_S:-5400} - 100)) -ge "$total" ] || total=$((MIRA_HEAVY_TIMEOUT_S - 100))
# A build takes about a minute or two there. `worlds` at its very longest: this one 480 and 90 to start its server, then 600 for one
# build's three changes of world, 540 and 90 for the other build, 600 for its changes and 30 round them. 2430 in all, so --limit 2530 or more.
export ARCH_BUILD_S="${ARCH_BUILD_S:-480}"
groups=${*:-sky drives pair wet film entry}
serve=no
for group in $groups; do case $group in entry | shaders) ;; circle-desktop | circle-phone | ways | faces | faces-phone | approach | sky | into | drives | pair | ground-fire-desktop | ground-fire-phone | ground-ice-desktop | ground-ice-phone | wet | wet-day | film | film-look | film-clips | film-stills | worlds) serve=yes ;; *) echo "no such group: $group"; exit 2 ;; esac; done
mkdir -p "$out" || exit 2
trap arch_stop EXIT
trap 'limit_stop; exit 130' INT TERM
status=0
exits=""
cores=$(sysctl -n hw.ncpu 2>/dev/null || echo 12)
echo "== machine: $(uptime), $cores cores; groups: $groups"

# run <seconds> <what own-after.mjs is to do...>
run() {
  seconds=$1; shift
  name=$(echo "$*" | sed 's/[0-9a-f]\{40\} //g' | tr ' ' '-')
  left=$((total - $(date +%s) + started))
  if [ "$left" -lt 60 ]; then echo "SKIPPED $*: $left s left of $total"; exits="$exits $name=SKIPPED"; status=1; return; fi
  [ "$left" -ge "$seconds" ] || { echo "NOTE $*: only $left s are left of the $seconds it may need"; seconds=$left; }
  one=$(uptime | sed 's/.*load average[s]*: *//; s/[ ,].*//')
  echo "== $*"
  echo "LOAD before $*: ${one:-unknown}; at most $seconds s"
  NEXUS_URL="$ARCH_URL" limit_start "$seconds" node tools/dev/world-arch/own-after.mjs "$out" "$@"
  wait "$LIMIT_PID"
  code=$?; LIMIT_PID=""
  [ "$code" -eq 0 ] || status=1
  exits="$exits $name=$code"
  if [ -n "$one" ] && [ "$(echo "$one > $cores" | bc 2>/dev/null)" = 1 ]; then echo "NOT A MEASUREMENT $*: load $one is above $cores cores"; fi
}

# The timed entries build and serve their two commits themselves; all the others share this build.
if [ "$serve" = yes ]; then arch_serve "$out" || exit 1; fi

for group in $groups; do
  case $group in
    circle-desktop | circle-phone) run 2400 circle "${group#circle-}" ;;
    faces-phone) run 1500 faces phone ;;
    ways | faces | approach) for size in desktop phone; do run 1500 "$group" "$size"; done ;;
    sky)
      # The desktop runs find the hour the phone's use.
      run 600 sky alpine desktop
      run 600 sky volcanic desktop
      run 420 sky alpine phone
      run 600 sky volcanic phone
      ;;
    drives) for to in volcanic archipelago; do for how in held on; do run 600 drive $to $how; done; done ;;
    into) for to in archipelago alpine volcanic; do run 660 drive $to held; run 900 drive $to held desktop "$was"; done ;;
    # The desktop's has the low sun as well, and is the one to finish.
    pair) run 660 pair desktop; run 540 pair phone ;;
    ground-fire-*) run 900 ground volcanic "${group#ground-fire-}" ;;
    ground-ice-*) run 900 ground ice "${group#ground-ice-}" ;;
    wet) for size in desktop phone; do run 1200 wet $size; done ;;
    wet-day) for size in desktop phone; do run 1200 wet "$size" --day; done ;;
    film)
      run 600 film volcanic held desktop
      run 600 film volcanic held phone
      run 600 film volcanic on desktop
      ;;
    film-clips)
      for look in ${OWN_LOOKS:-1 2 3}; do
        run 260 film alpine held desktop "look$look"
      done
      run 220 film moon held desktop look1-calm
      for look in ${OWN_LOOKS:-1 2 3}; do
        run 220 film moon held desktop "look$look"
      done
      ;;
    film-stills)
      for look in ${OWN_LOOKS:-1 2 3}; do
        run 200 film moon held phone "look$look"
        run 200 film moon held desktop "look$look-night"
      done
      ;;
    film-look)
      for look in ${OWN_LOOKS:-1 2 3}; do
        run 360 film moon held desktop "look$look"
      done
      for look in ${OWN_LOOKS:-1 2 3}; do
        run 200 film moon held phone "look$look"
        run 200 film moon held desktop "look$look-night"
      done
      ;;
    entry) for world in alpine volcanic; do run 2400 entry "$before" "$after" $world; done ;;
    shaders) run 5000 shaders "${OWN_BEFORE:-52d336b1af18554234b7eba69cad23d0ae02debe}" "${OWN_AFTER:-cd99447e58bd3bdd33ef35e20a2eec8db13141f1}" "${OWN_WORLDS:-alpine,volcanic}" "${OWN_BACKENDS:-webgpu}" ;;
    worlds) run 1860 worlds "$was" ${OWN_GL:-} ;;
  esac
done

echo "EXITS$exits"
echo "== own-after job exit $status after $(($(date +%s) - started)) s, frames in $out"
exit $status

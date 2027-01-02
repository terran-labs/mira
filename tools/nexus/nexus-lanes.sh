# How many jobs of each lane may run at once. The scripts take their slots from here and nexus-alone.py
# closes them all. nexus-queue.py stays inside these and starts fewer when other people are busy.
SUITE_SLOTS=3
BROWSER_SLOTS=5
RUN_SLOTS=6 # up to 6 concurrent runs across the ordinary line (6 inside the 24-core gate) and fast lane (2) (nexus-queue.py)

# queue_only <add arguments...>: stop a script that was called by hand instead of by the queue, and print the
# line to use. A job started beside the queue takes a lane slot the queue did not count: on 24 December 2026
# one held a frame cost run for ten minutes and then ruined its measurement. The queue marks its jobs with
# NEXUS_QUEUE_JOB, and a script called inside one of them inherits the mark.
queue_only() {
  [ -z "${NEXUS_QUEUE_JOB:-}" ] || return 0
  {
    echo "refused: $(basename "$0") was called directly. Every job on Nexus goes through the queue, so it takes its turn and is counted:"
    printf '  python3 ~/mira-runner/nexus-queue.py add'; printf ' %q' "$@"; echo
    echo "then: python3 ~/mira-runner/nexus-queue.py wait <the id it prints>"
  } >&2
  exit 2
}

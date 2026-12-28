#!/bin/bash
# nexus-build.sh <commit>: a production build kept in ~/mira-builds/<short commit> for captures and frame
# cost, laid out as tools/promote-stable.sh freezes one. The last line is the folder. A build already there
# is reused. It takes a suite slot, except inside a job of ours that holds one (NEXUS_NESTED=1).
set -eu
SHA="$(git -C "$HOME/mira" rev-parse -q --verify "$1^{commit}")" || { echo "$1 is not on Nexus; ship it first" >&2; exit 2; }
DEST="$HOME/mira-builds/${SHA:0:9}"
# The touch says that it is wanted again: nexus-tidy.py removes a build two hours after it was made or last asked for.
[ ! -f "$DEST/dist/build.json" ] || { touch "$DEST"; echo "$DEST"; exit 0; }
if [ -z "${NEXUS_INNER:-}${NEXUS_NESTED:-}" ]; then
  . "$HOME/mira-runner/nexus-lanes.sh"
  queue_only run "$1" "build-${SHA:0:9}" -- "~/mira-runner/nexus-build.sh $1"
  exec env NEXUS_INNER=1 MIRA_HEAVY_ROOT="$HOME/mira-locks/suite" MIRA_HEAVY_SLOTS="$SUITE_SLOTS" MIRA_HEAVY_LANE=heavy \
    MIRA_HEAVY_TIMEOUT_S=1500 python3 "$HOME/mira-runner/heavy.py" bash "$0" "$@"
fi
. "$HOME/mira-runner/nexus-lib.sh"
unset NEXUS_KEEP  # a build is made from a fresh checkout, and takes its packages with it
# On an unset variable the bash on macOS stops the script but gives this trap 0, so only a run that
# reached its last line may end 0 (#1187).
FINISHED=""
end() {
  local status=$?
  drop_tree >&2 || true # the last line on stdout is the folder, whatever this has to say
  if [ "$status" -eq 0 ] && [ -z "$FINISHED" ]; then echo "nexus-build: stopped before the end" >&2; status=1; fi
  exit "$status"
}
trap end EXIT; trap 'exit 143' TERM INT
make_tree "$SHA" >&2
ID="nexus-${SHA:0:9}"; export MIRA_FREEZE_ID="$ID"
limit 900 npm run build >"$HOME/mira-logs/build-${SHA:0:9}.log" 2>&1 || { tail -30 "$HOME/mira-logs/build-${SHA:0:9}.log" >&2; exit 1; }
NEW="$DEST.$$"; mkdir -p "$NEW"
cp -R dist wrangler.toml wrangler.staging.toml server shared src package.json tsconfig.json "$NEW/"
mv node_modules "$NEW/node_modules"
# The upload list a release writes (tools/release.sh): no source maps. Without it the local Workers runtime takes them too, and once
# one was over its 25 MiB on 26 December 2026 it answered nothing at all. It comes before build.json, because nexus-tidy.py takes
# anything later for somebody's own and would keep the build for good.
printf '*.map\n' > "$NEW/dist/.assetsignore"
printf '{"id":"%s","commit":"%s","version":"%s"}\n' "$ID" "$SHA" "${SHA:0:9}" > "$NEW/dist/build.json"
if [ -d "$DEST" ]; then rm -rf "$NEW"; else mv "$NEW" "$DEST"; fi
FINISHED=1
echo "$DEST"

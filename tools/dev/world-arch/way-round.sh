#!/bin/bash
# Nexus only. One independent process and one summary per recipe.
set -u
cd "$(dirname "$0")/../../.." || exit 2
options=()
if [ "${1:-}" = --gentle ]; then
  options=(--gentle)
  set -- volcanic desert ice moon swamp
fi
if [ "$#" -eq 0 ]; then set -- volcanic desert alpine archipelago ice moon swamp; fi
jobs=()
for recipe in "$@"; do
  node --import tsx tools/dev/world-arch/way-round.ts "$recipe" ${options[@]+"${options[@]}"} > "way-993-$recipe.log" 2>&1 &
  jobs+=("$!")
done
status=0
i=0
for recipe in "$@"; do
  wait "${jobs[$i]}" || status=1
  cat "way-993-$recipe.log"
  i=$((i + 1))
done
exit "$status"

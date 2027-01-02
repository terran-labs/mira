#!/bin/bash
# Run on Nexus in a fresh checkout of the land study.
set -euo pipefail
mkdir -p .runtime/original
git archive 66eb595df 'src/*.ts' 'shared/*.ts' tools/lib/plantGround.ts package.json tsconfig.json | tar -xf - -C .runtime/original
node --import tsx tools/fire-country-timing.mjs "${2:-}" "${1:-}"

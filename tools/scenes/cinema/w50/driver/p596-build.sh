#!/bin/sh
cd /private/tmp/mira-535-film596 || exit 1
timeout 900 npm ci --no-audit --no-fund > /tmp/mira-535-driver/p596-ci.log 2>&1 || { echo "npm ci failed"; tail -10 /tmp/mira-535-driver/p596-ci.log; exit 1; }
timeout 900 npm run build > /tmp/mira-535-driver/p596-build.log 2>&1 || { echo "build failed"; tail -15 /tmp/mira-535-driver/p596-build.log; exit 1; }
echo "built $(git rev-parse --short HEAD)"

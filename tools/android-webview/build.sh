#!/bin/sh
# Build the Android apps.
#   tools/android-webview/build.sh              Mira Beta (opens beta.mira.cc) and Mira (opens mira.cc), live
#   tools/android-webview/build.sh --bundled    Mira Beta carrying this checkout's web build, served as beta.mira.cc
#                                               (benchmarks of one exact build, offline use)
# Live builds carry no web assets: the app runs what the site serves and updates with it. The
# bundled build goes to app/src/main/assets (ignored by git) and is served inside the app as
# https://beta.mira.cc/, so the page keeps the site's own origin and its room socket is
# same-origin. (A bundled build that must talk to another server can set VITE_SERVER_URL here
# instead; the server then has to accept the app's origin.)
set -e
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../.." && pwd)
out="$here/app/src/main/assets"
rm -rf "$out"; mkdir -p "$out"
if [ "$1" = "--bundled" ]; then
  (cd "$root" && npx vite build --outDir "$out" --emptyOutDir)
  # Source maps are for the web deploy, not the package.
  find "$out" -name '*.map' -delete
  cd "$here" && ./gradlew --quiet -PmiraBundled=true assembleBetaDebug
  echo "APK: $here/app/build/outputs/apk/beta/debug/app-beta-debug.apk (Mira Beta, serves the bundled build as https://beta.mira.cc/)"
else
  cd "$here" && ./gradlew --quiet assembleBetaDebug assembleProductionDebug
  echo "APK: $here/app/build/outputs/apk/beta/debug/app-beta-debug.apk (Mira Beta, opens https://beta.mira.cc/)"
  echo "APK: $here/app/build/outputs/apk/production/debug/app-production-debug.apk (Mira, opens https://mira.cc/)"
fi

#!/bin/sh
# Build the web app for the Android shell and the APK around it.
#   tools/android-webview/build.sh [host, default beta.mira.cc]
# The web build goes to app/src/main/assets (ignored by git) and is served inside the app as
# https://<host>/, so the page keeps the site's own origin and its room socket is same-origin.
# (A build that must talk to another server can set VITE_SERVER_URL here instead; the server
# then has to accept the app's origin.)
set -e
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../.." && pwd)
host=${1:-beta.mira.cc}
out="$here/app/src/main/assets"
rm -rf "$out"; mkdir -p "$out"
(cd "$root" && npx vite build --outDir "$out" --emptyOutDir)
# Source maps are for the web deploy, not the package.
find "$out" -name '*.map' -delete
cd "$here" && ./gradlew --quiet -PmiraHost="$host" assembleDebug
echo "APK: $here/app/build/outputs/apk/debug/app-debug.apk (serves the bundled build as https://$host/)"

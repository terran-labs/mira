#!/bin/sh
# Build the Android apps.
#   tools/android-webview/build.sh [prod|beta|all] [version]
#   tools/android-webview/build.sh --bundled [version]
# Live builds package no web assets and load https://mira.cc/ or https://beta.mira.cc/ live.
# --bundled builds a Mira Beta debug APK carrying this checkout's web build in app/src/main/assets
# (served as https://beta.mira.cc/ via MainActivity.openBundledAsset) for benchmarking one exact
# build or offline play.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
cd "$here"

bundled=0
if [ "${1:-}" = "--bundled" ]; then
    bundled=1
    shift
    channel=beta
else
    channel=${1:-all}
    if [ $# -gt 0 ]; then shift; fi
    if [ "${1:-}" = "--bundled" ]; then
        if [ "$channel" != "beta" ]; then
            echo 'Bundled builds support the beta flavor only' >&2
            exit 2
        fi
        bundled=1
        shift
    fi
fi

version=${1:-$(git describe --tags --match 'v[0-9]*' --abbrev=0)}
metadata=$(node version.mjs "$version")
version=${metadata% *}
code=${metadata##* }

if [ "$bundled" -eq 1 ]; then
    assets_dir="$here/app/src/main/assets"
    # On an unset variable the shell on macOS stops the script but gives this trap 0, so only a run
    # that reached its end may end 0 (#1187).
    finished=""
    cleanup_assets() {
        status=$?
        rm -rf "$assets_dir"
        if [ "$status" -eq 0 ] && [ -z "$finished" ]; then echo 'build.sh: stopped before the end' >&2; status=1; fi
        exit "$status"
    }
    trap cleanup_assets EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    rm -rf "$assets_dir"
    mkdir -p "$assets_dir"
    (cd "$root" && npx vite build --outDir "$assets_dir" --emptyOutDir)
    # Source maps are for web deploys, not the bundled APK.
    find "$assets_dir" -name '*.map' -delete
    mkdir -p build/apks
    if [ -n "${MIRA_ANDROID_APP_ID_SUFFIX:-}" ]; then
        ./gradlew "-PmiraVersion=$version" "-PmiraVersionCode=$code" "-PmiraAppIdSuffix=$MIRA_ANDROID_APP_ID_SUFFIX" -PmiraBundled=true assembleBetaDebug
    else
        ./gradlew "-PmiraVersion=$version" "-PmiraVersionCode=$code" -PmiraBundled=true assembleBetaDebug
    fi
    cp "app/build/outputs/apk/beta/debug/app-beta-debug.apk" "build/apks/mira-beta-bundled-$version.apk"
    echo "APK: $here/build/apks/mira-beta-bundled-$version.apk (Mira Beta bundled as https://beta.mira.cc/)"
    finished=1
    exit 0
fi

case "$channel" in
    prod|beta) flavors=$channel ;;
    all) flavors='prod beta' ;;
    *) echo 'Expected prod, beta, all or --bundled' >&2; exit 2 ;;
esac
if [ -z "${MIRA_ANDROID_KEYSTORE_PATH:-}" ]; then
    echo 'Local build using the Android debug key' >&2
fi
mkdir -p build/apks
for flavor in $flavors; do
    case "$flavor" in
        prod) task=assembleProdRelease; name=mira ;;
        beta) task=assembleBetaRelease; name=mira-beta ;;
    esac
    ./gradlew "-PmiraVersion=$version" "-PmiraVersionCode=$code" "$task"
    cp "app/build/outputs/apk/$flavor/release/app-$flavor-release.apk" "build/apks/$name-$version.apk"
done

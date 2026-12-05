#!/bin/sh
set -eu
cd "$(dirname "$0")"
channel=${1:-all}
version=${2:-$(git describe --tags --match 'v[0-9]*' --abbrev=0)}
metadata=$(node version.mjs "$version")
version=${metadata% *}
code=${metadata##* }
case "$channel" in
    prod|beta) flavors=$channel ;;
    all) flavors='prod beta' ;;
    *) echo 'Expected prod, beta or all' >&2; exit 2 ;;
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

#!/bin/bash
set -euo pipefail
scheme=${1:-Mira}
case "$scheme" in
  Mira) slug="mira" ;;
  "Mira Beta") slug="mira-beta" ;;
  *) echo "Expected Mira or Mira Beta" >&2; exit 2 ;;
esac
raw_version=${2:-${MIRA_VERSION:-}}
version=${raw_version#v}
version_args=() # used below in the form that bash 3.2 accepts when it is empty
dmg="$scheme.dmg"
if [[ -n "$version" ]]; then
  if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
    echo "Expected vMAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH, got: $raw_version" >&2
    exit 2
  fi
  version_args+=(MARKETING_VERSION="$version")
  dmg="$slug-$version-macos-universal.dmg"
fi
root=$(cd "$(dirname "$0")/.." && pwd)
out=${APPLE_OUTPUT_DIR:-"$root/build"}
mkdir -p "$out"
work=$(mktemp -d)
# On an unset variable the bash on macOS stops the script but gives this trap 0, so only a run that
# reached its last line may end 0 (#1187).
finished=""
clean_up() {
  local status=$?
  rm -rf "$work"
  if [[ "$status" -eq 0 && -z "$finished" ]]; then echo "build-macos-dmg: stopped before the end" >&2; status=1; fi
  exit "$status"
}
trap clean_up EXIT
mkdir "$work/image"
identity=${DEVELOPER_ID_APPLICATION:--}
if [[ "$identity" != "-" ]]; then
  : "${ASC_KEY_PATH:?Set the notarization API key path}" "${ASC_KEY_ID:?}" "${ASC_ISSUER_ID:?}"
fi
xcodebuild -project "$root/Mira.xcodeproj" -scheme "$scheme" -configuration Release \
  -destination 'generic/platform=macOS' -derivedDataPath "$work/derived" \
  ARCHS='arm64 x86_64' ONLY_ACTIVE_ARCH=NO CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="$identity" \
  ENABLE_HARDENED_RUNTIME=YES ${version_args[@]+"${version_args[@]}"} build
app="$work/derived/Build/Products/Release/$scheme.app"
codesign --verify --strict "$app"
ditto "$app" "$work/image/$scheme.app"
ln -s /Applications "$work/image/Applications"
hdiutil create -fs HFS+ -format UDZO -volname "$scheme" -srcfolder "$work/image" "$work/$dmg"
if [[ "$identity" != "-" ]]; then
  codesign --sign "$identity" --timestamp "$work/$dmg"
  xcrun notarytool submit "$work/$dmg" --key "$ASC_KEY_PATH" --key-id "$ASC_KEY_ID" \
    --issuer "$ASC_ISSUER_ID" --wait --timeout 30m --output-format plist > "$work/notarization.plist"
  [[ "$(plutil -extract status raw "$work/notarization.plist")" == Accepted ]]
  xcrun stapler staple "$work/$dmg"
  xcrun stapler validate "$work/$dmg"
fi
ditto "$app" "$out/$scheme.app"
mv -f "$work/$dmg" "$out/$dmg"
finished=1
echo "$out/$dmg"

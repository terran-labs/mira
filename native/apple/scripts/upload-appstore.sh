#!/bin/bash
set -euo pipefail
scheme=${1:?Supply Mira or Mira Beta}
platform=${2:?Supply iOS, macOS or visionOS}
case "$scheme" in Mira|"Mira Beta") ;; *) echo "Unknown scheme" >&2; exit 2 ;; esac
case "$platform" in macOS|iOS|visionOS) ;; *) echo "Unknown platform" >&2; exit 2 ;; esac
raw_version=${3:-${MIRA_VERSION:-}}
version=${raw_version#v}
version_args=()
if [[ -n "$version" ]]; then
  if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
    echo "Expected vMAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH, got: $raw_version" >&2
    exit 2
  fi
  version_args+=(MARKETING_VERSION="$version")
fi
: "${APPLE_TEAM_ID:?}" "${ASC_KEY_PATH:?}" "${ASC_KEY_ID:?}" "${ASC_ISSUER_ID:?}"
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
auth=(-allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH"
  -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
xcodebuild -project "$root/Mira.xcodeproj" -scheme "$scheme" -configuration Release \
  -destination "generic/platform=$platform" -archivePath "$work/Mira.xcarchive" \
  -derivedDataPath "$work/derived" DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic \
  "${version_args[@]}" "${auth[@]}" archive
options="$work/ExportOptions.plist"
plutil -create xml1 "$options"
plutil -insert method -string app-store-connect "$options"
plutil -insert destination -string upload "$options"
plutil -insert teamID -string "$APPLE_TEAM_ID" "$options"
plutil -insert signingStyle -string automatic "$options"
plutil -insert manageAppVersionAndBuildNumber -bool YES "$options"
xcodebuild -exportArchive -archivePath "$work/Mira.xcarchive" -exportOptionsPlist "$options" \
  -exportPath "$work/export" "${auth[@]}"

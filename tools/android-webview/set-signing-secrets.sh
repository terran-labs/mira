#!/bin/bash
# Give GitHub Actions the Android signing key that make-signing-key.sh made (#1111).
#   tools/android-webview/set-signing-secrets.sh ~/mira-android-key
#
# gh reads each value from its file on standard input and encrypts it before sending. This prints the
# certificate's fingerprint and the secrets' names only.
set -euo pipefail
unset CDPATH GH_DEBUG DEBUG
repo=terran-labs/mira

refuse() {
    echo "set-signing-secrets: $1" >&2
    exit 1
}

[ $# -eq 1 ] && [ -d "$1" ] || refuse 'give the folder make-signing-key.sh wrote'
cd -- "$1"

# The keystore goes last: the workflow refuses to build without it, so a run that stops halfway
# leaves nothing usable and can simply be run again.
secrets='ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD ANDROID_KEYSTORE_BASE64'
for name in $secrets; do
    [ -s "$name" ] || refuse "$name is missing or empty"
done
base64 < mira-release.p12 | tr -d '\n' | cmp -s - ANDROID_KEYSTORE_BASE64 ||
    refuse 'ANDROID_KEYSTORE_BASE64 is not mira-release.p12'
cmp -s ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_PASSWORD || refuse 'the two passwords differ'
# This opens the store with the password about to be uploaded, and reads only the certificate.
fingerprint=$(/usr/bin/openssl pkcs12 -in mira-release.p12 -nokeys \
    -passin file:ANDROID_KEYSTORE_PASSWORD 2>/dev/null |
    /usr/bin/openssl x509 -noout -fingerprint -sha256) || refuse 'the password does not open the store'
[ "$fingerprint" = "$(/usr/bin/openssl x509 -in certificate.pem -noout -fingerprint -sha256)" ] ||
    refuse 'the store and certificate.pem do not match'

# A second key would lock every installed app out of its updates. Never replace one from here.
existing=$(gh secret list --repo "$repo" --json name --jq '.[].name')
if grep -qx ANDROID_KEYSTORE_BASE64 <<< "$existing"; then
    refuse "$repo already has a signing key"
fi

echo "Certificate SHA-256 fingerprint: ${fingerprint#*=}"
for name in $secrets; do
    gh secret set "$name" --repo "$repo" < "$name"
done

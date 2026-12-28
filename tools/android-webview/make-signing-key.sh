#!/bin/bash
# Make the one key that signs both Android apps, cc.mira.app and cc.mira.beta (#1111).
#   tools/android-webview/make-signing-key.sh ~/mira-android-key
# The folder must be new or empty, and outside every git checkout.
#
# Run it once, ever. Android accepts an update only from the key that signed the installed app, so a
# second key means every player uninstalls first, and a lost key cannot be made again.
#
# It prints the certificate's fingerprint and the file names, both public. Passwords go from openssl
# to a file and back to openssl by file name: never a variable, an argument or the screen, so
# `bash -x`, `ps` and shell history have nothing to show. Upload with set-signing-secrets.sh.
set -euo pipefail
umask 077
PATH=/usr/bin:/bin:/usr/sbin:/sbin
unset CDPATH OPENSSL_CONF GIT_DIR GIT_WORK_TREE GIT_CEILING_DIRECTORIES

# Permanent once an app signed with them is installed. The name is public inside every APK.
bits=4096
days=10958 # 30 years
organisation='Terran Labs'
common_name=Mira
key_alias=mira # Only a label in the store, in lower case because Java lowercases it.

refuse() {
    echo "make-signing-key: $1" >&2
    exit 1
}

[ $# -eq 1 ] && [ -n "$1" ] || refuse 'give one folder for the key, for example ~/mira-android-key'

# Settle where the files would go before creating anything there.
if [ -d "$1" ]; then
    dir=$(cd -- "$1" && pwd -P)
    contents=$(ls -A -- "$dir")
    [ -z "$contents" ] || refuse "$dir is not empty. A key may already be there"
    nearest=$dir
elif [ -e "$1" ] || [ -L "$1" ]; then
    refuse "$1 is not a folder"
else
    nearest=$(cd -- "$(dirname -- "$1")" && pwd -P) || refuse 'the folder above it does not exist'
    dir=${nearest%/}/$(basename -- "$1")
fi
above=$nearest
while :; do
    [ ! -e "${above%/}/.git" ] || refuse "$dir is inside the git checkout $above"
    [ "$above" != / ] || break
    above=$(dirname -- "$above")
done
# The walk above misses a bare repository, which has no .git entry.
if git -C "$nearest" rev-parse --git-dir >/dev/null 2>&1; then
    refuse "$dir is inside a git repository"
fi

[ -d "$dir" ] || mkdir -- "$dir"
chmod 700 "$dir"
# A shared folder on macOS can hand its access list down to new files, past their mode.
if [ "$(uname)" = Darwin ]; then chmod -N "$dir"; fi
cd -- "$dir"

# noclobber makes this first write fail if another run got here first, before the clean up below
# could remove that run's files.
set -C
: > working.log
finished=0
clean_up() {
    local status=$?
    rm -f working.cnf working-key.pem
    if [ "$finished" -ne 1 ]; then
        [ ! -s working.log ] || cat working.log >&2
        rm -f mira-release.p12 certificate.pem ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD \
            ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD
        echo 'make-signing-key: stopped before the end. No key was kept' >&2
        # On an unset variable the bash on macOS stops the script but gives this trap 0 (#1187).
        [ "$status" -ne 0 ] || status=1
    fi
    rm -f working.log
    exit "$status"
}
trap clean_up EXIT
trap 'exit 1' HUP INT TERM

# 256 random bits. A PKCS12 store wants one password for the store and the key. Two files, because
# openssl given one file twice reads the second password from its second line.
openssl rand -hex 32 2>>working.log | tr -d '\n' > ANDROID_KEYSTORE_PASSWORD
grep -Eqx '[0-9a-f]{64}' ANDROID_KEYSTORE_PASSWORD || refuse 'openssl gave no password'
cp ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_PASSWORD
printf '%s' "$key_alias" > ANDROID_KEY_ALIAS

# Its own settings, so the certificate does not depend on this machine's openssl.cnf.
cat > working.cnf <<EOF
[req]
prompt = no
distinguished_name = name
x509_extensions = extensions
[name]
O = $organisation
CN = $common_name
[extensions]
subjectKeyIdentifier = hash
EOF
openssl req -x509 -sha256 -newkey "rsa:$bits" -days "$days" -config working.cnf \
    -keyout working-key.pem -passout file:ANDROID_KEY_PASSWORD -out certificate.pem 2>>working.log
openssl pkcs12 -export -name "$key_alias" -inkey working-key.pem -in certificate.pem \
    -keypbe AES-256-CBC -certpbe AES-256-CBC -macalg sha256 \
    -passin file:ANDROID_KEY_PASSWORD -passout file:ANDROID_KEYSTORE_PASSWORD \
    -out mira-release.p12 2>>working.log
base64 < mira-release.p12 | tr -d '\n' > ANDROID_KEYSTORE_BASE64

# Open the store again and prove the key inside is the certificate's. The key stays encrypted.
stored=$(openssl pkcs12 -in mira-release.p12 -nocerts -passin file:ANDROID_KEYSTORE_PASSWORD \
    -passout file:ANDROID_KEY_PASSWORD 2>>working.log |
    openssl pkey -passin file:ANDROID_KEY_PASSWORD -pubout 2>>working.log)
certified=$(openssl x509 -in certificate.pem -noout -pubkey 2>>working.log)
[ -n "$stored" ] && [ "$stored" = "$certified" ] || refuse 'the store does not hold the key it should'
fingerprint=$(openssl x509 -in certificate.pem -noout -fingerprint -sha256 2>>working.log)

finished=1
echo "Certificate SHA-256 fingerprint: ${fingerprint#*=}"
echo "Files in $dir:"
printf '  %s\n' mira-release.p12 certificate.pem ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD \
    ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD

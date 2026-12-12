#!/bin/sh
# One bounded job: serve the fix build's dist on a private port, take plain-play stills with the driver, stop the server.
PORT=5389
cd /private/tmp/mira-535-film603 || exit 1
node tools/serve-stable.mjs --dir /private/tmp/mira-535-film603 --port $PORT > /tmp/mira-535-driver/plain-serve.log 2>&1 &
SPID=$!
echo "serve pid $SPID"
i=0; while [ $i -lt 60 ]; do grep -q listening /tmp/mira-535-driver/plain-serve.log && break; sleep 1; i=$((i+1)); done
timeout 900 node /tmp/mira-535-driver/driver.mjs "http://beta.localhost:$PORT/" scout "$1" "$2"
RC=$?
kill $SPID 2>/dev/null; sleep 2; kill -9 $SPID 2>/dev/null
echo "driver exit $RC"

#!/bin/sh
# Both scenes, one heavy job: each run.sh starts and stops its own vite.
VW=1920 VH=1080 /tmp/mira-535-driver/run.sh scene /private/tmp/mira-535-camera-choreo/tools/scenes/cinema/formation-pass.json /tmp/mira-535-frames/formation-pass
VW=1920 VH=1080 /tmp/mira-535-driver/run.sh scene /private/tmp/mira-535-camera-choreo/tools/scenes/cinema/rim-run.json /tmp/mira-535-frames/rim-run

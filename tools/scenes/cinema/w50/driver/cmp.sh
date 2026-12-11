#!/bin/sh
# cmp.sh <master-stills-name> <draft-sheet-tag>: draft sheet above, master stills below.
M=/Users/vtn/Movies/MiraWeekly/weeks/2026-W50; F=/opt/homebrew/bin/ffmpeg
$F -loglevel error -y -i $M/masters/stills/$1-start.png -i $M/masters/stills/$1-mid.png -i $M/masters/stills/$1-end.png -filter_complex "[0]scale=640:-1[a];[1]scale=640:-1[b];[2]scale=640:-1[c];[a][b][c]hstack=3[m];[3]scale=1920:-1[d];[d][m]vstack" -i $M/drafts/$2-sheet.png /tmp/mira-535-driver/cmp-$1.png 2>/dev/null || \
$F -loglevel error -y -i $M/masters/stills/$1-start.png -i $M/masters/stills/$1-mid.png -i $M/masters/stills/$1-end.png -i $M/drafts/$2-sheet.png -filter_complex "[0]scale=640:-1[a];[1]scale=640:-1[b];[2]scale=640:-1[c];[a][b][c]hstack=3[m];[3]scale=1920:-1[d];[d][m]vstack" /tmp/mira-535-driver/cmp-$1.png
echo /tmp/mira-535-driver/cmp-$1.png

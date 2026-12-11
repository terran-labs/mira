#!/bin/sh
# sheet.sh <clip.mp4> <shot-name>: three stills (start, middle, end) and a contact sheet beside the clip.
CLIP="$1"; NAME="$2"; F=/opt/homebrew/bin/ffmpeg; P=/opt/homebrew/bin/ffprobe
DIR=$(dirname "$CLIP")
D=$($P -v error -show_entries format=duration -of csv=p=0 "$CLIP")
MID=$(echo "$D / 2" | bc -l); END=$(echo "$D - 0.2" | bc -l)
$F -loglevel error -y -ss 0.2 -i "$CLIP" -frames:v 1 "$DIR/$NAME-start.png"
$F -loglevel error -y -ss "$MID" -i "$CLIP" -frames:v 1 "$DIR/$NAME-mid.png"
$F -loglevel error -y -ss "$END" -i "$CLIP" -frames:v 1 "$DIR/$NAME-end.png"
$F -loglevel error -y -i "$DIR/$NAME-start.png" -i "$DIR/$NAME-mid.png" -i "$DIR/$NAME-end.png" \
  -filter_complex "[0]scale=640:-1[a];[1]scale=640:-1[b];[2]scale=640:-1[c];[a][b][c]hstack=3,drawbox=x=853:y=0:w=214:h=360:color=white@0.5:t=2" "$DIR/$NAME-sheet.png"
echo "$DIR/$NAME-sheet.png ($D s)"

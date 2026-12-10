# The recurring shot

`ring-crane.json` (16:9) and `ring-crane-vertical.json` (9:16) are filmed **unchanged, every week
of the year**, so 52 clips side by side show the game changing and nothing else. Do not edit
either file. If a week's build cannot film them as written, record that in `log.tsv` and say why;
do not adjust the scene to suit.

Chosen by the owner on 10 December 2026 (candidate C of three).

## Commands

Draft (1920x1080, or 1080x1920 for the vertical) and master (3840x2160 or 2160x3840, 60 fps,
16 sub-frames, ProRes 422 HQ), one at a time, from a checkout whose `dist/` is built:

    /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema.mjs --scene tools/scenes/cinema/recurring/ring-crane.json --draft --out /Users/vtn/Movies/MiraWeekly/recurring/<YYYY-Www>/drafts
    /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema.mjs --scene tools/scenes/cinema/recurring/ring-crane.json --out /Users/vtn/Movies/MiraWeekly/recurring/<YYYY-Www>

The vertical: the same two lines with `ring-crane-vertical.json`. Then add a line to `log.tsv`.

## What is fixed

| What | Value |
|---|---|
| World | `alpine`, seed `7` |
| Place | the ring-gate monument at (-509, 4.9, -603), its paved road from the north-east, the sea behind |
| Weather | `weather=0` (clear) in the address; no other weather or fog setting |
| Clock | `dayLength` 0 (held); `timeOfDay` 21.414, which is local 16:00 at the 16:9 camera's start (x = -462: `16.0 - 24 * x / 2048`, wrapped). The vertical uses the same value. Sun about 25 degrees up, to the camera's left, so the ring's shadow rakes right |
| Capture | `epoch` 2026-12-09T00:00:00Z, `random` recurring-ring-crane, preroll 1 s, quality 5 (Ultra), 60 fps, 10 s, motion blur 16 sub-frames at 180 degrees |
| Vehicle | one bot buggy (bot 0; its colour, hsl(15, 85%, 55%), is set by its index), `bots.tagBeams` off, `bots.freeSpirit` 0. Placed at (-452, -530) on the road facing (-463, -543) at 12 m/s, then waypoints along the road (-463, -543), (-473, -556), (-488, -575), (-502, -594), through the ring (-509, -603), and on to (-517, -617), (-523, -627), at 12 m/s. It passes through the ring at about 7.5 s |
| 16:9 camera | free path, eased in and out, ground and liquid safety on (1 m): from 46 m above the surface at (-462, -486), aimed at (-509, 7, -603), field of view 40, to 16 m above the surface at (-487, -541), aimed at (-512, 6, -609), field of view 36, over 10 s |
| 9:16 camera | the same, but on the road's axis so the road runs up the middle of the tall frame: from 46 m at (-441.9, -516.1) to 16 m at (-471.2, -554.0), fields of view 52 to 48 |
| Player | the player's own vehicle stays at its spawn pad, far out of frame |

## What may change from week to week without the game changing

- **Clouds.** The cloud volumes are not identical run to run, or between a draft and a master
  (seen on 10 December 2026: same shot, different cloud shapes). Clouds in the upper frame and
  behind the peaks will differ every week.
- **Haze.** The milky ground mist over the midground is the world's own fog; its density can
  shift with weather code changes rather than a change to this place.
- **The bot's line.** The buggy is driven by its pilot along fixed waypoints at a fixed speed;
  a change to the ground pilot's steering moves it a little on the road. That is the game changing,
  but not the world.
- **Exposure.** Auto exposure resets at capture start (585814773); a change to the exposure code
  changes brightness without the place changing.

## Log

`log.tsv`: one line a week, with the ISO week, the date filmed, the game version and the commits
(this branch's scene commit and the capture code it ran on), and the clip files.

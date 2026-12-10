# Weekly video, 2026-W50 (2 to 9 December 2026)

Scene files for the first weekly Mira video. Render a draft with

    /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema.mjs --scene tools/scenes/cinema/w50/<file> --draft --out /Users/vtn/Movies/MiraWeekly/weeks/2026-W50/drafts

and a master without `--draft`. Every scene is 3840x2160 at 30 fps, Ultra, with one draw a frame
(`motionBlur` false, for drafts; turn it on for masters). Each file's `about` says what shipped
feature it shows (with the day it reached players) and where a centre 9:16 crop should sit.

Hours are set as `timeOfDay` for the camera's own longitude: the local hour on screen is
`timeOfDay + 24 * x / 2048` at the camera's x (see ../README.md, Sun and sky). Weather is held
clear with `"query": { "weather": "0" }` where it matters.

| File | World | Shot |
|---|---|---|
| 01-cold-open.json | archipelago 7 | A jet climbs through the dawn cloud deck into sunlight. |
| 02-kelp.json | archipelago 7 | The hovercraft submarine glides through kelp on the north shelf. |
| 03-surface.json | archipelago 7 | Crane up from the kelp bed through the surface to the island. |
| 04-night.json | alpine 7 | Night push-in over wildflowers to a buggy, aurora over the monolith. |
| 05-cave.json | volcanic 7 | A buggy drives out of the world's cavern into daylight. |
| 06-mars.json | ares 7 (Mars) | A buggy crosses rippled dunes under a low sun. |
| 08-orbit.json | archipelago 7 | High orbit drift over the planet and its weather fronts. |
| 09-omega.json | archipelago 7 | Omega charges down the beach into the sea. |
| 10a-ramps.json | archipelago 7 | Two buggies jump the monolith ramp pair side by side. |
| 10b-jets.json | archipelago 7 | A jet vee skims the sea toward a low camera. |
| 11-rim-run.json | archipelago 7 | Four buggies crest the crater road toward a low camera. |
| 12-showpiece.json | archipelago 7 | 35 s: seabed, surface, hills, a hillside cave and the crater lake in one move; ends rising over the crater. |
| 13-recurring.json | archipelago 7 | The recurring shot (below). |

Jets cannot pass low over the crater (12): the jet pilot holds at least 14 m over the highest ground it scans 270 m ahead and 45 degrees to each side, so near the crater's cones a vee flies up into the cloud deck. A timeline altitude that overrides that floor would be an engine change.

Not filmed: The Forge (07). It opens inside the lobby's Sun from `?forge`, while a capture always
autoplays into a world, so no scene setting reaches it; it needs a capture or engine change.

## The recurring shot (13-recurring.json)

Filmed every week of the year, unchanged, to show the game changing. Do not edit the file; copy
it into each week's folder as it is.

- World: `planet` archipelago, `seed` 7, the player's `vehicle` buggy, `bots.count` 0, weather
  query `weather=0`.
- Clock: `timeOfDay` 16.35 (local 16:00 at x = -30), `dayLength` 0, `epoch`
  2026-12-09T00:00:00Z, `random` w50-recurring, preroll 1 s, 12 s at 30 fps.
- Vehicle: the player placed by the timeline at (-30, surface + 0.8, 6) on the north beach,
  heading 90 degrees (nose to -x), with no speed.
- Camera: an orbit about the fixed point (-30, surface, 6): radius 16 m, 4 m up, bearing -35 to
  25 degrees (heading convention, 0 faces -Z) eased in and out over 12 s, aimed 1.4 m above the
  point, field of view 40.
- In frame: the buggy side-on, the beach and grass, the sea behind it, the island's hills to one
  side and the sky.

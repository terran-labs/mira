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
| 02-kelp.json | alpine 7 | The hovercraft submarine glides through kelp on the north shelf. |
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
| 13-recurring.json | archipelago 7 | First recurring shot, rejected; replaced once a vantage is chosen (below). |
| 14-mushrooms.json | alpine 7 | A buggy drives through a stand of giant mushrooms. |
| 15-thermal.json | alpine 7 | Crane up a thermal column at low sun. Did not read on camera. |
| 16-breach.json | alpine 7 | Hovercraft dive and breach. The dive did not happen. |
| *-vertical.json | as their 16:9 shot | Native 1080x1920 framings of 01, 04, 05, 06, 08, 11 and 14 for the teaser. |

Jet height is now set by cue (`clearance`, `floor`, `fixedAltitude`; ../README.md, Jet height): 10b flies at 8 m over the sea. The showpiece (12) ends on the crater lake and has no jets yet.

Not filmed: The Forge (07). It opens inside the lobby's Sun from `?forge`, while a capture always
autoplays into a world, so no scene setting reaches it; it needs a capture or engine change.

## The recurring shot

Not settled. 13-recurring.json (a parked buggy on the archipelago beach) was rejected as unable
to show a year of change. Three candidate vantages on alpine seed 7's ring-gate monument at
(-509, -603), each with terrain, water, sky, grass and the landmark in frame, are stills in the
drafts folder (recurring-candidate-A/B/C). Once one is chosen it becomes a fixed crane with a
vehicle driving the paved road through the ring, documented here to be reproduced exactly.

# Cinema scene fragments

Scripted shots for capture mode (issue 535). Each file is one shot: the world it is filmed in,
its length, a camera path and a bot timeline. The capture tool (`tools/cinema.mjs`) passes the
two parts to the game, in the same step so they share a start time:

```js
window.mira.bots.choreo.play(scene.bots)   // src/bots/choreo.ts
window.mira.camera.playPath(scene.camera)  // src/core/CameraPath.ts
```

Both run on simulation time (`Game.time`), never wall time, so a shot rendered at one frame a
second is the same shot as one played at 60. Both throw a `TypeError` naming the bad field
before anything moves. `world.params` are parameter registry values to set before filming
(the time of day here). No rendered media belongs in this folder.

| File | World | Shot |
|---|---|---|
| `rim-run.json` | volcanic, seed 7 | Four buggies climb the last of the summit road and crest the caldera rim toward a low camera on the rim road. |
| `formation-pass.json` | badlands, seed 7 | Three jets in a vee cross at mesa-top height while the camera cranes up from a mesa beside their line. |

Both were checked in headed Chrome on 9 December 2026 against `cinema/camera-choreo`. Badlands
has no open corridor below about 170 m (every 640 by 400 m strip holds a mesa that high), so its
jets fly at 200 m: the jet pilot holds 20 m over the highest ground it sees ahead and to either
side, and lower lines there make it climb.

## Places

Anywhere a place is asked for: `[x, y, z]`, `[x, z]` (on the surface, ground or liquid,
whichever is higher), `{ "x", "z", "up" }` (metres above the surface) or a landmark:

```json
{ "landmark": "road", "road": "volcano", "along": -40, "right": 2.5, "up": 1 }
```

| Landmark | Where |
|---|---|
| `origin` | (0, 0) |
| `summit` | the main volcano's caldera centre (`Terrain.summit`) |
| `rim` | the caldera rim at `bearing` |
| `landing` | where the summit road arrives on the rim |
| `spawn` | spawn pad `index` |
| `road` | `along` metres along the first road of kind `road` (default `volcano`); negative counts from its far end, so `-1` is the top of the summit road and `0` its foot |

`bearing` is degrees in the heading convention (0 faces -Z, 90 faces -X). `out` moves along
the bearing (from the rim, for `rim`), `right` across it, `up` lifts off the surface, `y` sets
an absolute height. On a `road` the bearing is the road's direction of travel at that point.
Landmarks are resolved once, when the path or timeline starts.

## Camera path (`camera`)

```json
{
  "shots": [
    { "at": 0, "type": "track", "subject": 0, "frame": "world",
      "keys": [ { "t": 0, "position": [10, 5, 0], "aim": [0, 1, 0], "fov": 40, "roll": 0, "ease": "inOut" } ] }
  ],
  "duration": 10,
  "end": "hold",
  "safety": { "ground": true, "liquid": true, "clearance": 0.6 },
  "fov": 50
}
```

One shot may be written at the top level instead of in `shots` (`type`, `subject`, `keys`...).
Shots cut in hard at `at` seconds. Key times `t` are seconds from the start of their shot.

| Type | Needs | The lens | Looks at |
|---|---|---|---|
| `free` | `position`, `target` keys | `position` | `target` |
| `follow` | `subject`, `offset` keys | subject + `offset` ([right, up, back] in `frame`) | subject + `aim` |
| `orbit` | `center` or `subject`, `radius` keys | centre + `radius` at bearing `angle`, `height` up | centre + `aim`, or `target` |
| `track` | `subject`, `position` keys | `position` (fixed with one key, moving with more) | subject + `aim` |

- `subject`: `"player"`, a bot index, or `{ "bot": n }`. `frame` for `offset` and `aim`:
  `heading` (the subject's yaw only; the default for `follow`), `vehicle` (its full
  orientation) or `world` (the default otherwise).
- Position-like keys (`position`, `target`, `offset`, `aim`) run through a Catmull-Rom spline at
  even pace; `fov` (degrees, vertical), `roll` (degrees, positive banks left), `radius`, `height`
  and `angle` ease in and out of each key. A key's `ease` (`linear`, `in`, `out`, `inOut`) sets
  the timing of the segment that leaves it.
- `end`: `hold` keeps the last pose until `camera.stopPath(blendSeconds)`; `release` hands back to
  the chase camera when `duration` is up.
- `safety`: `true` (default), `false`, or per surface. Ground safety keeps the lens `clearance`
  above the ground (`camera.pathClearance`, 0.6 m, when not given). Turn `liquid` off to film
  under water or to crane up through the surface.
- `playPath(path, { at })` takes the start's simulation time (default now) and returns
  `{ duration, shots }`. `camera.pathActive` and `camera.pathTime` report on it.

## Bot timeline (`bots`)

```json
{
  "bots": 3,
  "kinds": ["jet", "jet", "jet"],
  "player": false,
  "end": 9,
  "cues": [
    { "t": 0, "bot": [0, 1, 2], "place": [ { "at": [0, 200, 0], "heading": -45, "speed": 45 } ] },
    { "t": 0, "bot": 0, "do": "waypoints", "speed": 45, "points": [[100, 200, -100]], "until": 9 },
    { "t": 0, "bot": [1, 2], "do": "formation", "leader": 0, "shape": "vee", "spacing": 14 }
  ]
}
```

- `bots`: capture mode. Exactly this many bots, whatever the graphics level or measured frame
  cost, simulated on this client even when networking says another client hosts them, and all
  present at once with no arrival cloud, so every bot is in the first frame. It stays on after
  the timeline ends; `bots.choreo.release()` gives the fleet back to the room.
- `kinds`: the vehicle each bot index is built as.
- A cue fires in the first physics step at or after its `t`. `bot` is an index, a list, `"all"`,
  or `"player"`, which may only be placed and only when the timeline says `"player": true`.
- `kind` swaps that bot's vehicle. `place` puts it at `at`, facing `heading` (degrees) or `face`
  (a place), `up` metres above the surface when `at` has no height (default 1.2), moving at
  `speed` along its heading or at `velocity` [x, y, z]. With several bots, give one place each.
- `do`, until `until` (seconds from the timeline's start; default its end):

| `do` | Fields | What the bot does |
|---|---|---|
| `waypoints` | `points`, `speed`, `loop`, `altitude` | drives or flies through the places in order, then stops at the last (or loops). Jets hold each point's height when it gives one, else `altitude` above the surface (default 40) |
| `formation` | `leader`, `shape` (`vee`, `line`, `echelon`, `column`), `slot`, `spacing`, `side`, or `offset` | holds a slot behind the leader: [right, up, back] metres in the leader's heading frame. Jets fly it through the jet pilot's formation flight |
| `follow`, `chase`, `avoid` | `target` | the brain's own directives |
| `goto` | `at`, `radius` | drives there and stays |
| `stay` | | brakes where it is |
| `free` | | back to its own mind now |

When the timeline ends, every bot it directed goes back to its own mind. A directed bot is not
hopped back to a pad for being slow or far from home; a broken state (below the world, a
non-finite pose) is still recovered. `play` returns `{ end, cues, bots }`; `stop()` ends the
timeline early; `choreo.active` and `choreo.time` report on it.

Formation spacing, catch-up and waypoint reach are on the parameter registry
(`bots.choreo.spacing`, `bots.choreo.catchUp`, `bots.choreo.reach`).

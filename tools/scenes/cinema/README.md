# Cinema scene fragments

Scripted shots for capture mode (issue 535). Each file is one shot: the world it is filmed in,
its length, a camera path and a bot timeline. The capture tool (`tools/cinema.mjs`) passes the
two parts to the game, in the same step so they share a start time:

```js
await window.mira.bots.choreo.play(scene.bots)   // src/bots/choreo.ts, loaded on first play
await window.mira.camera.playPath(scene.camera)  // src/core/CameraPath.ts, loaded on first play
```

Both run on simulation time (`Game.time`), never wall time, so a shot rendered at one frame a
second is the same shot as one played at 60. Both throw a `TypeError` naming the bad field
before anything moves. `world.params` are parameter registry values to set before filming
(the time of day here). No rendered media belongs in this folder.

| File | World | Shot |
|---|---|---|
| `rim-run.json` | volcanic, seed 7 | Four buggies climb the last of the summit road and crest the caldera rim toward a low camera on the rim road. |
| `formation-pass.json` | archipelago, seed 7 | Three jets in a vee run along the main island's north coast at about 36 m, past a camera 120 m out to sea, with the shore hills behind them. |

Both were checked in headed Chrome on 9 December 2026 against `cinema/camera-choreo`.

Left to itself, the jet pilot sets how low a jet flies (a cue can set it instead: Jet height, below): it holds at least 14 m
(or half its `altitude`) over the highest ground or water it scans up to about 270 m ahead
and 45 degrees to either side, and climbs over anything higher. A low pass therefore needs an
open line, or a cue's `clearance`: over open sea the floor is the water's surface, so jets hold about 22 m (measured on
archipelago 7); 150 m off a coast whose land reaches 18 m they hold about 36 m. On badlands
seed 7 every 640 by 400 m strip holds a mesa of at least 166 m, so its jets fly at about 200 m.

## Which build to film (set 10 December 2026)

The owner, 10 December 2026, after a week's shots turned out to come from a two-day-old main with
production defaults: "you need to film this episode from the absolute latest beta code." Until the
coordinator says otherwise:

- **Before every filming session**, fetch origin and read the latest line of
  `release-notes/betas.tsv` (version and commit), and check https://beta.mira.cc/build.json for a newer one.
  Film from that beta's commit with the capture changes merged on top, never from unshipped work on
  `main` above it, and never from an older build. If `origin/main` is ahead of the beta, film the beta.
- **Film with the beta channel's defaults.** The channel comes from the page's hostname alone
  (`shared/channel.ts`): `--channel beta` (or `"channel": "beta"` in a scene) serves the capture at
  `beta.localhost`, which Chrome resolves to this machine, so every `betaDefault` applies through the
  game's own runtime path. Use a fresh browser profile and a fresh room (the tool does both) and check
  the effective settings it prints (for example `world.spaceBases` 1 on the beta).
- **Every render states its build.** The tool prints the game version, source commit and channel when it
  starts, stores them in the clip's record, and refuses to render when it cannot state them (no
  `build.json` in `dist/`). Manifests and `recurring/log.tsv` carry the same three.
- **Drafts wear their version.** A draft has the version, commit and channel in a corner so a stale build
  is visible at a glance. Masters never do.
- Nothing filmed on an older build goes into a video.

## Sun and sky

A scene sets the sun through `world.params`. Three settings decide what the camera sees:

- `sun.dayLength`: `0` stops the clock. Anything else moves the hour with the room's clock, which
  is wall time, so a capture would drift. Always set `0` for a shot.
- `sun.timeOfDay`: the hour at x = 0. The hour on screen is local: it is
  `sun.timeOfDay + 24 * x / size * sun.spatialScale`, wrapped to 0 to 24, at the camera's x
  (`size` is the world's tile, 2048 m on these worlds; `sun.spatialScale` is 1 by default). A
  camera at x = 465 sees the sun 5.4 hours later than one at x = 0. To film at local hour H,
  set `sun.timeOfDay` to `H - 24 * x / size` for the camera's x. Setting it moves
  `sun.dayEpoch` with it; never set the epoch by hand.
- Latitude comes from z (`-sun.tilt * sin(2 pi z / size)`), so the sun is lower toward the
  world's north and south edges.

What the sky looks like at a given sun height is the world's own. Measured on 9 December 2026
at the scenes' cameras (the sun's height is the sky's `sunDirection.y`, 1 overhead, 0 on the
horizon):

| World | Local hour | Sun height | Sky |
|---|---|---|---|
| volcanic 7, rim camera | about 12 | 0.996 | brown, stars visible |
| volcanic 7, rim camera | about 15 | 0.70 | brown, stars visible, ground lit, cast shadows |
| volcanic 7, rim camera | about 18.3 | -0.24 | night |
| archipelago 7, sea camera | about 14.5 | 0.78 to 0.83 | blue, clouds |

So stars on volcanic are its sky, not night: check the sun's height, not the stars. Sunset
there comes before local 18.3. The first renders of both scenes set `sun.timeOfDay` 15.5
without accounting for the camera's x: the rim camera stood at local about 16.6, and the
badlands camera at x 196 to 262, local 18.4 to 18.9. Badlands' own sunset hour was not measured.

The two scenes set `sun.dayLength` 0 and: rim run `sun.timeOfDay` 13.95 (about 15:00 local at
its camera, x about 90), formation pass 15.7 (about 14:30 local at its camera, x about -100).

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
- `playPath(path, { at })` takes the start's simulation time (default now) and returns a promise of
  `{ duration, shots }`. `camera.pathActive` and `camera.pathTime` report on it.

## Camera rig (`"type": "rig"`)

For long smooth moves: slow orbits, cranes, push-ins and Ken Burns drifts (issue 619,
`src/core/cameraRig.ts`). A rig shot is built from layers instead of keys, and mixes freely with
the older shot types in `shots`.

| Field | What it does |
|---|---|
| `path` | Places the lens travels through, on a smooth spline (centripetal Catmull-Rom). |
| `along` | Share of the path's length travelled, 0 to 1, over time. Default: the whole path over `duration`, easing out and in. |
| `orbit` | `{ radius, height, angle, frame }` round `subject` (the rig's, or its own) or a `center`. `angle` is a bearing in degrees, or with `"frame": "heading"` degrees from where the subject points (0 ahead, 90 its left, 180 behind). |
| `follow` | `{ offset }`: [right, up, back] metres from the subject in its heading `frame` (or `"world"`). |
| `crane` | Metres added straight up. |
| `dolly` | Metres moved toward the look point (never past it). |
| `look` | `{ subject }`, `{ at: place }` or `{ path, along }`; `aim` metres added (default 0.8 up on a vehicle); `smooth` seconds (default 0.25). |
| `fov` or `focal` | The lens: vertical degrees, or millimetres on a full-frame camera (35 is about 38 degrees, 50 about 27). |
| `roll` | Degrees, positive banks left. |
| `smooth` | Seconds an orbit or follow takes to settle on its moving subject (default 0.2; 0 is exact). |
| `handheld` | `true` or `{ amount, seed, speed }`: a fraction of a degree of slow drift (default 0.4 degrees, seeded, off unless given). |
| `duration` | Seconds the shot lasts; default the last key of any curve. |

Exactly one of `path`, `orbit` or `follow` places the lens; `crane` and `dolly` add to it.
Every number above can be a constant or a **curve**: keys `[[t, value], ...]` in seconds of the
shot (vectors for `follow.offset` and `look.aim`). Curves are smooth through every key without
stopping, never overshoot a key, and ease out of the first key and into the last. To start or
end already moving, write `{ "keys": [...], "start": "moving" }` (or `"end"`). With a scene
`lead`, the camera's timeline starts inside the preroll too, so a move that begins at t 0 is
already under way on the first recorded frame. Key times are timeline times: with `"lead": 1.5`
the first recorded frame is t 1.5, so key the move to the end of the film (lead + duration). After
its last key a rig holds its last values and keeps following its subject.

A moving subject is followed by a critically damped spring that also matches the subject's
speed: suspension bounce is filtered, a car at speed stays framed without lag, and nothing
snaps when a subject jumps. The smoothing steps at a fixed 240 Hz on the shot's clock, so the
same scene gives the same take at any frame rate.

A slow orbit that tightens on a moving vehicle, from behind its left shoulder round to ahead of
it on the left, keeping clear of anything following it:

```json
"camera": {
  "type": "rig", "subject": 0,
  "orbit": { "frame": "heading", "radius": [[0, 28], [6, 9]], "height": [[0, 7], [6, 2.5]], "angle": [[0, 150], [6, 70]] },
  "focal": [[0, 30], [6, 45]]
}
```

A crane up and over: from low behind the vehicle, rising over it and coming down ahead of it
while it drives on, looking at it throughout:

```json
"camera": {
  "type": "rig", "subject": "player",
  "follow": { "offset": [[0, [0, 1.5, 10]], [4, [2, 6, 0]], [8, [0, 3, -12]]] },
  "crane": [[0, 0], [4, 16], [8, 0]],
  "look": { "smooth": 0.4 },
  "fov": 45
}
```

For a move through fixed places (a Ken Burns drift across a landscape), give world places as a
`path` and what to look at: `"path": [[x, y, z], ...], "look": { "at": [x, y, z] }`, or a second
`"look": { "path": [...] }` that drifts with it.

A follow that eases into a push-in: behind and above the vehicle for two seconds, then moving in
low and close, with a dolly for the last metres and a lens pull:

```json
"camera": {
  "type": "rig", "subject": 0,
  "follow": { "offset": [[0, [0, 3.5, 14]], [2, [0, 3.5, 14]], [6, [1.2, 1.4, 5]]] },
  "dolly": [[4, 0], [6, 1.5]],
  "focal": [[2, 28], [6, 40]],
  "handheld": { "amount": 0.25, "seed": 3 }
}
```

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
  present at once with no arrival cloud, so every bot is in the first frame. It writes no shared
  or saved setting. `play` refuses it with an error unless this client is offline or alone in
  its room, and it ends by itself if anyone joins. It stays on after the timeline ends;
  `bots.choreo.release()` gives the fleet back to the room, with the line-up it had before.
- `kinds`: the vehicle each bot index is built as. With `bots` they are undone on release;
  without it they are ordinary bot kind overrides and stay.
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
non-finite pose) is still recovered. `play` returns a promise of `{ end, cues, bots }`; `stop()` ends the
timeline early; `choreo.active` and `choreo.time` report on it.

Every place in a timeline, landmarks included, is resolved when `play` is called: a world
without the named road or summit fails there, and the timeline already playing carries on.

## Jet height (`clearance`, `floor`, `fixedAltitude`)

Left alone, the jet pilot keeps at least 14 m over the highest ground it scans ahead and to
either side, so near a volcano a formation is lifted into the cloud deck and over badlands it
cannot fly low at all. A `waypoints` or `formation` cue can set the height itself. Only jets
read it, only while that cue runs: when the cue ends the pilot's own margin returns, and no
bot in ordinary play ever has one.

| Field | With | What the jet does |
|---|---|---|
| `clearance` | `waypoints`, `formation` | flies this many metres over the surface, ground or water, instead of the pilot's 14 m or more. At least 2. |
| `floor` | `clearance` | `"ahead"` (the default): measured from the highest ground the pilot scans ahead and to either side. `"below"`: from the surface directly beneath only, with no scan ahead, no climb over a crest and no turn round a ridge, so a jet can skim a ridge line or a coast. |
| `fixedAltitude` | `waypoints` | holds this world height in metres where a point gives none, with only the surface beneath as a floor (3 m over it). |

```json
{ "t": 0, "bot": 0, "do": "waypoints", "speed": 45, "points": [[100, -300], [100, 300]], "fixedAltitude": 60 }
{ "t": 0, "bot": [1, 2], "do": "formation", "leader": 0, "shape": "vee", "clearance": 6, "floor": "below" }
```

A formation follows its leader's height, so `fixedAltitude` goes on the leader's `waypoints`, and
the followers take a `clearance` low enough to stay with it. A `waypoints` route flown at set
heights (`fixedAltitude`, or points with their own height under a `clearance`) is walked every 8 m
before anything moves, and refused, naming the cue and the place, where it would pass less than
2 m over the ground or water. A route flown relative to the surface needs no check. With
`floor: "below"` nothing looks ahead: a cliff in the jet's path is the scene's to avoid.

## Known limits

- On a round world, `follow` and `orbit` offsets are not bent round the planet's curve; only the
  look target is, as with the existing cinematic pose. Flat worlds are unaffected.
- Left to itself the jet pilot holds 14 m or more over the highest ground it scans; a cue's `clearance`, `floor` and `fixedAltitude` set a jet's height instead (Jet height, above).

Formation spacing, catch-up and waypoint reach are on the parameter registry
(`bots.choreo.spacing`, `bots.choreo.catchUp`, `bots.choreo.reach`).

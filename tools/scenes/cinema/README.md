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

How low a jet can fly is the jet pilot's choice, not the timeline's: it holds at least 14 m
(or half its `altitude`) over the highest ground or water it scans up to about 270 m ahead
and 45 degrees to either side, and climbs over anything higher. A low pass therefore needs an
open line: over open sea it is the water's surface, so jets hold about 22 m (measured on
archipelago 7); 150 m off a coast whose land reaches 18 m they hold about 36 m. On badlands
seed 7 every 640 by 400 m strip holds a mesa of at least 166 m, so its jets fly at about 200 m.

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

## Two clocks (`clocks`): bullet time and speed ramps

A shot runs on two clocks (issue 619), each a rate per second of film: a number, or keys
`[[t, rate], ...]` in recorded seconds, eased between keys like the rig's curves.

```json
"clocks": {
  "world":  [[0, 1], [1.2, 0.05], [2.4, 0], [3.4, 0], [4.2, 1]],
  "camera": 1
}
```

- `world`: physics, vehicles, bot cues, input, effects. 1 is real time, 0.1 a tenth, 0 frozen,
  up to 8 faster. Sub-frames of motion blur cover the world's time, so a frozen world has no
  object blur.
- `camera`: the camera path's own clock (default 1 when `clocks` is given). It keeps its pace
  whatever the world does, so a rig can orbit a frozen moment; ramp it too for a camera that
  slows with the action.
- Clock key times are recorded seconds from the first frame; before it (the preroll and any `lead`)
  both run at real time.
- **Camera keys run on the camera clock, not in recorded seconds.** Rig curves and path keys are
  sampled at camera time = `lead` + the camera rate integrated over the film so far. With a camera
  rate of 0.5, a 10 s shot with lead 2 ends at camera time 7, so a key at 12 is never reached.
  Key the move at camera times (`cameraTimeAt` in `tools/lib/cinema-scene.mjs` converts). The
  capture tool warns `CAMERA KEYS NEVER REACHED` for keys past the camera clock's last frame, and
  warns when the keys end well before it.
- The older `timeScale` keys still work, linear as before, with the camera on world time. Give one
  or the other, not both.

## Real-time drafts (`--realtime`)

For approving action, camera and timing quickly. `node tools/cinema.mjs --scene s.json --realtime`
steps the world exactly as any capture (one fixed step a frame on the capture clock), so cues, the
rig, both clocks, takes and the start-state check behave the same, but each frame goes straight to
the browser's hardware video encoder (WebCodecs; HEVC, or H.264 where HEVC is not offered) with its
exact time, and ffmpeg only copies the stream into `<name>-realtime.mp4`. Nothing is read back to
the CPU, which was most of a stepped draft's frame. It is a draft: 1920 on its long side, the build
stamped in a corner, no motion blur, lens, matte or pixel hashes (`--compare` the takes instead),
and no resumable parts.

## Warm sessions (`tools/cinema-takes.mjs`)

To film several scenes without loading the game for each one:
`tools/heavy.sh node tools/cinema-takes.mjs --takes a.json,b.json,c.json --realtime` (or `--list
scenes.txt`, one path a line). It starts one server and one Chrome on the real GPU, and films each
scene with `cinema.mjs --browser`, attached to the same page. A scene in the same world as the one
before (planet, seed, channel, query and vehicle choice) reuses the loaded game: no loading,
entering or terrain streaming (25 to 77 s a take on 11 December 2026). A scene in another world
sends the page there. Options for the takes (`--realtime`, `--draft`, `--channel`, `--frames`,
`--no-take`, `--allow-start-fault` and others) are handed to every take. A warm take starts its
capture clock, random seed and timeline afresh, but what the page has built carries over, so it is
not byte-identical to the same scene filmed cold; each record says `warm`. A scene that does not
place the player (`start` or a cue) films it wherever the previous take left it.

## Start-state check (every take)

The owner's rule (AGENTS.md, "Filming principle: vehicles are already living in the scene"): no
vehicle may spawn, settle onto its suspension, rock, light its lamps, open its throttle or start
from rest in the first second of recorded frames. The capture tool checks every take
(`tools/lib/cinema-start.mjs`): on each of the first `fps` frames it samples every vehicle's
height, vertical speed, speed, pitch and roll, throttle and lamp brightness. A vehicle averaging
under 0.5 m/s is parked and must not travel more than 0.02 m up and down, move vertically faster
than 0.05 m/s, pitch or roll through more than 0.5 degrees, or change its lamps by more than 5%.
A moving vehicle must not start from rest (under 1 m/s on frame 0, over 3 m/s later) or open its
throttle from idle (under 0.05 on frame 0, over 0.2 later). A vehicle that first appears after
frame 0 is a spawn in view. The rule is about what the viewer sees: a vehicle that is never in
frame during that second is reported "off camera" with its numbers and never faults. Every run prints each vehicle's numbers, pass or fail, and keeps them
in the record's `startState`. A fault prints `START-STATE FAULT` with the vehicle and its numbers,
and the run exits 2 once the film and record are written (`--allow-start-fault` keeps 0). A shot
that is about the start says so: `"allowStart": "the shot is the launch"`, `true`, or
`{ "bot0": "reason" }` per vehicle; the faults stay in the record, marked allowed. The fix for a
fault is a longer `lead` or preroll, so the vehicle is placed and under way before frame 0. The
thresholds are first values (11 December 2026), to be tuned from real takes.

## The scene's settings are the world filmed (every take)

The capture page is a player in a room of its own, and the room can hand it the room's world: a
`welcome` or a world `reset` puts every world setting the room does not hold back to its default
(on beta that is space bases on, four bots and the sun on the wall clock). On 12 December 2026
the 22j Omega master came out in that world, night sky, space base and all, while its record
said `world.spaceBases 0` and `sun.timeOfDay 18.25`. So every take now:

- waits for the room's welcome before setting the scene's settings (`params`, the hour, the level);
- from then on refuses every change the room makes to the page's world settings (a reconnect's
  welcome, a reset for idleness, a join), and logs each one as `the room tried to change this
  page's world ..., refused`. The page films alone in its own room, so the world it was set up
  with is the one drawn, however long the take runs;
- reads them back just before the preroll, sets them once more and settles if any were lost
  (`warning: the page lost the scene's settings`), and refuses to film if they are lost again;
- logs the room's drops, rejoins and events before and after the shot;
- after the last frame, checks nothing else changed them during the shot. If something did, it prints
  `LOOK FAULT` with what changed and who changed it, writes the film and record, and exits 3.

**The player is where the scene sets it down.** The 22j master's actual fault (12 December
2026): a hidden or slow window delays the player's arrival, and an arrival still materializing
puts the vehicle back at its hold point, the arrival pad, on every physics step. The tool set the
Omega down at the scene's start and the hold pinned it back to the pad, so it drove its whole lead
from there: the same world, 700 m from its start, past the lit arrival court with the low sun
behind the camera. Now settling waits for the player's own arrival as well as the bots', any hold
still running is let go before the player is set down (the shot's hooks then list
`materialize.cancel`), and the preroll refuses to film if anything moves the player off its start
before the lead, or more than 5 m in one frame of the lead, naming the call that moved it. The scene's own placements are not foreign: a choreography cue that
places the player (`player: true` with a `place`, as the Mars scene does with no `start`) becomes
the new reference, and from then on the player may move at speed but never jump more than 5 m in a
frame, so an arrival pinning it back after the cue is still refused.
`CINEMA_DIAG_MINIMIZE_MS=40000` minimizes the window that long after loading, which reproduces
the hidden window on demand, and `CINEMA_DIAG_HOLD_ARRIVAL=1` starts an arrival hold on the player
just before the shot (add `CINEMA_DIAG_NO_LETGO=1` to see the fault it causes refused).

It also refuses to film when another server answers the port (on 127.0.0.1 or ::1) before its
own starts, or when the page did not come from this run's server and `dist` (serve-stable's
`/__served`). Give concurrent captures their own `--port`.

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
- The jet pilot's terrain floor (above) sets how low a jet can fly.

Formation spacing, catch-up and waypoint reach are on the parameter registry
(`bots.choreo.spacing`, `bots.choreo.catchUp`, `bots.choreo.reach`).

## Takes: film one moment again (issue 619)

Bots and physics do not repeat between runs, so a moment caught once was lost when the camera
needed changing. Now every run of `tools/cinema.mjs` that is not a replay writes a take beside its
record, `<film>.take.json.gz` (about 100 KiB for a few vehicles over 10 s; `--no-take` skips it): for
every fixed physics step, each vehicle's body (position, rotation, velocities) and the controls its
forces were made from, plus each vehicle's own state (wheel spin, suspension, wings, roof, smoothing)
at the step it first appears (src/core/captureTake.ts). A replay plays the take back: each step the
vehicles get the recorded controls before their forces, and their bodies are put where the take says
right after the physics steps, so nothing drifts. The bots' minds are quiet while it plays.

```json
{ "name": "ramp-jump-low", "replay": "take-ramp-jump-20261211-130000-draft.take.json.gz",
  "camera": { "type": "free", "keys": [ ... ] }, "timeScale": [{ "at": 2, "scale": 1 }, { "at": 3, "scale": 0.25 }] }
```

`replay` is a path from the scene file (or `--replay <file>` on the command line, which wins). The
replay films the recording's own scene with its own fields laid over it: camera, lens, time ramp,
resolution, rate, motion blur, look and time of day are the replay's to change. The world, the fleet
and its cues, the player's vehicle and placement, the epoch and the random seed are always the
recording's; its keys and analogue controls are dropped (the take carries the controls). Steps are
matched by their place on the timeline, so another preroll or lead still lines up; frames before the
take hold its first step, and past its end the physics carries on from the last.

`takes/take-ramp-jump.json` records the W50 ramp jump; `takes/take-ramp-jump-side.json`, replayed
with `--replay` on that take, films the same jump from across the landing strip. To check a replay,
`node tools/cinema.mjs ... --compare <other run>.json` (or `node tools/cinema-compare.mjs a.json
b.json`) reports the hashed frames, PSNR and the largest distance between where the two runs drew
each vehicle, frame by frame.

Measured 11 December 2026 on the ramp jump (1920 x 1080 draft, 30 fps, 180 frames, v26.12.1100 beta
source, `beta.localhost`): every vehicle was drawn in the same place, to the micrometre, in every frame
of the recording, three replays with its camera and one with another camera; same-camera replays agreed
at 41 to 42 dB PSNR on average (worst frame 30 dB), and the recording against a replay at 41 dB.

Not reproduced: the bots' gear and tag beams, grapple and tow cords (a mind's own actions; film
scenes turn them off), anything a person in the room does, and the player's own first step's safety
checks (they read the pose before the take sets it). Cloud drift, the aurora's clock, the reflection
cadence, the grass's gust and the trails vehicles press into it used to run from page load; a capture
now starts them at zero. What still differs between runs of one take: thin edges and fine patterns (the
striped lip of the ramp most of all, from anti-aliasing history and textures settling before the
capture), and anything else that counts its own time from page load: deep-sea creatures
(`AbyssalFauna`), thermal plumes, water mist, spray particle ages and the sky's environment map
cadence. A replay built from another game commit warns: the vehicles follow the take, the rest is the
new build's.

## Lens and mattes (issue 619)

A scene's `lens` gives the take a real depth of field from the sub-frames it already averages:
each sub-frame looks through another point of the aperture with the focus plane held still, so
it costs no extra pass. It needs motion blur's sub-frames (`motionBlur`, or `--subframes`); a
draft drops them, so give a draft `--subframes 16` or more. Full syntax in
`tools/lib/cinema-lens.mjs`.

```json
"lens": {
  "fStop": 1.4, "sensor": "super35", "bokeh": { "blades": 7, "rotation": 12 },
  "keys": [ { "t": 0, "focus": 1.6 }, { "t": 1.5, "focus": 1.6 }, { "t": 3.5, "focus": { "subject": "player" } } ]
}
```

`focus` is metres along the view, `{ "subject": n }` (a bot) or `"player"`, or `[x, y, z]`. Keys
are timeline seconds; focus eases in dioptres and the f-number in stops. The blur is a real
lens's: the focal length comes from the shot's field of view on the sensor, so a wide shot shows
little of it. Each take prints how wide a point at infinity blurs and how many sub-frames melt its
copies into one blur (copies 3 px apart or closer; measured on 11 December 2026, where 16
sub-frames left fine repeated lines in a 23.5 px blur and 64 looked clean). A scene may ask for up
to 256 sub-frames (`MAX_SUBFRAMES`); draw time grows with the count.

Which apertures are sensible: background blur at infinity, and the sub-frames it needs (at least
16 for the jitter and motion blur), on Super 35 with a 16:9 frame:

| Shot | Focus | 1080p f/1.4 | 1080p f/2.8 | 4K f/1.4 | 4K f/2.8 | 4K f/5.6 |
|---|---|---|---|---|---|---|
| 30 degrees vertical (26 mm) | 2 m | 19 px, 31 | 9 px, 16 | 38 px, 124 | 19 px, 31 | 9 px, 16 |
| 30 degrees | 5 m | 8 px, 16 | 4 px, 16 | 15 px, 20 | 8 px, 16 | 4 px, 16 |
| 30 degrees | 15 m | 3 px, 16 | 1 px, 16 | 5 px, 16 | 3 px, 16 | 1 px, 16 |
| 50 degrees vertical (15 mm) | 2 m | 6 px, 16 | 3 px, 16 | 12 px, 16 | 6 px, 16 | 3 px, 16 |

So at 1080p any f-number is clean at 16 to 32 sub-frames unless the focus is under 2 m. At 4K,
f/2.8 and slower stay within 32; f/1.4 focused close needs 64 to 128, and a focus under about 1.4 m at
f/1.4 runs past the cap: stop down. A wide lens focused past 5 m shows almost no blur at any
f-number, as a real one would; for a soft background use a longer lens (smaller `fov`) and a
nearer focus.

`"matte": true` (or `--matte`) writes `<name>-matte.<ext>` beside the take, vehicles white and
creatures mid grey on black, drawn from the shutter's middle sub-frame without the lens, and
`<name>-boxes.json`: per frame `{ frame, t, subjects: [{ id, kind, pixels, box }] }`, where `box`
holds `[x, y, width, height]` in the master (`master`) and in each crop's own pixels (`16x9`,
`4x5`, `9x16`, and `composed` for an open gate), or null where the subject is outside that crop.
Ids are `player`, `bot0`, `bot1`... and the creature batches by name. Post-pass fog and cloud do
not hide a subject in the matte; see-through things (water, smoke, glass) do not either.

## Finding places and solving stunts by computation (issue 619)

Two tools read the world the way the game builds it, headless and with no browser.
`tools/cinema-scout/` ranks places for a shot. `tools/cinema-stunts/` solves the controls for a
stunt. Their READMEs give the details and limits. Each scout result gives a place, a heading, a
camera, the local hour and the `sun.timeOfDay` for it. Each solve gives a scene fragment
(`start`, `playerChoice`, `axes`, `input`, `duration`) and its margin under small nudges. Worlds
use production defaults unless `--channel beta` is given. Beta changes some worlds outright (on
alpine 27 the giant cap below is replaced by smaller ones), so scout on the channel you film on.

```sh
npx tsx tools/cinema-scout/scout.ts shelf    --world alpine --seed 7 --hour 12.5       # hovercraft channel beside kelp
npx tsx tools/cinema-scout/scout.ts rise     --world alpine --seed 7 --hour 8.4 --speed 24 --param world.spaceBases=0
npx tsx tools/cinema-scout/scout.ts ramp     --world archipelago --seed 7 --speeds 16,20,24,28
npx tsx tools/cinema-scout/scout.ts meadow   --world alpine --seed 7 --clear 300
npx tsx tools/cinema-scout/scout.ts mushroom --world alpine --seed 27
npx tsx tools/cinema-stunts/solve.ts slide --world alpine --seed 7 --kind omega --crest 336,-24 --bearing 0 \
  --runout 45 --runIn 50,110 --param world.spaceBases=0 --out take.json
npx tsx tools/cinema-stunts/solve.ts cap   --world alpine --seed 27 --kind buggy --cap -346.8,218.1 --bearing 190
```

On 11 December 2026 the solved Omega slide was replayed in the game. Its path stayed within
0.54 m of the solver's prediction, and it stopped 0.33 m from the predicted spot
(`tools/cinema-stunts/compare.ts` against a `--trace 0-N` log).

## Filming many shots, skipping and resuming (issue 619)

`tools/cinema-batch.mjs` films a list of scenes, a film file (`{ "shots": ["a.json", ...] }`,
paths from the file) or a folder, up to `--jobs` at once (default 1). Each shot is its own
`tools/heavy.sh` job, so it waits for a free slot like any other lane's work; run the batch tool
itself directly, not through `heavy.sh`. Other options go to every shot.

```
node tools/cinema-batch.mjs --jobs 2 --draft --out ~/Movies/MiraWeekly/w50 tools/scenes/cinema/w50
```

A shot whose scene (as filmed, options applied), encoder, channel, game source and filming tool
are all unchanged since a clip in `--out` is skipped: the clip record's `contentHash` says so.
`--force` films it again. Tracing and comparing runs are never skipped. A replay counts its take's
contents too, so a take recorded again under the same file name is filmed again.

A take is written in parts of `--segment` frames (default 60) in `.parts-<name>-<hash>` beside
the film. Stop it, or lose the machine, and the finished parts stay: the next run of the same shot
steps the capture through those frames without reading them back and records from the first
missing one, then joins the parts by stream copy. A run of the same shot that changed anything
starts afresh and clears the old parts.

# Stunt solver (issue 619, item 8)

Finds the controls that make a stunt happen. The search runs in headless fixed-step physics on
the real world, and the result is a scene fragment that `tools/cinema.mjs` replays.

## How it matches the game

The stage (`sim.ts`) uses the game's own pieces:

- Ground is `createTerrainCollider`, the heightfield the game collides with.
- Ramps, overlooks and the monument use `monumentColliderDesc` on the shapes from
  `buildArchitectureShape`, built with the same ground function `MonumentSystem` uses.
- Mushrooms are `SpringFlora` plants with the game's cap contact shapes, so caps flex as they
  do in play. When spring physics is off they fall back to fixed `mushroomColliders`.
- Gravity is `world.gravity`, and grip follows the ground's surface kind (`classifySurface`).
- The player vehicle is made by `createVehicle` and stepped as `Game` steps it:
  spring step, `fixedUpdate`, `world.step`, `postPhysics`, at 50 Hz.

Controls go through `Input.state` exactly as a scene's `axes` (eased by the capture's own
`axesAt`) and `input` keys set them. Like the capture, they are applied once per recorded frame
(default 60 fps). As in the capture, the player is teleported to `start` at ground plus
clearance, the 1 s preroll runs with the controls idle, and then the timeline starts.

Checked against the game on 11 December 2026 (public beta 1100 world code, the filming build's
`dist`). After the preroll, the headless rest position matched the capture's `--trace` line:
- Omega on alpine 7 at (296, 880): 1 mm.
- Buggy on archipelago 7 at (326, -455): 4 mm.
- Hovercraft on water: 0.5 m higher headless, because the game's sea has waves and the stage
  uses the surface at rest.

## Use

```sh
# Omega arrives fast over a rise, lands upright and slides broadside to a stop in the run-out.
npx tsx tools/cinema-stunts/solve.ts slide --world alpine --seed 7 --kind omega --crest 336,-24 --bearing 0 \
  --runout 45 --param world.spaceBases=0 --out take.json

# A buggy lands on a giant mushroom cap and bounces off it.
npx tsx tools/cinema-stunts/solve.ts cap --world alpine --seed 27 --kind buggy --cap -346.8,218.1 --bearing 190
```

Take the crest and bearing from `tools/cinema-scout` (`rise`). Take the cap and bearing from
its `mushroom` query.

The search samples 45% of `--budget` (default 400) at random, then runs a shrinking local
search. Next it re-scores the 10 best distinct takes under perturbation and refines the most
reliable one on its mean perturbed score (`--refine` iterations, `--refineTrials` runs each).
Last, it measures the margin: `--trials` runs (default 16) with the start moved up to 0.3 m,
turned up to 0.6 degrees, and every key shifted by up to one frame.

The output has two parts:
- `fragment`: `world`, `start`, `playerChoice`, `axes`, `input` (Shift for the handbrake and
  brakes), `duration`, `preroll` and `lead`. Add a camera and it is a scene.
- `report`: the outcome (landing point and time, airtime, crest speed, stop pose, sideways
  angle) and the margin: how many trials succeeded, plus the minimum and maximum of every
  measure across them.

A solve takes 2 to 6 minutes.

## Known limits

- No wind or weather forces, and no kelp or reef drag.
- Liquids are at rest, with no waves.
- No inland ice on frozen alpine tarns.
- Only the player vehicle is simulated. Bots are not.
- Natural hops onto giant caps are rare. The scout's `mushroom` query found none on alpine 7 or
  archipelago 7, but found them on alpine seeds 10, 15 and 27, and on no archipelago seed from
  1 to 40.

Tests: `node --test tools/cinema-stunts/stunts.test.mjs` (also run by `npm run test:tools`).
Typecheck: `npx tsc -p tools/cinema-scout` (it includes this folder).

Helpers:
- `restcheck.ts <scene.json>...` prints the headless rest position after a scene's preroll, to
  compare with a capture's `--trace 0` line.
- `seedscan.ts <kinds> <from> <to>` lists the seeds where the scout's `mushroom` query finds a
  launch.

## The cold-open jet (`jet-corkscrew.ts`)

A closed-loop pilot flies the cold open on the song's beats under a clock ramp (`--G`), and the
result is baked to axis keys. Options for a slow, long manoeuvre (added for the 18Z re-solve, issue 589):

- `--rollKeys "film:deg,..."`: the bank through keyed angles, joined by a monotone cubic, so a slow
  bank grows into the half roll without the rate stopping at a key. Near knife edge the stick eases
  off (`--kneeFloor`, default 0.15) so the nose drops instead of the lift turning the jet.
- `--altToPull`: with `--altKeys`, the wanted height follows the keys right up to the pull.
- `--afterZ z`: after the throttle step (full for `--flame` s), a steady throttle to the pull, in place
  of the distance tracking, whose corrections show as the flame swelling and dying.
- `--lineOffset m`: fly the approach this far left of the line through the target, so a known drift
  in the roll ends near the line.
- `--bankTurn`: from the pull, bank the target into the pull plane instead of the corkscrew roll.
- `--endY y`: score the end height against `y`; `--diveZTime` eases the dive throttle from the pull's.
- `--bakeTol`: the bake's tolerance; 0.001 keeps an open-loop replay within a metre of a long flight.

The report's `path` lists the flight every half second, and `bakedEnd` gives the replay's end and its
flight-path aim. `sun-beats.ts` prints the sun at the beats for a range of hours, and
`tools/cinema-scout/approach-cover.ts` lists the local cloud cover along straight approaches to a target.

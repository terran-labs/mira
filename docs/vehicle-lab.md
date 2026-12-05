# The Lab

Open `/lab.html` on the dev server to compare a vehicle, structure, plant, creature or effect across all nine biomes. Select a biome for a single close view. Drag a specimen to rotate the whole lineup, or scroll over a single specimen to zoom. Parameters opens the game controls for the selected item. The address bar preserves the item, biome and lineup choice.

**Vehicle showroom** opens the dedicated vehicle studio, including design studies, cockpit views and handling controls.

## Vehicle lab

The vehicle lab is the shared page for previewing and judging vehicle models. Its sidebar lists
every vehicle: the design studies and every vehicle the game can build. Pick one and its Options
tree lets you change everything about it: view, lights, detail level, paint, motion, its own
controls and the game parameters that belong to it. It all happens in a generated photo studio,
with live triangle and draw call counts.

It is a developer tool. The production build has one entry, `index.html`, so neither
`vehicle-lab.html` nor `src/dev/vehicleLab/` ships in the game.

## Open it

Run the dev server and open `/vehicle-lab.html`. It opens on the first vehicle in the sidebar.
Every selection rewrites the URL, so copying the address bar reproduces the view.

- `?vehicle=buggy`: the next Mira buggy design studies, round by round.
- `?vehicle=game-buggy`, `game-buggy-classic`, `game-jet`, `game-hovercraft`, `game-tank`: the
  vehicles as the game builds them.
- `?vehicle=jet-tail-fold`: the jet tail fold study (see "Jet tail fold study" below).
- `?vehicle=hover-sub-morph`: the hover to submarine study (see "Hover to submarine study" below).

Old links keep working. `/buggy-bodies.html?round=N` opens round N of the design studies.
`?vehicle=game-skins` opens the in-game Mira buggy, and `&design=classic` opens the classic
buggy instead.

## Every vehicle shows up by itself

There are two ways in, and neither needs an edit to the lab:

1. **A vehicle in the game.** Add the kind to `createVehicle` and to `VEHICLE_KINDS` in
   `src/vehicles/index.ts`. `exhibits/gameVehicles.ts` makes one exhibit per entry: it builds the
   real vehicle with `createVehicle`, in a private physics world with a flat ground slab. It
   drops the vehicle with no input until it settles, then fixes the body so it cannot fall or
   drive away. From then on the lab keeps running the vehicle's fixed step and visual update, and
   Motion feeds its input, so wheels, wings, gear and lamps move as far as they can without the
   body moving. The vehicle runs as a remote copy, so Far shows what other players see.
2. **A design study or any other model.** Drop a file in `src/dev/vehicleLab/exhibits/` that
   exports a `LabExhibit` (see "Add an exhibit" below). `registry.ts` collects every exhibit any
   file there exports, named or default, singly or in an array. The sidebar orders them by
   `order`, then title.

## The sidebar

On a wide screen the sidebar sits on the left and the vehicle is framed in the space beside it.
The menu button at its top folds it to a slim rail and back. On a phone, or on a tablet held
upright, it becomes a bottom sheet instead: closed, it shows only a header naming the vehicle,
and the same button opens it to just over half the screen, scrollable. The vehicle is always
framed in the visible area. Every target is at least 44 px.

**Vehicles** lists exhibits under section headings (Design studies, In the game). A vehicle with
groups (the studies' rounds) opens to them, latest first and open, older ones marked "older".
Each group, or each vehicle without groups, has **Compare all N**, which shows its designs side
by side, first on the left seen from the front. A design carried over from an earlier round is
marked "pick". A vehicle with one design is a single entry.

Under the tree, the **Options** tree starts with an info panel (heading, design name, notes, live
counts) and continues with collapsible sections. Each remembers whether it was open:

- **View**: Front, Rear, Side, Top, Low and Under presets (Under looks up from below the floor; dragging also takes the camera under it, and the floor fades out as the camera comes down to it; Front and Rear are three quarter views; when
  comparing they become near head on so no car hides another), **Turntable**, **Cockpit** and
  **Floor**. Cockpit eases the camera to the driver's eye, looking forward, and hides the canopy.
  Drag to look around from the seat; switch it off to ease back out. It shows only when the model
  has a cockpit, and not when comparing or with stress copies. **Floor** is **Gloss** (a dark
  mirror floor, a real reflection pass, so it shows animation and lamps) or **Shadow** (a matte
  floor that shows the contact shadow and costs nothing).
- **Lights**: **Night** darkens the studio and turns the headlights on, **Headlights** switches
  the lamps (at night the beams light the floor), **Brake** holds the brake. **Motor sound**
  plays the game's engine voice for the vehicle on show, alone, as if the wheels were off the
  ground; **Revs** runs it from idle to flat out, and with Motion on the revs follow the throttle.
- **Bump sounds**: one button for this vehicle running into another vehicle and one for each
  kind of ground (rock, sand, snow, ice, glass, dust, mud, soil), from `src/audio/Impacts.ts`.
  **Force** runs from a touch to a wreck. The hull that rings is the vehicle on show.
- **Detail**: **Level** is Auto or a named level. Auto picks by camera distance with the
  exhibit's thresholds, as the game would. Below it are the live counts and **Stress copies**:
  ×10, ×25 or ×50 copies of the design on a grid, with total counts, frame time and render call
  time. Copies are static clones at the current level without headlight beams. The frame time is
  a rough local measurement, capped by the display rate.
- **Paint**: **Own colours** restores each design's built colours; swatches and the **Body** and
  **Accent** colour inputs repaint every design.
- **Motion**: throttle and steering cycle gently and the vehicle animates what it can.
- The exhibit's own controls, under the headings it gives them (for the studies, **Canopy** and
  **Wheels**; for game vehicles, **Input**). When comparing, a change applies to every design
  that has the control.
- **Parameters**: the game parameters that belong to the vehicle (see below), each with its
  label, value and a reset that appears once it differs from the default, plus **Reset all**.

All controls are real form controls: switches, segmented choices (arrow keys move between
segments), sliders with a numeric readout, colour inputs. They work from the keyboard with a
visible focus ring.

## Parameters

The game declares its tunable values with `defineParam` in `shared/params.ts`. The Parameters
section lists the ones that belong to the selected vehicle and changes them live in this page
only; nothing is saved. Most are physics, so they show no change on a vehicle held still; visual
ones such as Vehicle shading change the model at once.

Which belong (`vehicleParams` in `tree.ts`): take the exhibit's `family`, or its id if it has no
family. Game vehicles use their kind as the family. The family's first word (`buggy-classic`
gives `buggy`) must equal the parameter id's prefix (`buggy.power`), start with it (`hovercraft`
and `hover.thrust`), or equal its group name (`Tank`). `gfx.vehicleShading` is added for every
vehicle. Shared world groups (Lava, Liquid, Zorb) act on every vehicle and stay in the game's own
settings panel. An exhibit can set `paramGroups` to name groups, id prefixes or full ids instead,
or `[]` for none; the design studies use `[]` because body studies have no physics. A parameter
whose label matches the hidden word list (`HIDDEN_LABEL` in `tree.ts`) is never listed.

## Stats

The info panel and the Detail section show triangles and draw calls for the current design at
the detail level in use; when comparing, the total for all designs; with stress copies, the
total for all copies. Counts cover visible meshes only:

- triangles from the index count, or vertex count for unindexed geometry, divided by three;
- an InstancedMesh counts as one draw and its triangles once per instance;
- a mesh with material groups draws once per group; a transparent double sided material draws
  twice, as three renders it;
- shadow and reflection passes are not counted, nor is frustum culling.

## URL parameters

| Parameter | Meaning |
| --- | --- |
| `vehicle=<id>` | Exhibit id (or an alias), default the first in the sidebar. |
| `design=<id or n or all>` | A design by id or 1 based position; `all` for side by side. |
| `group=<name>` | Design group, default the last. `round=` is read as `group=`. |
| `view=Front\|Rear\|Side\|Top\|Low\|Under` | Camera preset. |
| `az=<deg>&el=<deg>&dist=<m>` | Camera azimuth from the nose toward +X, elevation, distance. Each is optional; they override `view`. |
| `lod=auto\|<name>\|<n>` | Detail level by name (`Far`) or 0 based index. |
| `night=1` | Night studio, headlights on. |
| `headlights=0\|1` | Override the headlights. |
| `brake=1` | Brake held. |
| `floor=gloss\|shadow` | Floor. |
| `color=<hex>[,<hex>]` | Body colour and optional accent, for example `color=b3140f,101014`. |
| `motion=1` | Start with Motion on. |
| `idle=<seconds>` | Seconds without input before the lab runs by itself (default 15; 0 turns it off). Scripted browsers and `still=1` default to off. |
| `cockpit=1` | Start in the cockpit. |
| `stress=10\|25\|50` | Start with stress copies. |
| `still=1` | Hide the interface, stop motion and the turntable, render the mirror at full resolution. |
| `webgl=1` | Force three's WebGL 2 backend, as the game's flag does. |
| `wheels=<id>` | Buggy only: start with a wheel option from `labs/buggy-wheels/index.json`. |
| `scheme=<id or n>&fold=<0..100>&auto=1` | Jet tail fold study only: the scheme (`stock`, `slide`, `scissor`, `split`, `iris`, or 0 to 4), how far it is folded, and whether it folds and unfolds by itself. |
| `scheme=<id or n>&morph=<0..100>&env=surface\|underwater&auto=1` | Hover to submarine study only: the scheme (`stock`, `manta`, `nautilus`, `torpedo`, `cuttlefish`, or 0 to 4), how far it has morphed, the lighting, and whether it morphs there and back by itself. |

## Capture API

`window.vehicleLab`, for scripted screenshots (see the Playwright pattern in `tools/smoke.mjs`):

| Call | Effect |
| --- | --- |
| `ready` | True once the first design has rendered a few frames. |
| `vehicles()` | Every vehicle in the sidebar: id, title, section, groups and design ids. |
| `select(vehicle, design?, group?)` | Selects a vehicle without reloading; `design` may be an id, a 1 based position or `all`. Returns a promise. |
| `exhibit`, `designs` | The current exhibit id and the design ids in the current group. |
| `show(i)` | Show design `i` (0 based). Returns a promise. |
| `sideBySide(on)` | Side by side on or off. Returns a promise. |
| `view(name)` | Camera preset. |
| `orbit(az, el, dist?)` | Camera by angles in degrees; distance defaults to a fit. |
| `look(position, target)` | Camera at `[x, y, z]` looking at `[x, y, z]`. |
| `setNight(on)`, `setHeadlights(on)`, `setBraking(on)` | Lights. |
| `setMotor(on)`, `setRevs(0..1)` | Motor sound and its revs. `motor` reports its state, kind and revs, or null. |
| `bump(kind)`, `setForce(0..1)` | Plays a bump sound (`'vehicle'` or a surface) at that force. `bumps` counts them. |
| `setMotion(on)`, `setTurntable(on)`, `setFloor('Gloss' \| 'Shadow')` | As the buttons. |
| `setIdle(seconds)`, `idle()` | Set the wait before the idle show (0 is off), and read whether it is running. |
| `setLod(i)` | Detail level index, or -1 for Auto. |
| `control(id, value)` | Sets one of the exhibit's own controls: a toggle (boolean), a cycle (option index), a slider (number) or a custom control (whatever its `set` takes). `control('game.special', 1)` opens a game vehicle's wings. |
| `sidebar(open)` | Shows or hides the sidebar (on a phone, opens or closes the sheet). |
| `param(id, value?)` | Sets a game parameter; with no value, resets it. |
| `paint(body, accent)` | Colours as numbers. |
| `cockpit(on)` | Ease in or out. The promise resolves when the camera arrives. |
| `stress(n)` | 1, 10, 25 or 50 copies. |
| `stats()` | Design, detail level, triangles and draws per design, stress totals, frame and render call times, backend. |
| `frames(n)` | Promise that resolves after `n` more frames. |

Example:

```js
await page.goto(`${base}/vehicle-lab.html?vehicle=buggy&night=1&brake=1`)
await page.waitForFunction(() => window.vehicleLab?.ready)
await page.evaluate(async () => { vehicleLab.orbit(70, 32, 13); await vehicleLab.frames(20) })
await page.screenshot({ path: '/tmp/night.png' })
```

## Add an exhibit

A vehicle the game builds needs no exhibit (see above). For design studies or a model the game
cannot build yet:

1. Create `src/dev/vehicleLab/exhibits/<yours>.ts` exporting a `LabExhibit` (types in
   `src/dev/vehicleLab/types.ts`). That is all; it appears in the sidebar.
2. Optionally give it a `section` (sidebar heading), an `order`, a `family` or `paramGroups`
   for the Parameters section, and `aliases` for old URL ids.
3. Open `/vehicle-lab.html?vehicle=<your id>`.

Your model follows the game frame: nose toward -Z, Y up, metres, origin at the vehicle origin.
Report `groundY`, the height of the ground contact relative to the origin (negative when the
origin is above the ground); the lab lifts the model onto the floor. Everything else is optional:
leave out `lods` and there is no Level choice, leave out `cockpit` and there is no Cockpit
switch. Controls you return in `controls` appear in the Options tree under their `group`
heading (default 'Vehicle'). A control of kind `custom` builds its own row with `build()` (or has
none) and keeps it up to date itself; `set(value)` is what `vehicleLab.control` calls. A model
may also return `overlay`, an element the lab shows over the view, beside the sidebar or above
the phone's sheet, while that model is the one on show: for controls used while orbiting.

Keep the model's materials your own business. For procedural models,
`src/dev/vehicleLab/materials.ts` has the standard preview set the tank studies used (car paint
with clear coat, accent, chrome, glass, rubber, dark metal, emissive lamps) plus
`updateLamps` and `addHeadlightBeams`. The lab supplies the softbox environment that makes paint
and chrome shine, so do not add your own environment map.

`update(dt, state)` runs every frame: do not allocate in it. `state.animate` says whether Motion
is on; `state.throttle` (0.1 to 1 while animating) and `state.steer` (-0.8 to 0.8) cycle gently.

A minimal exhibit:

```ts
import * as THREE from 'three/webgpu'
import { addHeadlightBeams, previewMaterials, updateLamps } from '../materials'
import type { LabExhibit } from '../types'

export const hover: LabExhibit = {
  id: 'hover',
  title: 'Mira hovercraft',
  async designs() {
    return [{ id: 'base', name: 'Base hull', notes: ['First blockout'] }]
  },
  async build() {
    const m = previewMaterials(0x1553c8, 0x15171a)
    const object = new THREE.Group()
    const hull = new THREE.Mesh(new THREE.CapsuleGeometry(.9, 2.4, 8, 24).rotateX(Math.PI / 2), m.paint)
    const lamps = [-.5, .5].map(x => new THREE.Mesh(new THREE.CircleGeometry(.12, 16), m.headlight).translateX(x).translateZ(-2.1))
    object.add(hull, ...lamps)
    const beams = addHeadlightBeams(object, lamps.map(l => l.position))
    let lift = 0
    return {
      object,
      groundY: -.9,
      setColors: (body, accent) => { m.paint.color.set(body); m.accent.color.set(accent) },
      resetColors: () => { m.paint.color.set(0x1553c8); m.accent.color.set(0x15171a) },
      update(dt, state) {
        lift = state.animate ? Math.sin(state.time * 3) * .05 : 0
        hull.position.y = lift
        updateLamps(state, [m.headlight], [m.tail])
        beams.update(state)
      },
      cockpit: { eye: new THREE.Vector3(0, .6, -.4) },
      controls: [{ kind: 'toggle', id: 'hover.skirt', label: 'Skirt', group: 'Hull', value: true, onChange: on => { hull.visible = on } }],
      dispose() { beams.dispose(); hull.geometry.dispose(); Object.values(m).forEach(x => x.dispose()) },
    }
  },
}
```

To add detail levels, return `lods: ['Near', 'Far']`, `setLod(i)` that swaps visibility between
your near and far meshes, and optionally `lodDistances: [30]` (the distance at which level 1
begins). To compare variations, return several designs; give them a `group` to review in rounds.

## Files

| File | What |
| --- | --- |
| `vehicle-lab.html` | Page and styles. |
| `src/dev/vehicleLab/lab.ts` | The lab: selection, sidebar, camera, cockpit, stress, frame loop, capture API. |
| `src/dev/vehicleLab/registry.ts` | Collects every exhibit in `exhibits/`. |
| `src/dev/vehicleLab/tree.ts` | Pure sidebar model: registration, tree, selection and URL, parameter mapping. |
| `src/dev/vehicleLab/ui.ts` | Form control builders for the sidebar. |
| `src/dev/vehicleLab/types.ts` | The exhibit interface. |
| `src/dev/vehicleLab/logic.ts` | Pure parts (stats, groups, URL parameters, Auto detail), tested in `tests/dev/`. |
| `src/dev/vehicleLab/studio.ts` | Softbox environment, key light, day and night, floors, and the underwater look. |
| `src/dev/vehicleLab/underwater.ts` | What the underwater look is made of: the caustic net, the water backdrop and the silt. |
| `src/dev/vehicleLab/materials.ts` | Preview materials, lamps and headlight beams. |
| `src/dev/vehicleLab/exhibits/` | One file per exhibit: `buggy.ts` (design studies), `gameVehicles.ts` (every game vehicle), `jetTailFold.ts` (the tail fold study), `hoverSubMorph.ts` (the hover to submarine study). |
| `src/dev/vehicleLab/jetTail/rig.ts` | The shipped tail ring as moving parts, and the four fold schemes. |
| `src/dev/vehicleLab/hoverSub/` | The hover to submarine study: `body.ts` names the shipped hovercraft's pieces, `rig.ts` moves them and holds the four schemes, `parts.ts` and `materials.ts` are the added fittings' shapes and light. |

## Design studies extras

- **Canopy** cycles between the force field (the design intent: `forceField()` in `materials.ts`, reusable for any shield or canopy) and plain glass.
- **Wheels** (the Tyres choice) picks among the tyre options listed in `labs/buggy-wheels/index.json`, built by `tools/buggy-bodies/wheels.py`. `?wheels=<id>` picks one from the URL.
- A body file may bring its own `Strut` (suspension linkage) and `Sockets` (the fittings where the linkage meets the body). Bodies marked `gameResolution` in `labs/buggy-bodies/index.json` are at the triangle count that would ship.
- A round's picks are generic: an entry in `labs/buggy-bodies/index.json` with `alsoIn: [rounds]`
  appears first in those rounds, marked as the pick they build on, and `basedOn: <id>` names the
  body an entry was built on (in its notes and the round heading). Without any marks, Wide body
  carries into the rounds after round 1 as before. A round opens on its first design that is
  not carried over.

## Jet tail fold study

`?vehicle=jet-tail-fold` (issue #287) explores how the Mk2's hexagonal tail ring could fold out
of sight for hover and landing, leaving the two pairs of fins that carry it (and, in scheme 1,
the four corner torpedoes on their tips, as the owner directed on 4 December 2026). It is a lab study:
the game's jet is not changed. `src/dev/vehicleLab/jetTail/rig.ts` runs the shipped design's own
build function, keeps the ring's panels and joints back, and rebuilds them as separate parts
from the same numbers, so Stock and every scheme at 0 % are the shipped tail.

The panel over the view (and under **Tail fold** in the sidebar) has:

- the scheme: **Stock**, **1 Slide** (counter-slide retract), **2 Scissor** (scissor accordion
  tuck), **3 Split** (split-bar telescope and dock), **4 Iris** (radial iris collapse), with a
  line saying how the chosen one works;
- **Flight ⇄ Hover**, which plays the fold one way and, pressed again, back;
- **Auto**, which folds and unfolds over and over;
- the **Fold** slider, 0 to 100 %, to hold any stage while orbiting.

**Landing gear** (sidebar) is **With fold** (the gear comes down over the last part of the
fold), **Up** or **Down**. The address bar keeps the scheme and fold, so a copied link reopens
them. For scripted frames: `control('tail.scheme', 0..4)`, `control('tail.fold', 0..100)`,
`control('tail.hover', true)` to play, `control('tail.auto', true)`.

The parts vanish into the booms and the hull without modelled doors or sockets. A scheme chosen
for the game would need those designed.

Scheme 1 is the owner's direction of 4 December 2026. The four corner torpedoes stay on the fin
tips. Everything else goes counterclockwise seen from behind: the top torpedo slides whole down
and to the left into the upper left corner, the bottom one up and to the right into the lower
right, all four arms draw into their corners, the right side column slides whole up into the
upper right corner and the left one whole down into the lower left.

The study also trims the fins' roots. The shipped fins start on each boom's axis, which leaves
a dark V inside the boom thruster's open throat. Here each fin starts on the boom's outer skin,
tucked 15 mm under it, and never reaches the nozzle's inner wall. This is in the study only; the
shipped design still has the V.

## Hover to submarine study

`?vehicle=hover-sub-morph` (issue #295) shows four ways for the shipped hovercraft to become a
submarine, to choose between before the game's hovercraft is changed. It is a lab study: nothing
under `src/vehicles/` is edited. `src/dev/vehicleLab/hoverSub/body.ts` runs the shipped Lowwing
generator at the detail the game's close model uses and names the pieces it makes, and `rig.ts`
hangs them from pivots and adds each scheme's own fittings. Stock, and every scheme at 0 %, is
the shipped craft with nothing added (`tests/dev/hoverSubMorph.test.ts` holds that).

The panel over the view (and under **Submarine** in the sidebar) has:

- the scheme, with a line saying what it is and, under **What moves, and how it swims**, the
  mechanism and the handling it is paired with:
  - **Stock**: the shipped craft, for reference.
  - **1 Manta** (manta hydro-wing): the wing leaves the duct cowl and settles on the flanks as
    two swept dive planes; the lift fans tilt, tuck and close behind iris seals; two shrouded
    propulsors rise from the rear deck; a visor rim closes round the canopy; a warm and a cyan
    floodlight come up on the nose. Paired with banking, pitching flight through the water.
  - **2 Nautilus** (bathysphere seal): armoured cowls cover the intakes and a tail cone plugs
    the duct; the lift blisters draw up and a ballast keel with a lit depth-trim strip grows
    down; four vectoring dive pods swing out on booms; a titanium halo closes over the canopy.
    Paired with slow, precise hovering at any depth.
  - **3 Torpedo** (torpedo-chine propulsor): the lift blisters retract flush and the chine
    lights; a two-stage dorsal fin rises; the wing sweeps back; bow planes swing out of the nose
    cheeks; two ring-duct thrusters with counter-rotating rotors slide aft out of the rear
    quarters. Paired with speed, wide carving turns and ballistic water entry.
  - **4 Cuttlefish** (bioluminescent mantle): a rippling mantle fin slides out of each flank;
    gill louvers close over the lift ports; a translucent ridge rises along the spine; a lateral
    line and its ribs light along the body; three plasma rings telescope out of the duct.
    Paired with silent, agile swimming on the fins.
- **Hover** and **Sub**, which play the morph one way or the other;
- **Auto**, which morphs there and back, over and over;
- the **Morph** slider, 0 to 100 %, to hold any stage while orbiting;
- **Lighting**: **Surface** is the studio's daylight, **Underwater** puts the studio under water
  (turquoise light from above, a seabed with a caustic net playing over it, silt in the water),
  where the dive lights, the beams and the bioluminescent trim read as they would in use.

Every scheme's handling notes include the same gate the owner set: submarine mode is offered
only over water or on a ballistic path that ends in it. The lab shows the look and the
mechanism; it does not simulate the swimming.

The address bar keeps the scheme, morph and lighting, so a copied link reopens them. For
scripted frames: `control('sub.scheme', 0..4)`, `control('sub.morph', 0..100)`,
`control('sub.sub', true)` to play, `control('sub.auto', true)`,
`control('sub.underwater', true)`. `tools/hover-sub-shots.mjs` photographs every scheme at 0, 50
and 100 % in both lightings at desktop and phone size and lays them out as contact sheets.

Each scheme's fittings stow inside the hull and come out through its skin without modelled
doors or sockets, as the tail fold study's do. A scheme chosen for the game would need those
designed, a collision shape and the swimming model. The study's materials carry the shipped
craft's paint, accent, chrome and canopy numbers but are its own, not the game's showroom
shading, so that each mode's lights can be driven from the morph.

Any exhibit can use the underwater look: `LabContext.setUnderwater(on)` switches it, and the lab
returns to daylight when another vehicle is selected. `caustic()` in `underwater.ts` is there
for an exhibit that wants the caustic net on its own materials.

## The live lab

There is one lab link for everyone, served by the `lab` preview service (`tools/lab-live.mjs`).
It shows trunk plus the latest commit of every `veh/*` branch, rebuilt within about fifteen
seconds of any of them moving, with no merge queue in between. So:

- To show a design, commit it to your vehicle branch. Nothing else. Do not make or share a
  preview page of your own for a vehicle.
- The sidebar footer lists the branches the live lab is built from. A branch that does not
  merge cleanly is named there with the conflicting files and is left out until it does; merge
  trunk into your branch to fix it. An exhibit file that fails to load is named there too, and
  the other vehicles still show.
- Never delete or overwrite a round. Every version stays viewable: add a new group (round) and
  leave the old ones in place. Old rounds are tagged "older" and collapsed in the sidebar.
- Put design studies under `section: 'Design studies'` so they sit together.

## Driving the controls, and the idle show

The lab reads the keyboard and the first connected gamepad with the game's own mapping
(`src/core/Input.ts`): A/D or left/right steer, W/S or up/down drive (pitch for aircraft),
Q/E yaw, R/F the jet's throttle; on a gamepad the left stick, the triggers and the right stick.
Models see the result in `LabState` as `steer`, `throttle`, `pitch` and `yaw`, eased so parts
move smoothly, with `animate` true while anything is moving them.

Left alone for 15 seconds, the lab runs by itself: the stage turns slowly, the controls cycle
gently and now and then the camera rises or dips. Any key, pointer movement, touch, wheel or
gamepad input stops it at once and leaves the camera where it is. Scripted captures are exempt:
a browser driven by Playwright (`navigator.webdriver`) or opened with `still=1` never starts the
show unless `idle=<seconds>` or `setIdle()` asks for it. The Turntable toggle still forces a
constant turn.

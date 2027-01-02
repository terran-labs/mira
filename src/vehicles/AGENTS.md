# Vehicle instructions (`src/vehicles/`)

Domain rules for vehicle geometry, shading, cockpits, anchors, tires, physics, and liquid FX. Read `src/vehicles/PATTERN.md` in full before editing vehicle code; root invariants remain in `AGENTS.md`.

## Geometry, shading, cockpits, and LODs

- **Procedural-first, Hybrid sculpted vehicle geometry:** generate sci-fi craft (Buggy, Jet, Hovercraft), all paints, tires, wetness, lava glow, and dynamic rigs at run time (`tests/vehicles2/no-images.test.ts`, `tests/vehicles2/retired-kinds.test.ts`). Only Omega and Cyber have approval by name (#1025, #1833). Ship only Cyber Standard's runtime export. Keep the Studio tread in `tools/models/class-a/`. Make texture-free GLBs from checked-in Blender Python, quantize and compress with `EXT_meshopt_compression`. Cap each at `<= 250 KiB` gzip and `<= 400 KiB` raw per file, `<= 1.2 MiB` total vehicle GLBs. Ask the owner first with measurements and reasons for any increase. Frame cost, draws and discrete triangle budgets come first.
- **Delivery:** use Vite `?url` from `src/vehicles/<kind>/meshes/` for hashed assets. Register approved names in `VEHICLE_MODELS` and source modules in `MODEL_LOADERS`. No public models, embedded images, textures, dead files, first-load requests or lobby fetches. Load Three's decoder and geometry on demand via `src/vehicles/skins/meshoptGlb.ts`. Prepare under cover and mount out of view. Keep third-party reference meshes (`.glb`, `.fbx`, `.blend`) strictly in `/tmp/`; never commit or cite them.
- **One shading system (`PATTERN.md` Rule 1):** tag every surface via `setRole` on `MeshStandardMaterial` so `src/vehicles/skins/showroom.ts` drives all quality tiers, night fill, and lava glow. Merge static parts (`mergeStatic`).
- **Cockpit (`PATTERN.md` Rules 2-3):** use the procedural force-field `canopy` role (exception: Cyber and Omega use dark reflective automotive glass via showroom roles). Build a real interior tub, closed outward-normal canopy, and `ridePosition` (`userData.cockpit = true`) with clear forward sightlines.
- **Discrete authored LODs (`PATTERN.md` Rule 4):** LOD0 `<= 12,000` tris (`25,000` to `35,000` approved for Cyber and Omega), LOD1 `<= 2,500` tris / `<= 3` draws, LOD2 `<= 500` tris / `1` draw. Author discrete generator LODs; never thin a single mesh by graphics level.

## Hard vehicle invariants

- **Anchor sync (`PATTERN.md` Rule 9):** any change to mesh, silhouette, ride height, wheelbase, track width, or cabin must update and verify `ridePosition`, front/rear cameras, `noseLocal`, `towHitchLocal`, gear and thruster ports, lamps, wheel/track hubs, and `cockpitCutout` in the same change (`tests/gear/grapple-nose.test.ts`).
- **Option A Hybrid tires (`PATTERN.md` Rule 10):** smooth tire crown plus unified procedural `tyre` TSL shader (`tyreBumpScale = 1.0` in `showroom.ts`), with zero 3D crown lug stacking. Heavy off-road tires add macro 3D outer-shoulder buttress lugs strictly on the outer sidewall shoulder. LOD1/LOD2 drop all lugs (`tests/vehicles2/fleet-tire-standard.test.ts`).
- **Generic liquid FX:** never gate splashes, tyre spray, wakes, ripples, wet sheen, or liquid audio on vehicle kind names or fixed wheel counts. Derive them from `Vehicle.getWaterWheels`, collider bounds, mass, beam, wet footprint, and `liquidAir` (`tests/water/vehicle-water-fx.test.ts`).
- **Brake and steer spins (#2059):** on ice and snow, holding the brake with steering turns every vehicle in full circles through `src/vehicles/chassis/BrakeSpin.ts` and the `vehicle.spin` settings. A new vehicle steps the same state and joins `tests/vehicles2/brakeSpinScenarios.ts`. Dry ground keeps its service brake (#550), and straight braking stays straight everywhere (`tests/vehicles2/brake-spin-2059.test.ts`).
- **Non-violent physics-only rule:** never move, reset, or respawn a player's vehicle because of where they drove. `Vehicle.uprightRescue` never fires in or over liquid, every vehicle leaves water and lava under its own power, and broken-state safety nets log as bugs (`src/core/rescueLog.ts`, `tests/vehicles2/no-reset.test.ts`).

Lava counts as off the hill in King of the Hill. Never hop a human driver to a bot pad. Only explicit player controls (Flip or Zorb) or physical forces such as a grapple, tow cord or portal may help. Log a fall below the world, tunnelling or a non-finite pose as a bug whenever a safety net fires.

## Class-A Studio inspection

On every Expert Modeler vehicle pass, use two-segment bevels, weighted face normals, recessed 3 mm shutlines and procedural vertex-color micro-AO. Lint evaluated Blender geometry before packing. Reject non-manifold edges, holes, inverted shells, inconsistent winding and coplanar faces that fight for depth. Include the wheels in near triangle counts and check all discrete levels and draws.

Inspect orthographic views, eight angles and tight Studio close-ups of headlights, taillights, pillars, roof rails, wheel wells and shutlines. Follow reflections across adjoining panels. Correct defects and rerun the lint and views. Pack the approved geometry with gltfpack and run `node tools/check-shipped-assets.mjs --vehicle <file.glb>` before staging it.

## Previews, filming, and validation

- Major cockpit or vehicle transform morph reworks publish 3 visual previews (`publish_preview` with `variantSet`) for owner sign-off.
- Vehicle captures preroll before frame 1 so parked vehicles are settled (`>= 1 s`) and moving vehicles are already underway with FX established; verify from the first-second motion/suspension trace before review.
- Physics changes require the full unit suite, one real browser drive against `main`, and reported handling via `npx tsx tools/handling-report.ts` (never pin feel-tuned handling values in blocking tests).

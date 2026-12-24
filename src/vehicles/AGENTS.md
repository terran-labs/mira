# Vehicle instructions (`src/vehicles/`)

Domain rules for vehicle geometry, shading, cockpits, anchors, tires, physics, and liquid FX. Read `src/vehicles/PATTERN.md` in full before editing vehicle code; root invariants remain in `AGENTS.md`.

## Geometry, shading, cockpits, and LODs

- **Procedural-first, Hybrid sculpted vehicle geometry:** generate sci-fi craft (Buggy, Jet, Hovercraft), all paints, tires, wetness, lava glow, and dynamic rigs at run time (`tests/vehicles2/no-images.test.ts`, `tests/vehicles2/retired-kinds.test.ts`). A sculpted real-world vehicle the owner has approved by name (Omega, `#783`; Cyber and any future build need his approval naming the file, `#1025`, 24 December 2026) may lazy-load in-house build-generated, texture-free, quantized + `EXT_meshopt_compression` GLBs (`<= 250 KiB` raw per file, `<= 1.2 MiB` total vehicle GLBs, zero embedded images or textures, reproducible from checked-in Blender Python scripts, decoded via `src/vehicles/skins/meshoptGlb.ts` using Three's `meshopt_decoder.module.js`, which embeds an 8.5 KiB base / 12.3 KiB SIMD WebAssembly kernel inline in its 28.6 KiB raw / 7.6 KiB gzip JS module with zero separate `.wasm` file or request). Import vehicle GLBs via Vite `?url` from `src/vehicles/<kind>/meshes/*.glb` so Vite emits content-hashed `assets/vehicles/<name>.<hash>.glb`; never place models in `public/`. Keep third-party reference meshes (`.glb`, `.fbx`, `.blend`) strictly in `/tmp/`; never commit or cite them.
- **One shading system (`PATTERN.md` Rule 1):** tag every surface via `setRole` on `MeshStandardMaterial` so `src/vehicles/skins/showroom.ts` drives all quality tiers, night fill, and lava glow. Merge static parts (`mergeStatic`).
- **Cockpit (`PATTERN.md` Rules 2-3):** use the procedural force-field `canopy` role (exception: Cyber and Omega use dark reflective automotive glass via showroom roles). Build a real interior tub, closed outward-normal canopy, and `ridePosition` (`userData.cockpit = true`) with clear forward sightlines.
- **Discrete authored LODs (`PATTERN.md` Rule 4):** LOD0 `<= 12,000` tris (`25,000` to `35,000` approved for Cyber and Omega), LOD1 `<= 2,500` tris / `<= 3` draws, LOD2 `<= 500` tris / `1` draw. Author discrete generator LODs; never thin a single mesh by graphics level.

## Hard vehicle invariants

- **Anchor sync (`PATTERN.md` Rule 9):** any change to mesh, silhouette, ride height, wheelbase, track width, or cabin must update and verify `ridePosition`, front/rear cameras, `noseLocal`, `towHitchLocal`, gear and thruster ports, lamps, wheel/track hubs, and `cockpitCutout` in the same change (`tests/gear/grapple-nose.test.ts`).
- **Option A Hybrid tires (`PATTERN.md` Rule 10):** smooth tire crown plus unified procedural `tyre` TSL shader (`tyreBumpScale = 1.0` in `showroom.ts`), with zero 3D crown lug stacking. Heavy off-road tires add macro 3D outer-shoulder buttress lugs strictly on the outer sidewall shoulder. LOD1/LOD2 drop all lugs (`tests/vehicles2/fleet-tire-standard.test.ts`).
- **Generic liquid FX:** never gate splashes, tyre spray, wakes, ripples, wet sheen, or liquid audio on vehicle kind names or fixed wheel counts. Derive them from `Vehicle.getWaterWheels`, collider bounds, mass, beam, wet footprint, and `liquidAir` (`tests/water/vehicle-water-fx.test.ts`).
- **Non-violent physics-only rule:** never move, reset, or respawn a player's vehicle because of where they drove. `Vehicle.uprightRescue` never fires in or over liquid, every vehicle leaves water and lava under its own power, and broken-state safety nets log as bugs (`src/core/rescueLog.ts`, `tests/vehicles2/no-reset.test.ts`).

## Previews, filming, and validation

- Major cockpit or vehicle transform morph reworks publish 3 visual previews (`publish_preview` with `variantSet`) for owner sign-off.
- Vehicle captures preroll before frame 1 so parked vehicles are settled (`>= 1 s`) and moving vehicles are already underway with FX established; verify from the first-second motion/suspension trace before review.
- Physics changes require the full unit suite, one real browser drive against `main`, and reported handling via `npx tsx tools/handling-report.ts` (never pin feel-tuned handling values in blocking tests).

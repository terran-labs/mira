# Computed location scout (issue 619, item 3)

Finds filming locations by computation. It loads a world headless from its recipe and seed with
the game's own generators, the same calls `ProceduralTerrain` makes (`applyPlanet`,
`generateTerrain`, `configureWorldWater`, `sealSeam`). It then reads the layouts the game places
things from, so no stills or guessing are involved:

| Data | Source |
|---|---|
| ground height, normal, slope | `HeightSampler`, the heights the physics collides with |
| water surface and depth | `lavaSurfaceAt` with the sea level, rivers and spring pools, as `liquidLevelAt` reads them (rest surface, no waves) |
| kelp, seaweed, fish shoals | `buildSeabedLifeLayout` |
| coral and reef | `worldReefLayout` |
| giant and young mushrooms, cap radius, height, neck | `buildGrottoLayout` plus `buildGrottoContactShape`, the profile the cap colliders use |
| jellies and mantas | `layoutCell`, tiled and seeded as `AbyssalField` does |
| flowers | the ground cover rule of `Layer.tryPlantCell` with the flora's own `grow` |
| monument, ramps, overlooks, arcades, space bases, spawn pads | `TerrainData` placements; ramp lips from `launchRampProfile` on the builder's own random stream |
| sun | `solarCoordinates` and `sunDirection`, as `Environment` computes them |

## Use

```sh
npx tsx tools/cinema-scout/scout.ts list
npx tsx tools/cinema-scout/scout.ts shelf    --world alpine --seed 7 --hour 12.5 --json out.json --map out.png
npx tsx tools/cinema-scout/scout.ts rise     --world alpine --seed 7 --hour 8.4 --speed 24 --param world.spaceBases=0
npx tsx tools/cinema-scout/scout.ts ramp     --world archipelago --seed 7 --speeds 16,20,24,28
npx tsx tools/cinema-scout/scout.ts meadow   --world alpine --seed 7 --clear 300
npx tsx tools/cinema-scout/scout.ts mushroom --world archipelago --seed 7 --maxSpeed 26
```

Each candidate carries its place, the heading in radians (game convention: 0 faces -Z, pi/2
faces -X) and as a bearing in degrees, and a camera position, aim and field of view. It also
gives the local hour, the `sun.timeOfDay` that produces that hour at the camera's x, the sun's
elevation and azimuth, and a `why` list of the measurements behind its rank. `--map` writes an
8-bit PNG of the world: structures are purple, rank 1 is red, the other candidates are yellow
and cameras are white. A run takes 2 to 12 s.

Query options: `shelf` takes `--width 6 --length 50 --minDepth 3 --maxDepth 6 --minKelp 6`.
`rise` takes `--speed 24 --riseMin 1.5 --riseMax 4 --runout 40`. `ramp` takes `--speeds`.
`meadow` takes `--clear 300 --minFlowers 0.2`. `mushroom` takes `--maxSpeed 26 --minCap 1.5
--reach 90`. Every query takes `--top`, `--fov`, `--spacing` and `--allowStructures 1`.
`--param id=value` sets a registry value before generation, as a scene's `world.params` does.

## Sky and terrain queries for the remaining shots

```sh
npx tsx tools/cinema-scout/scout.ts ridge   --world alpine --seed 7 --hour 16          # a top to stop on, sun behind the camera, tall far backdrop
npx tsx tools/cinema-scout/scout.ts sunrise --world archipelago --seed 7 --landmark monument --distance 500 [--evening 1]
npx tsx tools/cinema-scout/scout.ts orbit   --world archipelago --seed 7 [--hour 18.5] [--climb 150]
```

The sun and the celestial bodies come from the game's ephemeris (`sky.ts`, `surfaceSky`) at the
capture's epoch, as seen from the camera. The game reads the local hour at the camera's x, and
the hour moves 24 h across one tile width, so a camera that chases a jet 300 m east sees the sun
move about 45 deg. `sunrise` therefore places a fixed camera behind the jet's start, and it
reports where the sun would be if the camera chased instead. Each result's `metrics.settings`
lists the registry values and scene fields that change it. Use `--channel beta` to scout a
world with the beta channel's defaults; some worlds differ outright.

## Known limits

- The sun and bodies are computed for the capture's default epoch (9 December 2026 UTC); a scene
  with another `epoch` sees them elsewhere.
- Water depth uses the surface at rest. Waves move it by up to about a metre.
- Flowers skip the thinning at arch piers, cave mouths, lava banks and the spawn pad's feather,
  so they are slightly overstated there.
- Lip pitch for `spine-ramp` and `split-kickers` is estimated from the mesh. Only `launch-ramp`
  lips are exact.
- Jumps are point-mass arcs. Use `tools/cinema-stunts` to solve them in the real vehicle physics.
- The registry holds one world at a time. Every query calls `activate(world)`, so several worlds
  can be loaded in one process.

Tests: `node --test tools/cinema-scout/scout.test.mjs` (also run by `npm run test:tools`).
Typecheck: `npx tsc -p tools/cinema-scout`.

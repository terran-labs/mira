# Cyber Rocketman Studio review

This is the Studio model for #1834 and #2037. The comparison original remains in the parent directory. Keep the review model outside the application, the lobby and the deployed build.

## Reference and scale

The production review uses [Tesla’s dimensions](https://service.tesla.com/docs/Public/OwnersManual/cybertruck/en_us/GUID-12A976DD-EB60-431B-AFF1-5A37E95006DB.html) at the medium air setting. The 5,682.9 mm length includes the 878.3 mm front overhang and 1,169.6 mm rear overhang. Track is 1,772 mm and wheelbase is 3,635 mm. Mira omits mirrors, wipers and their mounts on every Cyber configuration.

The drawing measures 2,031.6 mm across the body and 1,793.8 mm to the roof, with 257 mm of clearance. Tesla lists 2,031.8 mm, 1,795.8 mm and 256.3 mm respectively. The [all-terrain tire](https://www.tesla.com/ownersmanual/cybertruck/en_us/GUID-9284C9F2-A2F2-4604-83BF-6599F47766B7.html) is LT285/65R20. The B-pillar rake, glass perimeter, folded edges, light cutouts and wheel face are estimates from photographs.

## Rebuild

Use Blender 5.3, gltfpack 1.3 and Node 24. Run this from the repository root in an ordinary Nexus job with Blender and gltfpack on the path. Set the output directory to a fresh folder outside the checkout.

Report the gate's level 6 gzip count with the Nexus Node version. Different zlib builds can produce different byte counts for the same GLB.

```sh
blender --background --factory-startup --disable-autoexec --python-exit-code 1 \
  --python src/vehicles/cyber/blender/cyber_class_a.py -- \
  --review --studio --out "$NEXUS_OUT"
node tools/check-shipped-assets.mjs --vehicle "$NEXUS_OUT/cyber-base.glb"
```

Pass `--gltfpack` with an executable path if needed. Add `--draft` for a quick four-frame lighting pass. For gameplay, replace `--review --studio` with `--runtime` and put the resulting compressed file in `src/vehicles/cyber/meshes/`. Omitting both modes produces raw authoring controls. Never ship those files.

The lint checks the evaluated steel, trim, cabin, glazing, lights, wheel templates and discrete distance models. It tests winding and signed volume per closed component. It also checks co-facing triangles for overlapping area in each assembled level. Boundary contact is legal. Read `topology.json` before reviewing the frames. The measurements in millimetres come from the assembled mesh and wheel origins. The near count includes four wheels and all four sets of Studio tread. The two distant counts include the plain cylinders that CyberSkin adds. The offline vehicle test counts the game wheels, near suspension instances and mesh draws.

## Inspect and repeat

Review the orthographic projections and all eight angles in `angles.png`. Trace the headlamps, tail lamps, sail pillars and roof rails in `details.png`. Inspect `front.png`, `rear.png`, `shutline.png` and `arch.png` at full size. Look for breaks across the two-segment folds, 3 mm recessed seams, wheel wells and tire shoulders. Correct the generator, rerun the lint and compare the same views.

The Studio stills show the Blender geometry sent to the packer, with weighted face normals and short-range vertex occlusion. Studio varies steel roughness procedurally to show the brushing under raking light. The GLB stores the occlusion in `COLOR_0` and carries no texture maps. The shared decoder preserves it when baking the node transforms. The static and instanced draws use the baked colors in the showroom. Generated fittings contribute neutral white to mixed batches.

## Tire and integration checks

`Studio_Tread` contains the physical crown blocks and outer shoulder blocks for Studio inspection. The relief adds 10 mm to the casing radius. The runtime export omits that node entirely and extends the smooth casing to the full rolling radius. The procedural `tyre` shader supplies its tread.

Both exports use a continuous steel rail from the roof crest to the tailgate. Inspect both edges at the rear glass joint in plan view. The 36 mm rail and 26 mm seal are estimates from the [EVOX overhead photo](https://www.truecar.com/compare/mercedes-benz-electric-g-class-vs-tesla-cybertruck/sizing/). Tesla gives the bed floor width and [structural reference points](https://service.tesla.com/docs/Cybertruck/BodyRepair/BodyRepairProcedures/en-us/GUID-C5797770-FD0F-4A21-90C1-FC4E47976C95.html), which leave the visible rail and tonneau widths unspecified.

In the drawing the outer folds span about 1,535 mm at the crest, 1,724 mm at the rear glass joint and 2,000 mm at the tailgate corners. Each edge widens by about 70 mm per metre toward the rear. The clear span between the seals grows from 1,600 mm at the glass joint to 1,872 mm at the last slat.

The ten bumper ports and their effects share `src/vehicles/cyber/bumperPorts.json`. The drawing uses metres above ground with positive Z toward the tailgate. The runtime model adds a hitch receiver. The game generates the four belly ports and suspends the wheels. Verify anchors, lamps, tread contact and vertex shading in the Vehicle Lab and in play. Run `tests/vehicles2/cyber-class-a.test.ts` against the runtime asset. Keep images and logs outside git.

# Cyber Standard Studio review

This is the unmounted Standard model for #1834. The live truck still generates its geometry. The comparison original remains in the parent directory. Keep the review model outside the application, the lobby and the deployed build.

## Reference and scale

The production review uses [Tesla’s dimensions](https://www.tesla.com/ownersmanual/cybertruck/en_us/GUID-12A976DD-EB60-431B-AFF1-5A37E95006DB.html) at the medium air setting. The 5,682.9 mm length includes the 878.3 mm front overhang and 1,169.6 mm rear overhang. Track is 1,772 mm and wheelbase is 3,635 mm. The body is 2,031.6 mm wide. The 2,200.7 mm measurement is across folded mirrors. The Studio truck has the mirrors open at 2,413.3 mm.

The roof is 1,793.8 mm high over 257 mm of clearance. High, Very High and Extract increase both dimensions together. The [all-terrain tire](https://www.tesla.com/ownersmanual/cybertruck/en_us/GUID-9284C9F2-A2F2-4604-83BF-6599F47766B7.html) is LT285/65R20. The B-pillar rake, glass perimeter, folded edges, light cutouts and wheel face are estimates from photographs.

## Rebuild

Use Blender 5.3, gltfpack 1.3 and Node 24. Run this from the repository root in an ordinary Nexus job with Blender and gltfpack on the path. Set the output directory to a fresh folder outside the checkout.

Report the gate's level 6 gzip count with the Nexus Node version. Different zlib builds can produce different byte counts for the same GLB.

```sh
blender --background --factory-startup --disable-autoexec --python-exit-code 1 \
  --python src/vehicles/cyber/blender/cyber_class_a.py -- \
  --review --studio --out "$NEXUS_OUT"
node tools/check-shipped-assets.mjs --vehicle "$NEXUS_OUT/cyber-base.glb"
```

Pass `--gltfpack` with an executable path if needed. Add `--draft` for a quick four-frame lighting pass. Without `--review` the script produces raw modular authoring controls. Never ship those files.

The lint checks the evaluated steel, trim, cabin, glazing, lights, wheel templates and discrete distance models. It tests winding and signed volume per closed component. It also checks co-facing triangles for overlapping area in each assembled level. Boundary contact is legal. Read `topology.json` before reviewing the frames. The measurements in millimetres come from the assembled mesh and wheel origins. The near count includes four wheels and all four sets of Studio tread. The two distant counts include the plain cylinders that CyberSkin adds. The offline vehicle test counts the game wheels, near suspension instances and mesh draws.

## Inspect and repeat

Review the orthographic projections and all eight angles in `angles.png`. Trace the headlamps, tail lamps, sail pillars and roof rails in `details.png`. Inspect `front.png`, `rear.png`, `shutline.png` and `arch.png` at full size. Look for breaks across the two-segment folds, 3 mm recessed seams, wheel wells and tire shoulders. Correct the generator, rerun the lint and compare the same views.

The Studio stills show the Blender geometry sent to the packer, with weighted face normals and short-range vertex occlusion. Studio varies steel roughness procedurally to show the brushing under raking light. The GLB stores the occlusion in `COLOR_0` and carries no texture maps. The shared decoder preserves it when baking the node transforms. The current static batching path drops vertex color, so a future live integration must carry that channel through the showroom and check it in the Lab.

## Tire and integration checks

`Studio_Tread` contains the physical crown blocks and outer shoulder blocks for Studio inspection. The relief adds 10 mm to the casing radius. It is a separate sibling in the review file, so the detached game fixture takes only `Wheel_Spin` and `Wheel_Caliper`. The shared `tyre` shader supplies crown detail on the smooth casing. Keep the Studio node out of future game exports. Never apply both forms of tread to a wheel.

The live procedural truck retains its original dimensions and hardware. Before a live mount, fit the smooth casing to the target rolling radius and synchronize the wheel stations, suspension, cockpit, cameras, lights, hitch and gear ports under Rule 9. The production exterior omits the game’s thruster bells. Check the shader relief, tread contacts and vertex colors in the Lab.

Only copy the compressed `cyber-base.glb` into this directory. Keep images and logs outside git. Run `tests/vehicles2/cyber-class-a.test.ts` against the staged file. It decodes the packed geometry into a detached test fixture without changing any vehicle selection or loading path.

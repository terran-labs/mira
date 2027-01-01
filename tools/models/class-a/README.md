# Cyber Standard Studio review

This is the unmounted Standard model for #1834. The live truck still generates its geometry. The comparison original remains in the parent directory. Keep the review model outside the application, the lobby and the deployed build.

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

The lint checks the evaluated steel, trim, cabin, glazing, lights, wheel templates and discrete distance models. It tests winding and signed volume per closed component. It also checks co-facing triangles for overlapping area in each assembled level. Boundary contact is legal. Read `topology.json` before reviewing the frames. The near count includes four wheels. The other two include the plain cylinders that CyberSkin adds. The offline vehicle test also counts the near suspension instances and mesh draws.

## Inspect and repeat

Review the orthographic projections and all eight angles in `angles.png`. Trace the headlamps, tail lamps, sail pillars and roof rails in `details.png`. Inspect `front.png`, `rear.png`, `shutline.png` and `arch.png` at full size. Look for breaks across the two-segment folds, 3 mm recessed seams, wheel wells and tire shoulders. Correct the generator, rerun the lint and compare the same views.

The Studio stills show the Blender geometry sent to the packer, with weighted face normals and short-range vertex occlusion. They exclude runtime effects such as procedural tire tread. The GLB stores the occlusion in `COLOR_0`. The shared decoder preserves it when baking the node transforms. The current static batching path drops vertex color, so a future live integration must carry that channel through the showroom and check it in the Lab.

Only copy the compressed `cyber-base.glb` into this directory. Keep images and logs outside git. Run `tests/vehicles2/cyber-class-a.test.ts` against the staged file. It decodes the packed geometry into a detached test fixture without changing any vehicle selection or loading path.

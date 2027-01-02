# Particle intersections (#2011)

This source audit groups emitters by the material they draw. “Depth fade” means the shared opaque depth read on WebGPU and WebGL, at every preset. The device safety gate still omits that read on WebKit and touch hardware by default. The table describes implementation, not a visual test result for every emitter.

| System and source | Previous contact behaviour | Current treatment |
| --- | --- | --- |
| MonumentSystem, monumentMotes | Clearing radius could send the orbit through stone. Discs ended abruptly at walls. | Fit every orbit, including extra chorus motes, to generated triangles. Reserve room for drift and cap the halo at the available clearance on each note. Circle a solid spire outside its foot. Add a hot centre, coloured halo and depth fade. |
| MaterializationPad, arrivalLook | Soft edges on pad sparks and arrival light, hard against solids. | Depth fade on sparks, column and light volume. The floor flash and vehicle silhouette follow their surfaces. |
| SunkenStructureSystem, biosphereFx | Beam, aura and mist could cut through scenery. | Fade at opaque depth. Retain the structure and glass materials. |
| fireflies, mireFireflies, glowWorms, skyFloor/lights | Luminous sprites and cave cards had soft rims only. | Depth fade on both swarms, cave lights, silk and seabed lights. The cave wall wash stays on the rock. |
| Emitters, LavaAmbient, lavaParticleMaterials | Vents, flames, ash, embers and smoke already read depth above Minimal. | Keep the shared flame, ember and smoke fades at every preset. |
| LavaBankEmbers, volcanics | Bank sparks, fumes and geyser plumes used the same quality gate. | Retain their size and material fades at every preset. |
| yetiCamp/fire/wisps, cave/chimneyPlume, coldAir | Hearth wisps had depth. Chimney smoke and cold mist could cut against rock. | Keep hearth clearance and existing wisp fade. Fade chimney light and cover together, plus cold mist. |
| SandGusts, dustDevils | Terrain following and edge shaping left hard intersections on vertical faces. | Fade grains, veils and vortex dust against scene depth. |
| Spindrift, ThermalPlumes | Snow strips, ice crystals, steam and spring bubbles only shaped their own edges. | Fade each batch at contact. |
| water/spray, spraySim | Mist and wisps read depth. Other splash cards could slice through hulls or water. | Fade all airborne sheets, droplets, glints and plumes once, including lava. Interpolate clearance above water. Leave wake strips, rings and foam on the film. |
| water/falls, water/mist | Fall sheets met rocks abruptly. Foot mist already read depth. | Fade sheets and retain mist depth at every preset. |
| water/bubbles, motes | Rim and disc fades on bubbles, suspended silt, plankton and liquid sparks. | Add depth at hulls and terrain. Keep existing liquid bounds and hull avoidance. |
| LakeFloorScenery, ventFauna, WhaleSharks, belugaRings | Rising vent bubbles, breath bubbles and rings had only local shaping. | Fade at solid depth and retain lifecycle and surface bounds. |
| whaleBreath, Mire waterLife/spray | Crossed breath cards and water ribbons could cut against animals or banks. | Depth fade with existing above and below water registration. |
| ParticleBatch, sprites, snowSpray | Vehicle and spaceport dust, exhaust, fire, boost, snow, silt, debris, materialisation and fireworks shared a fade. Dust kept a positive contact bias. | Remove the bias, cover all presets and use shared air for firework flash and smoke. |
| motorSparks, JetPlume, RibbonBatch | Motor arcs, exhaust volumes and trails could meet hard edges. | Fade the sparks, plume and free trails. Preserve tyre prints as ground decals. |
| SparkBatch, bungee/tether, chargeField | Impact, portal and firework sparks, grapple effects and charge light had hard depth tests. | Fade particle cards and cord light. Keep the water splits. |
| pester/cloud, PlasmaVolumes, PlasmaLights | Pester haze and light used the old gate. Plasma allowed positive penetration. | Retain depth on every preset. End the plasma volume at scene depth and keep projected light on the receiver. |
| Lasers, waterComet, yoink/field | Bolt glows, liquid tails and field light used local shape fades. | Add solid contact fades and keep the submerged mask. |
| UFO craft styles and mist, motion/fx | Halos, cloud, motes, wisps, streaks and beams had mixed coverage. | Fade against the lab depth buffer where supplied, otherwise use shared depth. Ground pool stays attached. |
| theLab/specimens, vehicleLab/underwater, hoverSub/effects | Specimen dust and plasma, underwater specks, hover dust, thrust and bubbles lacked contact fades. | Use the same depth helper as gameplay. |
| Chime ash, tyre prints, scorch marks, pulse rings, ground glow, wakes | Shapes drawn directly on a supporting surface. | Intentional contact. Fading at the receiver would erase the effect. |
| UFO theatre locator | Diagram beacon visible through the planet. | Exempt overlay with depth testing disabled. |
| Portal throat, Big Red charge shells, Yoink wave, headlamps, shields | Modelled surfaces or projected lighting. | Keep their geometry, ray or receiver tests. Detached sparks and glow batches are covered above. |
| Flora, lanterns, petals, birds, Mire veil, weather | Props, cutouts, creatures and atmosphere. | No separate free petal, lantern or rainfall particle emitter found. Snow and airborne grit are covered above. |

/**
 * The one material every rock built by the cave foundation wears (issue #288): cavern walls,
 * roofs, pillars and portal collars, and spring cave hoods welded into their slope.
 *
 * Its whole job is the join. A vertex's `cavernSkin` says how much it is still the hill: at 1
 * the colour is the terrain's own ground colour at that spot, with no relief of its own, so
 * where the rock runs into the ground the two are the same surface to the eye; toward 0 it
 * becomes rock, with the reef's stone (bedding, grain, crevices, relief). `cavernLight` darkens
 * with depth and `cavernGlow` lights a lava spring's vault.
 *
 * At a mouth the hill's skin and the terrain's ground both pass through the same bare earth into
 * the same stone by the signed distance to the threshold (#817, mouthBlend.ts), so the change of
 * material between this rock and the ground is drawn the same from both sides.
 *
 * One instance per world, shared by the systems that use it, so it is one node graph and one
 * set of pipelines however many caves there are.
 */
import * as THREE from 'three/webgpu'
import { abs, attribute, cameraPosition, cos, diffuseColor, float, Fn, fract, If, max, mix, mx_noise_float, normalGeometry, normalView, positionWorld, renderGroup, select, sin, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { stoneLook } from '../BenthicReef'
import { terrainLook } from '../settings'
import { useAdaptiveRoughEnvironment } from '../vegBlend'
import type { GroundNode as N, TerrainMaterial } from '../material'
import { caveBounce, caveBounceGround, caveBounceKnee, caveMouthSky, caveMouthSkyGain } from './caveBounce'
import { outdoorMinimum } from '../alpineCliffs/surface'
import { caveFillFollowsAccess } from './skyAccessParams'
import { caveMinimumRadiance, doorwayInside, ownRockGlow } from './skyAccessNodes'
import { POOL_SUN } from './sunReach'
import { CAVE_LIGHT_HUE, caveAccessAt, caveOwnRockAt, caveThresholdAt } from '../../sky/terminatorNodes'
import { mouthBlendAt, mouthDamp, mouthEarthColour, mouthFieldNear, mouthSkyShare, mouthSurface, setMouthStoneProfile } from './mouthBlend'

/** Skin weight where the clipmap takes over the entire surface. */
export const OUTER_ROCK_ISO = 0.14

/** Procedural cave-rock biome profile (#805). */
export interface CaveRockBiomeProfile {
  /** Damp moss and lichen vein weight on Alpine, Tropic, and Mire cave ledges and walls [0..1]. */
  moss: number
  /** Crystalline frost dusting and facet sparkle on Glacial caves [0..1]. */
  frost: number
  /** Warm deep-basalt ember micro-fissure weight on Fire and Obsidian caves [0..1]. */
  ember: number
  /** Layered sedimentary canyon banding weight on Desert, Badlands, and Mars caves [0..1]. */
  canyon: number
  /** Wet-floor and mineral seepage specular sheen strength (roughness reduction) [0..1]. */
  wetSheen: number
  /** Linear RGB tint for biome-specific mineral, moss, frost, or ochre strata bands. */
  mineralTint: readonly [number, number, number]
}

const CAVE_ROCK_PROFILES: readonly CaveRockBiomeProfile[] = [
  // 0: Fire (Volcanic)
  { moss: 0, frost: 0, ember: 1.0, canyon: 0.25, wetSheen: 0.50, mineralTint: [0.54, 0.32, 0.22] },
  // 1: Desert
  { moss: 0, frost: 0, ember: 0, canyon: 1.0, wetSheen: 0.24, mineralTint: [0.76, 0.46, 0.24] },
  // 2: Alpine
  { moss: 0.85, frost: 0, ember: 0, canyon: 0.22, wetSheen: 0.85, mineralTint: [0.22, 0.42, 0.19] },
  // 3: Tropic (Archipelago)
  { moss: 1.0, frost: 0, ember: 0, canyon: 0.22, wetSheen: 0.95, mineralTint: [0.16, 0.48, 0.26] },
  // 4: Glacial (Ice)
  { moss: 0, frost: 1.0, ember: 0, canyon: 0.18, wetSheen: 0.92, mineralTint: [0.58, 0.84, 1.0] },
  // 5: Obsidian
  { moss: 0, frost: 0, ember: 0.65, canyon: 0.25, wetSheen: 0.52, mineralTint: [0.44, 0.34, 0.48] },
  // 6: Badlands
  { moss: 0, frost: 0, ember: 0, canyon: 1.0, wetSheen: 0.24, mineralTint: [0.78, 0.38, 0.20] },
  // 7: Moon
  { moss: 0, frost: 0, ember: 0, canyon: 0.42, wetSheen: 0.18, mineralTint: [0.62, 0.66, 0.72] },
  // 8: Mire (Swamp)
  { moss: 1.0, frost: 0, ember: 0, canyon: 0.22, wetSheen: 0.95, mineralTint: [0.26, 0.40, 0.16] },
  // 9: Mars (Ares)
  { moss: 0, frost: 0, ember: 0, canyon: 0.85, wetSheen: 0.22, mineralTint: [0.68, 0.30, 0.18] },
]

/** Resolve the procedural cave-rock biome profile for a `terrain.look` index (finite, clamped). */
export function caveRockBiomeProfile(look: number): CaveRockBiomeProfile {
  if (!Number.isFinite(look)) return CAVE_ROCK_PROFILES[0]
  const idx = Math.max(0, Math.min(CAVE_ROCK_PROFILES.length - 1, Math.round(look)))
  return CAVE_ROCK_PROFILES[idx]
}

export interface CaveRock {
  material: THREE.MeshStandardNodeMaterial
  /**
   * Sunlight falling on open level ground right now: the sun's colour times its intensity times its
   * height (ProceduralTerrain sets it once a frame). The cave fill (#602) is a share of it.
   */
  sunOnGround: { value: THREE.Color }
  /** Linear colour of the planet's open ground (groundTone.ts, the terrain's palette), for the fill's tint. */
  outsideGround: { value: THREE.Vector3 }
  /** The sky's light on an up-facing surface in the open: the hemisphere light's sky colour (Environment.ts). */
  skyLight: { value: THREE.Vector3 }
  /** Strength of the lava glow inside caves (`world.springCaveGlow`). */
  lavaGlow: { value: number }
  /** Seconds, for the glow's slow flicker. */
  clock: { value: number }
  dispose(): void
}

export interface CaveRockOptions {
  /** True for natural stone/ice arches so they share `cave-rock`'s GPURenderPipeline (~105 KB saved on land worlds). */
  isArch?: boolean
}

export function createCaveRock(look: TerrainMaterial, opts: CaveRockOptions = {}): CaveRock {
  const isArch = !!opts.isArch
  // Set once a frame for every cave (Caverns.update) and read by every rock mesh: one write a
  // pass in the render group, not one for each mesh sharing the material.
  const lavaGlow = uniform(1).setGroup(renderGroup), clock = uniform(0).setGroup(renderGroup)
  // Sunlight on the ground outside (#602, light.caveBounce), set once a frame for every cave.
  const sunOnGround = uniform(new THREE.Color(0, 0, 0)).setGroup(renderGroup)
  const outsideGround = uniform(new THREE.Vector3(1, 1, 1)).setGroup(renderGroup)
  const skyLight = uniform(new THREE.Vector3(0, 0, 0)).setGroup(renderGroup)
  const groundShare = uniform(caveBounceGround.value).setGroup(renderGroup)
  groundShare.onRenderUpdate(() => caveBounceGround.value)
  const bounce = uniform(caveBounce.value).setGroup(renderGroup)
  const kneeShare = uniform(caveBounceKnee.value).setGroup(renderGroup)
  kneeShare.onRenderUpdate(() => caveBounceKnee.value)
  // Ground elevation for damp wall staining. Unrelated meshes stay dry.
  const floorY = uniform(-1e5).onObjectUpdate(({ object }) => (object?.userData.caveFloorY as number | undefined) ?? -1e5)
  // Share of this cavern's floor in direct sun (sunReach.ts).
  const sunShare = uniform(0).onObjectUpdate(({ object }) => (object?.userData.caveSunShare as number | undefined) ?? 0)
  // Daylight bounced upward off a cold water spring's sunlit mouth and pool onto its walls and
  // overhead vault (#660): 1 on welded cold water spring caves, 0 on dry caverns, arches and lava springs.
  const waterBounce = uniform(0).onObjectUpdate(({ object }) => (object?.userData.springWaterBounce as number | undefined) ?? 0)
  // The sky seen through this cavern's mouth (#644): its horizon colour this frame, per mesh
  // (Caverns.ts); black on anything that never set it, which has no fill baked anyway.
  const mouthColour = new THREE.Vector3()
  const mouthSky = uniform(mouthColour).onObjectUpdate(({ object }) => {
    const c = object?.userData.caveMouthSky as [number, number, number] | undefined
    return c ? mouthColour.set(c[0], c[1], c[2]) : mouthColour.set(0, 0, 0)
  })
  const mouthShare = uniform(caveMouthSky.value).setGroup(renderGroup)
  mouthShare.onRenderUpdate(() => caveMouthSky.value)
  const mouthGain = uniform(caveMouthSkyGain.value).setGroup(renderGroup)
  mouthGain.onRenderUpdate(() => caveMouthSkyGain.value)
  bounce.onRenderUpdate(() => caveBounce.value)
  // How much the light bounced in through the mouth fades with the cave's sky access (#715).
  const fillFollows = uniform(caveFillFollowsAccess.value).setGroup(renderGroup)
  fillFollows.onRenderUpdate(() => Math.min(1, Math.max(0, caveFillFollowsAccess.value)))
  // Biome-reactive procedural rock profile packed into two shared renderGroup vec4s (#805, 0 extra textures).
  const initProf = caveRockBiomeProfile(terrainLook.value)
  const biomeAVec = new THREE.Vector4(initProf.moss, initProf.frost, initProf.ember, initProf.canyon)
  const biomeBVec = new THREE.Vector4(initProf.mineralTint[0], initProf.mineralTint[1], initProf.mineralTint[2], initProf.wetSheen)
  setMouthStoneProfile(Math.max(initProf.moss, initProf.frost), initProf.frost)
  const biomeA = uniform(biomeAVec).setGroup(renderGroup).onRenderUpdate(() => {
    const pr = caveRockBiomeProfile(terrainLook.value)
    // The mouth's shared stone tone follows the same profile (#817, mouthBlend.ts).
    setMouthStoneProfile(Math.max(pr.moss, pr.frost), pr.frost)
    return biomeAVec.set(pr.moss, pr.frost, pr.ember, pr.canyon)
  })
  const biomeB = uniform(biomeBVec).setGroup(renderGroup).onRenderUpdate(() => {
    const pr = caveRockBiomeProfile(terrainLook.value)
    return biomeBVec.set(pr.mineralTint[0], pr.mineralTint[1], pr.mineralTint[2], pr.wetSheen)
  })
  const stoneU = uniform(new THREE.Vector4(
    isArch ? 0.6 : 1.85,
    isArch ? 1.3 : 0.86,
    isArch ? 1 : 0.16,
    isArch ? 0.35 : 0.15,
  )).setGroup(renderGroup)
  const modeU = uniform(new THREE.Vector2(isArch ? 1 : 0, 0.85)).setGroup(renderGroup)
  const archOn = modeU.x.greaterThan(0.5)
  const p = positionWorld
  // Pack per-vertex rock attributes into one vec4:
  //   cave: (skin, light, glow, volcanic)
  //   arch: (iceLook, ao, 0, volcanic)
  const cavernData = attribute('cavernData', 'vec4')
  const a0 = cavernData.x
  const light = cavernData.y
  const glow = cavernData.z
  const volcanic = cavernData.w
  // The cavity fill (#602) has its own vertex value. It must never share one with the mask: the GPU
  // blends vertex values across each triangle, so a packed value unpacked with floor() steps into
  // contour lines wherever two corners differ. Arches carry no fill and their material never reads it.
  const fill = isArch ? float(0) : attribute('caveFill', 'float')
  // Where the rock's sky light is the mouth's (#644); arches carry none.
  const mouthW = isArch ? float(0) : attribute('caveMouth', 'float')
  // Continue the Sierra dip and perpendicular fracture directions from the
  // cliff through the exposed wall. Keep the grain fixed in world space.
  const bedY = p.y.sub(p.x.mul(0.081)).add(p.z.mul(0.04))
  const bedAt = select(archOn, p, vec3(p.x, bedY, p.z))
  const stone = stoneLook(p, { bedAt, scale: stoneU.x, relief: stoneU.y, bedding: stoneU.z, silt: stoneU.w })
  const lowWall = float(1).sub(smoothstep(0.65, 3.9, p.y.sub(floorY)))
  const strike = p.x.mul(0.84).sub(p.z.mul(0.54))
  const cross = p.x.mul(0.54).add(p.z.mul(0.84))
  // One surface across a cave mouth (#817, mouthBlend.ts): the signed distance to the threshold, from
  // the sky light's own cave lookup, and the weights the terrain's ground makes from it too.
  const threshold = caveThresholdAt(p)
  // 1 in a cave cut from its hill's own rock (#819), whose stone is the hill's, darker and wetter.
  const own = caveOwnRockAt(p)
  const caveMouth = mouthBlendAt(p, threshold).toVar()
  // Outside the threshold the cut's level rock lies under the same earth as the ground beside it: it
  // takes the ground's surface there and gives way to stone as the terrain does, by the same weight.
  // Walls stay rock. Nothing away from a cave near the camera, and never under the roof, where the
  // stone weight is 1: the cave's floor and back wall are stone (the owner, 24 December 2026).
  const floorSoil = mouthFieldNear(threshold).mul(float(1).sub(caveMouth.y)).mul(smoothstep(0.55, 0.85, normalGeometry.y))
  // The split edge must reach full ground albedo, roughness and relief together.
  const inside = select(archOn, float(1).sub(a0.mul(0.67)), float(1).sub(smoothstep(0, OUTER_ROCK_ISO, a0)).mul(float(1).sub(floorSoil))).toVar()
  const exteriorStoneFade = inside
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 })
  material.name = 'cave-rock'
  material.userData.ownNightMinimum = true
  // Take the threshold distance with the sky access (terminatorNodes.ts caveAccessHere).
  material.userData.caveThreshold = true
  material.userData.caveRock = true
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'underwater'
  // A cave's walls span the air they are seen through: they keep the per-pixel air (#771).
  material.userData.airVolume = false
  useAdaptiveRoughEnvironment(material, 0.84)
  // Evaluate stone.gain at top level (stone.normal already requires stone's height unconditionally
  // for 2x2 quad derivatives) so Three.js r187 emits stoneLook strictly once across color,
  // roughness, and normal instead of re-emitting it inside each If/ElseIf branch.
  // Share one groundColourPair pass (with slow/big macro noise in vertex varyings and one
  // emitted post-blend tail) across cave interiors, collar blends, and natural arches.
  // Rebuild colorNode if active ground biome flags (snow/alpine/lava) toggle across world switches.
  const buildColorNode = () => skipInNormalsPrePass(Fn(() => {
    // The mouth's weights first, at the top level: the shared cave lookup is assigned where it is first built.
    const mouth = vec4(caveMouth).toVar()
    const ny = normalGeometry.y.toVar()
    const steep = smoothstep(0.25, 0.65, float(1).sub(ny))
    const stoneGain = stone.gain.toVar()
    const rockVol = select(archOn, volcanic, volcanic.max(float(0.55).mul(own.oneMinus())))
    const outCol = vec3(stone.anchor, stone.anchor, stone.anchor).toVar()
    const wantRock = archOn.or(inside.greaterThan(0.001))
    const wantGround = archOn.not().and(inside.lessThan(0.999))
    const { rockBase, groundCol } = look.groundColourPair(p, ny, rockVol, volcanic, wantRock, wantGround)
    If(archOn, () => {
      outCol.assign(rockBase.mul(stoneGain))
      If(a0.greaterThan(0.001), () => {
        const tinted = vec3(rockBase).toVar()
        const iceW = a0.mul(modeU.y).toVar()
        If(iceW.greaterThan(0.001), () => {
          const iceTint = mix(vec3(0.54, 0.78, 0.94), rockBase, float(0.35).add(ny.max(0).mul(0.65)))
          tinted.assign(mix(rockBase, iceTint, iceW))
        })
        outCol.assign(tinted.mul(mix(vec3(1), stoneGain, inside)))
      })
      outCol.mulAssign(light)
    }).Else(() => {
      // Fade exterior stone-grain relief smoothly to 0 at the split so outer cavern collar
      // lips match surrounding stratified cliffs and grassy hillsides 1:1 (#662, #705).
      const cliffW = float(1).sub(smoothstep(0.52, 0.84, ny)).mul(0.45).mul(exteriorStoneFade)
      // The hill's skin through the same bare earth and stone as the terrain's ground beside it (#817).
      const groundShaded = mouthSurface(groundCol.mul(mix(vec3(1), stoneGain, cliffW)), mouth, steep, own)
      const rockCol = rockBase.mul(mix(vec3(1), stoneGain, inside)).toVar()
      // Procedural rock stratification, canyon banding, damp moss, mineral veins, and glacial frost (#805).
      If(inside.greaterThan(0.001), () => {
        const weather = mx_noise_float(vec3(strike.mul(0.8), bedY.mul(0.55), cross.mul(0.8))).toVar()
        const chip = stoneGain.g.sub(0.92).toVar()
        const strataCoord = bedY.add(weather.mul(0.74)).add(chip.mul(0.51)).toVar()
        const bandBroad = sin(strataCoord.mul(1.8)).mul(0.5).add(0.5)
        const bandFine = sin(strataCoord.mul(7.1).add(weather.mul(3))).mul(0.5).add(0.5)
        // Mineral partings break off at crossing joints and healed patches.
        const shear = mx_noise_float(vec3(strike.mul(0.44), cross.mul(0.51), bedY.mul(0.23))).toVar()
        const fracture = shear.mul(0.63).add(weather.mul(0.21)).add(chip.mul(0.15))
        const joint = abs(fract(strike.mul(0.28).add(bedY.mul(0.062)).add(fracture)).sub(0.5))
        const split = abs(fract(cross.mul(0.32).sub(bedY.mul(0.09)).sub(fracture)).sub(0.5))
        const parting = abs(fract(strataCoord.mul(0.47).add(shear.mul(0.33))).sub(0.5))
        const seams = float(1).sub(smoothstep(0.002, 0.023, joint.min(split).min(parting)))
          .mul(smoothstep(-0.16, 0.28, weather.add(chip))).toVar()
        const strength = max(biomeA.x, biomeA.y)
        const base = mix(vec3(0.32, 0.286, 0.24), vec3(0.39, 0.46, 0.51), biomeA.y)
        const grain = chip.mul(2.4).add(1).clamp(0.36, 1.55)
        const value = bandBroad.mul(0.1).add(bandFine.mul(0.07)).add(0.88)
          .add(weather.mul(0.54)).add(shear.mul(0.43)).sub(seams.mul(0.55)).sub(lowWall.mul(biomeB.w).mul(0.25))
        rockCol.assign(mix(rockCol, base.mul(grain), strength.mul(mix(float(0.89), float(0.3), own))).mul(value))
        // Layered sandstone and terracotta canyon bands on Desert, Badlands, and Mars.
        const canyonW = biomeA.w.mul(inside).toVar()
        If(canyonW.greaterThan(0.001), () => {
          const canyonTone = mix(biomeB.xyz.mul(0.72), biomeB.xyz.mul(1.22), bandBroad.mul(0.65).add(bandFine.mul(0.35)))
          const wallMask = float(1).sub(smoothstep(0.55, 0.92, ny)).mul(0.55).add(0.45)
          rockCol.assign(mix(rockCol, rockCol.mul(0.55).add(canyonTone.mul(0.45)), canyonW.mul(wallMask).mul(0.42).mul(float(1).sub(strength))))
        })
        // Damp moss and mineral streaks on Alpine, Tropic, and Mire cave ledges and walls.
        const mossW = biomeA.x.mul(inside).toVar()
        If(mossW.greaterThan(0.001), () => {
          const ledge = smoothstep(-0.15, 0.72, ny)
          const dampPatch = smoothstep(0.38, 0.88, sin(p.x.mul(0.41).add(sin(p.z.mul(0.29)).mul(1.8))).mul(cos(p.y.mul(0.53).sub(p.z.mul(0.37)))).mul(0.5).add(0.5))
          const mossMask = ledge.mul(dampPatch).mul(light.clamp(0.35, 1)).mul(mossW).mul(0.14)
          rockCol.assign(mix(rockCol, biomeB.xyz, mossMask))
        })
        // Thin deposits only where seepage follows a steep, open joint.
        const seep = smoothstep(0.15, 0.54, weather).mul(lowWall)
        const trail = float(1).sub(smoothstep(0.001, 0.007, joint))
        const calcite = trail.mul(seep).mul(float(1).sub(smoothstep(0.28, 0.7, abs(ny))))
        rockCol.assign(mix(rockCol, vec3(0.72, 0.66, 0.52), calcite.mul(0.25)))
        // Damp at the mouth (#817): the runs the ground's stone carries too (mouthSurface), and a soft
        // dark band along the rock's own open joints, under the brow and for the first metres in.
        const jointDamp = float(1).sub(smoothstep(0.02, 0.09, joint)).mul(smoothstep(-0.1, 0.4, weather))
        rockCol.mulAssign(float(1).sub(mouth.z.mul(steep).mul(0.6)).mul(float(1).sub(jointDamp.mul(mouthDamp(threshold)).mul(steep).mul(0.4))))
        // Organic crystalline rime frost and blue-ice glazing on Glacial caves (lit only, never self-luminous).
        const frostW = biomeA.y.mul(inside).toVar()
        If(frostW.greaterThan(0.001), () => {
          const rimeWarp = sin(p.x.mul(0.47).add(p.z.mul(0.39))).mul(1.9).add(cos(p.y.mul(0.61).sub(p.x.mul(0.29))).mul(1.3))
          const rimePatch = smoothstep(0.28, 0.86, sin(p.z.mul(0.33).add(rimeWarp)).mul(cos(p.x.mul(0.29).sub(p.y.mul(0.41)).add(rimeWarp.mul(0.6)))).mul(0.5).add(0.5))
          const iceVeins = smoothstep(0.72, 0.96, bandFine.mul(0.6).add(bandBroad.mul(0.4)))
          const ledgeRime = smoothstep(-0.15, 0.82, ny).mul(0.32).add(rimePatch.mul(0.26)).add(iceVeins.mul(0.18))
          const frostTone = mix(biomeB.xyz.mul(0.82), vec3(0.82, 0.92, 1.0), rimePatch)
          rockCol.assign(mix(rockCol, frostTone, ledgeRime.clamp(0, 0.65).mul(0.38).mul(frostW)))
        })
      })
      const blended = inside.greaterThanEqual(0.999).select(rockCol, inside.lessThanEqual(0.001).select(groundShaded, mix(groundShaded, rockCol, inside)))
      // On exterior hill skin (inside = 0), `light` carries pre-carve #428 baked cavity AO
      // applied through `aoNode` below (matching clipmap material.aoNode) plus gentle crevice
      // weathering matching clipmap `weathered`, while interior rock (inside = 1) scales albedo by
      // cave depth occlusion `light` as before (#662, #762).
      const exteriorWeathered = float(1).sub(float(1).sub(light).mul(0.24))
      outCol.assign(blended.mul(mix(exteriorWeathered, light, inside)))
    })
    return outCol
  })(), vec3(0.5))
  material.colorNode = buildColorNode()
  // On the hill's skin the baked cavity light, times the sky the brow leaves it, as the ground has it (#817).
  material.aoNode = skipInNormalsPrePass(select(archOn, float(1), mix(light.mul(mouthSkyShare(threshold, own)), float(1), inside)), float(1))
  material.customProgramCacheKey = () => `cave-rock${look.groundBiomeKey ?? (look.hasSnow ? '-snow' : '')}`
  const stopBiome = (look.onGroundBiomeChange ?? look.onSnowChange)?.(() => {
    material.colorNode = buildColorNode()
    material.needsUpdate = true
  })
  if (stopBiome) material.addEventListener('dispose', stopBiome)
  material.roughnessNode = skipInNormalsPrePass(Fn(() => {
    const baseRough = select(archOn, mix(float(0.42), stone.roughness, inside), mix(float(0.92), stone.roughness, inside)).toVar()
    // Wet-floor mineral sheen, damp seepage streaks, and glacial ice glints inside caves (#805):
    // lowers roughness so headlights and crystals catch rich specular highlights without breaking #715 darkness.
    If(archOn.not().and(inside.greaterThan(0.001)), () => {
      const ny = normalGeometry.y
      const dampFloor = smoothstep(0.28, 0.92, ny)
      const seepage = smoothstep(0.45, 0.90, sin(p.x.mul(0.37).add(p.z.mul(0.31))).mul(cos(p.y.mul(0.65).sub(p.x.mul(0.19)))).mul(0.5).add(0.5))
      const frostGlint = biomeA.y.mul(0.42)
      const wetW = dampFloor.mul(0.3).add(lowWall.mul(0.48)).add(seepage.mul(0.32)).add(waterBounce.mul(0.35)).add(frostGlint).clamp(0, 1).mul(biomeB.w).mul(inside)
      baseRough.assign(mix(baseRough, float(0.34), wetW))
    })
    return baseRough
  })(), float(1))
  material.normalNode = stone.normal(select(archOn, inside, max(inside, float(1).sub(smoothstep(0.52, 0.84, normalGeometry.y)).mul(0.5).mul(exteriorStoneFade))))
  material.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const out = vec3(0).toVar()
    const g = glow.mul(lavaGlow).toVar()
    // Positive glow only: warm magma cavern bounce on hot lava springs (#660 removes cyan water-spring emissive).
    If(g.greaterThan(0.001), () => {
      // Fade interior magma bounce past 120..260 m so distant mountain caves never
      // read as a bright floating disc across a dark valley at night (#615).
      const dCam = p.sub(cameraPosition)
      const distFade = float(1).sub(smoothstep(120 * 120, 260 * 260, dCam.dot(dCam))).toVar()
      If(distFade.greaterThan(0.001), () => {
        const pulse = sin(clock.mul(1.5).add(p.x.mul(0.22)).add(p.z.mul(0.19))).mul(0.12).add(0.94)
        out.assign(vec3(1.25, 0.28, 0.03).mul(g).mul(pulse).mul(distFade))
      })
    })
    // Subtle glowing ember hairline fractures in localized deep volcanic basalt pockets (#805, distance-faded #615).
    const emberW = biomeA.z
    If(archOn.not().and(emberW.greaterThan(0.001)).and(inside.greaterThan(0.35)), () => {
      const dCam = p.sub(cameraPosition)
      const distFade = float(1).sub(smoothstep(90 * 90, 200 * 200, dCam.dot(dCam))).toVar()
      const deepMask = smoothstep(0.84, 0.38, light)
      If(distFade.greaterThan(0.001).and(deepMask.greaterThan(0.001)), () => {
        const wallMask = float(1).sub(smoothstep(0.48, 0.86, abs(normalGeometry.y)))
        const warpA = sin(p.z.mul(1.37).add(p.y.mul(0.91))).mul(0.85).add(cos(p.x.mul(2.15).sub(p.z.mul(1.73))).mul(0.35))
        const warpB = cos(p.x.mul(1.29).sub(p.y.mul(1.13))).mul(0.85).add(sin(p.z.mul(2.31).add(p.y.mul(1.67))).mul(0.35))
        const ridgeA = smoothstep(0.980, 0.998, abs(sin(p.x.mul(1.42).add(p.y.mul(1.85)).add(warpA))))
        const ridgeB = smoothstep(0.980, 0.998, abs(sin(p.z.mul(1.53).sub(p.y.mul(1.61)).add(warpB))))
        const crack = max(ridgeA, ridgeB.mul(0.85))
        const pocketA = sin(p.x.mul(0.23).sub(p.z.mul(0.19))).mul(cos(p.y.mul(0.29).add(p.x.mul(0.14))))
        const pocketB = sin(p.z.mul(0.41).add(p.y.mul(0.33)))
        const pocket = smoothstep(0.58, 0.92, pocketA.mul(0.6).add(pocketB.mul(0.4)).mul(0.5).add(0.5))
        const pulse = sin(clock.mul(1.3).add(p.x.mul(0.35)).add(p.z.mul(0.29))).mul(0.22).add(0.78)
        out.addAssign(vec3(1.18, 0.24, 0.025).mul(crack.mul(pocket).mul(wallMask).mul(deepMask).mul(emberW).mul(pulse).mul(distFade).mul(0.42)))
      })
    })
    // Sunlight bounced in through a dry cavern's mouth (#602). The sunlit ground in front of the mouth
    // and the first metres of rock throw light deeper in. Its size is a multiple (light.caveBounce)
    // of the sunlight on open ground; its colour mixes the rock's and the outside ground's
    // (light.caveBounceGround); it lands mostly on the up-facing floor. It makes up a shortfall,
    // judged coarsely, never per pixel: it fades out as the sun on the share of this cavern's floor
    // it reaches (sunReach.ts) plus the sky's light on its rock approaches light.caveBounceKnee of open
    // sunlight. So a dim cavern gets the full lift, a well-lit one little or none, and the marks and
    // small shadows inside either keep their darkness. Zero in front of the portal, outside the
    // cave, on arches and hot lava springs (no fill baked), at night, and with the setting at 0.
    // Cold water spring caves (`waterBounce > 0.5`) use their own upward water-bounce path below (#660).
    // Light that came in through the mouth fades with depth like the rest of the sky's (#715), by
    // light.caveFillFollowsAccess: 0 keeps #602's fill at full depth.
    // The sky light's own lookup, shared (terminatorNodes.ts): one texture read a pixel, not two.
    const access = float(caveAccessAt(p)).toVar()
    // A driver adapts to the dark in close quarters. Seen across the
    // valley, the same artificial fill made a flat bright wall visible
    // through the mouth. Fade only the extra light, leaving direct sun,
    // hemisphere light and the minimum visibility floor intact.
    const toEye = cameraPosition.sub(p).toVar()
    const adaptation = float(1).sub(smoothstep(12 * 12, 34 * 34, toEye.dot(toEye))).toVar()
    const reach = mix(float(1), access, fillFollows).mul(mix(float(0.12), float(1), adaptation)).toVar()
    // Walls never go fully black (#715, the owner 15 December 2026): a faint cool light on every cave rock surface
    // under cover, never an arch, strongest where the rock faces the eye so the passage keeps its shape. In open air
    // it gives way to the open ground's, as on the terrain beside it (terrain/material.ts), and arches stand in the
    // open: this material adds its own minimum, so the sky's light adds none for it (#1156).
    const within = doorwayInside(access, threshold, own).mul(select(archOn, float(0), float(1))).toVar()
    const { form, floor: openFloor } = outdoorMinimum(normalView)
    const least = vec3(openFloor).toVar()
    If(within.greaterThan(0.001), () => {
      // Keep the edge visibility floor. Let brighter mineral faces catch
      // neutral fill instead of painting the entire wall the same sky hue.
      const mineral = diffuseColor.rgb.div(light.max(0.25)).mul(vec3(1.15, 1, 0.9))
      const lift = mineral.mul(1.75).clamp(0, 1.4)
      const fillTint = mix(caveMinimumRadiance, vec3(caveMinimumRadiance.g).mul(vec3(1.02, 1, 0.98)), inside)
      least.assign(mix(least, fillTint.mul(form).mul(lift.mul(inside).mul(adaptation).add(1)).mul(ownRockGlow(diffuseColor.rgb.div(light.max(0.25)), own, p)), within))
    })
    out.addAssign(least)
    If(fill.greaterThan(0.001).and(bounce.greaterThan(0)).and(waterBounce.lessThan(0.5)), () => {
      // The rock's own colour, before the baked darkening with depth (`light`, down to 0.38): that
      // darkening stands for the direct light lost deep in, so keeping it would darken the bounce
      // twice (#602 tuning frames, 12 December 2026).
      const rgb = diffuseColor.rgb.div(light.max(0.25))
      const rockHue = rgb.div(max(max(rgb.r, rgb.g), max(rgb.b, float(0.001))))
      // The ground at the mouth is bare earth now (#817): the bounce carries earth, never the meadow's green.
      const og = mouthEarthColour(outsideGround, vec4(0, 0, 0, 0)).toVar()
      const groundHue = og.div(max(max(og.r, og.g), max(og.b, float(0.001))))
      const hue = mix(rockHue, groundHue, groundShare)
      const floorWeight = normalGeometry.y.mul(0.7).add(0.3).clamp(0.15, 1)
      // How much light this rock already gets, judged coarsely and without its colour: the sky's
      // light times the baked cave value (per vertex, so smooth across triangles: marks and small
      // shadows do not count), plus the sun on the share of this cavern's floor it reaches. The
      // fill makes up the gap to light.caveBounceKnee of the sunlight on open ground, softly.
      const sunLum = sunOnGround.r.mul(0.2126).add(sunOnGround.g.mul(0.7152)).add(sunOnGround.b.mul(0.0722))
      const skyLum = skyLight.x.mul(0.2126).add(skyLight.y.mul(0.7152)).add(skyLight.z.mul(0.0722))
      const received = light.mul(skyLum).add(sunShare.mul(sunLum))
      const target = sunLum.mul(kneeShare).max(1e-5)
      const shortfall = float(1).sub(smoothstep(0.5, 1, received.div(target)))
      out.addAssign(rgb.mul(hue).mul(sunOnGround).mul(fill.mul(bounce).mul(floorWeight).mul(shortfall).mul(reach).mul(1 / Math.PI)))
    })
    // Daylight reflected upward off a cold water spring's sunlit mouth and water surface onto its
    // curved rock walls and overhead vault (#660). Driven strictly by `sunOnGround` (zero at night
    // so headlights govern dark caves) and `fill` (zero on exterior hill skin), active on both
    // production and beta so removing the fake cyan glow never crushes daytime caves to black.
    If(fill.greaterThan(0.001).and(waterBounce.greaterThan(0.5)), () => {
      const rgb = diffuseColor.rgb.div(light.max(0.25))
      // Upward bounce from the water floor favours downward-facing ceilings and curved walls (-N.y),
      // while fading gently deeper into the back of the vault via `light` (0.38..1.0).
      const ceilingWall = float(1).sub(normalGeometry.y.mul(0.35)).clamp(0.65, 1.35)
      const depthFade = light.mul(0.55).add(0.45)
      // A pool passes on only the sun it has: a cave in its hill's shadow throws none (#819).
      const has = mix(float(1), sunShare.mul(POOL_SUN).min(1), own)
      out.addAssign(rgb.mul(sunOnGround).mul(fill.mul(ceilingWall).mul(depthFade).mul(reach).mul(has).mul(0.55 / Math.PI)))
    })
    return out
  })(), vec3(0))
  // The sky a cavern's rock sees (#644): from just outside the portal on the mouth's own rock
  // (caveMouth, 0 on open ground), a share of
  // its sky ambient takes the hue of the horizon its mouth looks at, at the ambient's own
  // luminance (mouthSky.ts says why), so the zenith's colour (violet on some worlds) gives way to
  // the mouth's and the brightness stays. Done where three reads the ambient: the hemisphere
  // light's irradiance, the sky reflection's irradiance and its radiance, before the lighting
  // model uses them. Nothing on arches; nothing with light.caveMouthSky at 0.
  if (!isArch) {
    const w0 = mouthW.mul(mouthShare).clamp(0, 1)
    const m = vec3(mouthSky)
    // Where no mouth colour is set (black), keep the ambient: the mix weight drops to 0.
    const mLum = m.x.mul(0.2126).add(m.y.mul(0.7152)).add(m.z.mul(0.0722))
    const mouthUnit = m.div(mLum.max(1e-6))
    const w = w0.mul(mLum.greaterThan(1e-6).select(float(1), float(0)))
    const recolour = (x: N): N => {
      const l = x.x.mul(0.2126).add(x.y.mul(0.7152)).add(x.z.mul(0.0722))
      // Under the roof, the ground hemisphere is stone. Retain the
      // measured irradiance but lose the green cast from open grassland.
      const bounced = mix(x, mouthUnit.mul(l).mul(mouthGain), w)
      const stony = max(biomeA.x, own)
      const neutral = mix(vec3(1), vec3(CAVE_LIGHT_HUE[0], CAVE_LIGHT_HUE[1], CAVE_LIGHT_HUE[2]), stony)
      return mix(bounced, neutral.mul(l), inside.mul(stony).mul(0.9))
    }
    class CaveAmbientLighting extends THREE.PhysicalLightingModel {
      override indirect(builder: THREE.NodeBuilder): void {
        const ctx = (builder as unknown as { context: { irradiance?: N; iblIrradiance?: N; radiance?: N } }).context
        // A plain mix: with w at 0 (outside the cave, the setting off) it is the ambient unchanged.
        for (const key of ['irradiance', 'iblIrradiance', 'radiance'] as const) {
          const x = ctx[key]
          if (x) x.assign(recolour(x))
        }
        super.indirect(builder)
      }
    }
    material.setupLightingModel = () => new CaveAmbientLighting()
  }
  applyCurve(material)
  return { material, lavaGlow, clock, sunOnGround, outsideGround, skyLight, dispose: () => material.dispose() }
}

/** A geometry for the cave rock material from plain arrays. `fill` is the cavity fill, 0 where absent. */
export function caveRockGeometry(name: string, a: {
  positions: Float32Array; normals: Float32Array; volcanic: Float32Array
  skin: Float32Array; light: Float32Array; glow: Float32Array; indices: Uint32Array; fill?: Float32Array; mouth?: Float32Array
}): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.name = name
  const { skin, light, glow, volcanic, fill, mouth } = a
  const count = skin.length
  const cavernData = new Float32Array(count * 4)
  for (let i = 0, o = 0; i < count; i++, o += 4) {
    cavernData[o] = skin[i]
    cavernData[o + 1] = light[i]
    cavernData[o + 2] = glow[i]
    cavernData[o + 3] = volcanic[i]
  }
  // Arches and hot lava spring caves pass no fill/mouth (zeros, so no daylight bounce there);
  // dry caverns (#602/#644) and cold water spring caves (#660) bake both strictly on interior rock.
  const caveFill = new Float32Array(count)
  if (fill) for (let i = 0; i < count; i++) { const v = fill[i]; caveFill[i] = !Number.isFinite(v) || v < 0 ? 0 : v > 1 ? 1 : v }
  const caveMouth = new Float32Array(count)
  if (mouth) for (let i = 0; i < count; i++) { const v = mouth[i]; caveMouth[i] = !Number.isFinite(v) || v < 0 ? 0 : v > 1 ? 1 : v }
  g.setAttribute('position', new THREE.BufferAttribute(a.positions, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(a.normals, 3))
  g.setAttribute('cavernData', new THREE.BufferAttribute(cavernData, 4))
  g.setAttribute('caveFill', new THREE.BufferAttribute(caveFill, 1))
  g.setAttribute('caveMouth', new THREE.BufferAttribute(caveMouth, 1))
  g.setIndex(new THREE.BufferAttribute(a.indices, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

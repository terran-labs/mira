/**
 * The one material every rock built by the cave foundation wears (issue #288): cavern walls,
 * roofs, pillars and portal collars.
 *
 * Its whole job is the join. A vertex's `cavernSkin` says how much it is still the hill: at 1
 * the colour is the terrain's own ground colour at that spot, with no relief of its own, so
 * where the rock runs into the ground the two are the same surface to the eye; toward 0 it
 * becomes rock, with the reef's stone (bedding, grain, crevices, relief). `cavernLight` darkens
 * with depth and `cavernGlow` lights a lava spring's vault.
 *
 * One instance per world, shared by the systems that use it, so it is one node graph and one
 * set of pipelines however many caves there are.
 */
import * as THREE from 'three/webgpu'
import { output, vec4 } from 'three/tsl'
import { glacialSurface } from '../../sky/glacialOrbitNodes'
import { abs, attribute, cameraPosition, cameraViewMatrix, clamp, color, cos, diffuseColor, dot, float, Fn, fract, If, max, min, mix, normalGeometry, normalView, normalViewGeometry, normalWorldGeometry, positionLocal, positionViewDirection, positionWorld, renderGroup, select, sin, smoothstep, step, time, uniform, varying, vec2, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { stoneLook } from '../BenthicReef'
import { KALRAITH_OBSIDIAN_COLORS as glass } from '../regionalGeology'
import { shadeAt } from '../seamShift'
import { terrainLook } from '../settings'
import { terminatorLive } from '../../sky/terminator'
import { caveAccessAt } from '../../sky/terminatorNodes'
import { useAdaptiveRoughEnvironment } from '../vegBlend'
import type { GroundNode as N, TerrainMaterial } from '../material'
import { caveBounce, caveBounceGround, caveBounceKnee, caveMouthSky, caveMouthSkyGain } from './caveBounce'
import { outdoorMinimum } from '../alpineCliffs/surface'
import { CAVE_SUN_FULL, CAVE_SUN_GONE, caveFillFollowsAccess, ICE_HALL_BASE_RGB } from './skyAccessParams'
import { caveInside, caveMinimumRadiance, setHillSkyShare, setSkyAccessShare, skyAccessHere, skyAccessLight } from './skyAccessNodes'
import { addCaveHeadlight } from './caveHeadlight'
import { MOUTH_GROUND } from './mouthGround'

/** Skin weight where the clipmap takes over the entire surface. */
export const OUTER_ROCK_ISO = 0.14
/** The ground and the fallback headlight fade into lit stone together. */
export const LIP_FADE = { startSnow: 0.55, end: 0.75, extraSnow: 0.09 } as const
/**
 * How much the ice's own blue light gains for each unit of sunlight on open ground (about 6.5 at noon, 0 at night), on walls and
 * vault (#1028). The picture is exposed for the open sky, six times darker at noon than at midnight, so without this an ice hall
 * was half as bright by day as by night. At 1.2 its vault is about a third brighter at noon than at midnight.
 */
export const ICE_DAYLIGHT = 1.2
/** How much of the ice's own light on the floor one unit of sunlight makes up for. The low sun of LOW and less does not reach in and makes up for none. */
const ICE_FLOOR_SUN = 0.8, ICE_FLOOR_SUN_LOW = 0.7, ICE_FLOOR_SUN_FULL = 1.25
/** The floor keeps a little more than the ice's own light in full night: the night sky lights it too, and less so under a low exposure. */
const ICE_FLOOR_NIGHT = 1.05
/** Share of that light the floor gets. With more of it a lamp no longer stands out there (28 December 2026: a half takes 12 % off the beam on a phone). */
const ICE_FLOOR_SHARE = 1 / 3
/** The colour of the light that comes through the ice, on the ice's own blue: a step towards turquoise at the same brightness (the owner, 28 December 2026). */
export const ICE_TURQUOISE = [0.55, 1.08, 1] as const
export { ICE_HALL_BASE_RGB }
/** How that light falls: less in hollows, more where the ice bulges out, and most by far through the thin ice of icicles. */
const ICE_HOLLOW = 0.75, ICE_BULGE = 1.15, ICE_ICICLE = 0.6
/**
 * What the day adds to the ice's own light, as multiples of it: x on walls and vault, y on the floor. `sun` is the sunlight on open
 * ground, `exposure` the picture's exposure now and `nightExposure` the one it has in full night. A low sun gives the ice little
 * light while the sky still holds the exposure down, so both keep at least the brightness of the night. x and y are 0 in full night.
 *
 * z is how much of x is the sun's own, 1 by day, falling to 0 as it sets: the turquoise, the hollows and the icicles come with it.
 * w is the least share of x and y a hollow keeps, so that none falls below the night either.
 */
export function iceDaylight(sun: number, exposure: number, nightExposure: number, out = new THREE.Vector4()): THREE.Vector4 {
  const through = Math.max(0, ICE_DAYLIGHT * sun), held = Math.max(0, nightExposure / Math.max(exposure, 0.02) - 1), most = Math.max(through, held)
  const reaches = THREE.MathUtils.smoothstep(sun, ICE_FLOOR_SUN_LOW, ICE_FLOOR_SUN_FULL)
  return out.set(most, Math.max(through * ICE_FLOOR_SHARE, held * ICE_FLOOR_NIGHT - ICE_FLOOR_SUN * sun * reaches, 0), most > 0 ? through / most : 0, most > 0 ? held / most : 1)
}
/** The least and the most a place's shape makes of the light through the ice. For tests. */
export const ICE_FORM_RANGE = [ICE_HOLLOW, ICE_BULGE + ICE_ICICLE] as const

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

// Both materials read the same mineral colour. Glacial keeps the original
// signed hearth and ice lighting on its rock. Let the sun subdue the glow.
const springColour = new THREE.Vector3()
function springHue() {
  const { moss, frost } = caveRockBiomeProfile(terrainLook.value)
  if (moss === 1) springColour.set(0.075, 0.68, 0.36)
  else if (moss > 0 || frost > 0) springColour.set(0.08, 0.42, 0.81)
  else springColour.set(0.045, 0.64, 0.69)
  const sun = terminatorLive.on ? terminatorLive.sun[1] : 0
  return springColour.multiplyScalar(1 + 0.02 * THREE.MathUtils.smoothstep(sun, 0, 0.5))
}
export const springLight = uniform(springColour).setGroup(renderGroup).onRenderUpdate(springHue)

/** Sample the wet wall and bank once per visible spring. The water
 * bounce and the ground hue follow the same light as the cave below. */
export function reflectSpring(rock: CaveRock, pool: { fallX: number; fallZ: number; surface: number },
  sample: { wall: THREE.Vector3; bank: THREE.Vector3; fill: number; glow: number; tea: boolean }) {
  const { wall, bank, fill, glow } = sample
  const access = skyAccessHere(pool.fallX, pool.surface + 2, pool.fallZ)
  const reach = THREE.MathUtils.lerp(1, access, THREE.MathUtils.clamp(caveFillFollowsAccess.value, 0, 1))
  const sun = rock.sunOnGround.value
  const light = fill * reach * 0.55 / Math.PI
  const tint = caveRockBiomeProfile(terrainLook.value).mineralTint
  const sand = rock.outsideGround.value
  wall.set(tint[0] * sun.r, tint[1] * sun.g, tint[2] * sun.b).multiplyScalar(light * 0.45)
  const hue = springHue()
  if (sample.tea) {
    // Even grazing rays see the shaded green wall in Mire. Let the sand
    // show through the shallows only. Keep the wall's own glow separate.
    wall.multiply(hue).multiplyScalar(0.08)
    bank.copy(wall)
  } else {
    bank.set(sun.r, sun.g, sun.b).multiply(sand).multiplyScalar(light / Math.max(0.001, sand.x, sand.y, sand.z))
  }
  wall.addScaledVector(hue, glow * rock.lavaGlow.value)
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
  const iceDayValue = new THREE.Vector4()
  const iceDay = uniform(iceDayValue).setGroup(renderGroup).onRenderUpdate((frame) => iceDaylight(sunOnGround.value.g,
    (frame.renderer as { toneMappingExposure?: number } | null)?.toneMappingExposure ?? 1, skyAccessLight.nightExposure, iceDayValue))
  const outsideGround = uniform(new THREE.Vector3(1, 1, 1)).setGroup(renderGroup)
  const skyLight = uniform(new THREE.Vector3(0, 0, 0)).setGroup(renderGroup)
  const groundShare = uniform(caveBounceGround.value).setGroup(renderGroup)
  groundShare.onRenderUpdate(() => caveBounceGround.value)
  const bounce = uniform(caveBounce.value).setGroup(renderGroup)
  const kneeShare = uniform(caveBounceKnee.value).setGroup(renderGroup)
  kneeShare.onRenderUpdate(() => caveBounceKnee.value)
  // Share of this cavern's floor in direct sun (sunReach.ts), from the mesh being drawn: 0 on
  // anything that never set it, which has no fill baked anyway.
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
  const biomeA = uniform(biomeAVec).setGroup(renderGroup).onRenderUpdate(() => {
    const pr = caveRockBiomeProfile(terrainLook.value)
    return biomeAVec.set(pr.moss, pr.frost, pr.ember, pr.canyon)
  })
  const biomeB = uniform(biomeBVec).setGroup(renderGroup).onRenderUpdate(() => {
    const pr = caveRockBiomeProfile(terrainLook.value)
    return biomeBVec.set(pr.mineralTint[0], pr.mineralTint[1], pr.mineralTint[2], pr.wetSheen)
  })
  const stoneU = uniform(new THREE.Vector4(
    isArch ? 0.6 : 0.45,
    isArch ? 1.3 : 1.15,
    isArch ? 1 : 0.55,
    isArch ? 0.35 : 0.15,
  )).setGroup(renderGroup)
  const modeU = uniform(new THREE.Vector2(isArch ? 1 : 0, 0.85)).setGroup(renderGroup)
  const archOn = modeU.x.greaterThan(0.5)
  const p = positionWorld
  const access = caveAccessAt(p)
  // Where every pattern of the stone is read, so that a crossing of the world's seam changes none (seamShift.ts, #784).
  const pN = shadeAt(p)
  // Pack per-vertex rock attributes into one vec4:
  //   cave: (skin, light, glow, volcanic)
  //   arch: (iceLook, ao, metres over the ground, volcanic)
  const cavernData = attribute('cavernData', 'vec4')
  // Negative cavernData.x means wet dripstone, always interior. Rock and collars use 0..1.
  const a0 = cavernData.x
  const light = cavernData.y
  const glow = isArch ? float(0) : cavernData.z
  // Only the Yeti hall writes negative volcanic weights. Attenuate
  // the outside light without changing the colour of the fire at night.
  // LAND_LIP more on the stone behind a land cave's lip, twice that on all of the Yeti hall's.
  const hall = step(LAND_LIP * 1.5, cavernData.w)
  const landLip = step(LAND_LIP / 2, cavernData.w).sub(hall)
  // The Yeti hall's floor runs out over the snow before its mouth, and only that lies in the open: with the cave's share of
  // the moon and the daylight it was a grey slab with a hard edge. Its arch keeps the cave's light, or the torn edge of the
  // cliff round it stands out like broken glass (#1844).
  const openLip = landLip.add(hall.mul(smoothstep(0.6, 0.9, normalGeometry.y)))
  const weight = cavernData.w.sub(landLip.add(hall.mul(2)).mul(LAND_LIP))
  const volcanic = weight.max(0)
  const dayCover = float(1).add(weight.min(0).mul(smoothstep(.001, .055, sunOnGround.g)))
  // Keep fill, mouth light and unsigned glow in separate channels of
  // one varying. Three scalar locations overflow Ultra's 16 input limit.
  const caveLight = varying(vec3(
    isArch ? float(0) : attribute('caveFill', 'float'),
    isArch ? float(0) : attribute('caveMouth', 'float'),
    abs(glow),
  ), 'vCaveLight')
  const fill = caveLight.x, mouthW = caveLight.y
  // Frost fills sediment seams. Sample the same rock at metre scale
  // in all three world axes so the flat floor has grain without stripes.
  const frost = biomeA.y.mul(archOn.select(float(0), float(1)))
  // Fade the relief of the host beds along with their colour. The
  // sandstone seams otherwise catch the beam across a smooth wet tip.
  const bedShare = float(1).sub(a0.negate().clamp(0, 1))
  const stone = stoneLook(pN, { scale: stoneU.x.add(frost.mul(.64)), relief: stoneU.y,
    bedding: stoneU.z.mul(float(1).sub(frost.mul(.92))).mul(bedShare), silt: stoneU.w })
  // The split edge must reach full ground albedo, roughness and relief together.
  const inside = select(archOn, float(1).sub(a0.mul(0.67)), float(1).sub(smoothstep(0, OUTER_ROCK_ISO, a0))).toVar()
  // Behind a land cave's lip its walls keep their grain and relief up to the hill, which has both. Without them the first metres
  // of Tropic's stone stood round the mouth as one smooth pale crescent (#1364).
  // Glacial's have snow there instead.
  const lipSnow = biomeA.y.mul(openLip)
  const exteriorStoneFade = max(inside, landLip.sub(lipSnow))
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 })
  material.name = 'cave-rock'
  const setupOutput = material.setupOutput
  material.setupOutput = function (builder, colour) {
    return setupOutput.call(this, builder, iceCave() ? glacialSurface(colour) : colour)
  }
  // The matching terrain inset below the stone already holds the hill's
  // complete lit colour. Interpolate the two answers at identical depth,
  // keeping opaque depth writes and opaque coverage. Unsplit rock and
  // arches have no inset and always replace the pixel.
  const painted = uniform(0).onObjectUpdate(({ object }) => object?.userData.mouthPaint ? 1 : 0)
  material.blending = THREE.CustomBlending
  material.blendSrc = THREE.SrcAlphaFactor
  material.blendDst = THREE.OneMinusSrcAlphaFactor
  material.blendSrcAlpha = THREE.OneFactor
  material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
  // On Glacial the sharp bands give way to diffuse snow within two metres.
  // The snow itself still fades to ice across the full width below.
  // Keep the first fraction of a metre wholly on the hill's rule. Even a
  // little snow mixed into dark slate here made a bright stripe at noon.
  const hill = smoothstep(lipSnow.mul(OUTER_ROCK_ISO * LIP_FADE.startSnow), lipSnow.mul(LIP_FADE.extraSnow).add(LIP_FADE.end).mul(OUTER_ROCK_ISO), a0)
  material.outputNode = vec4(output.rgb, float(1).sub(painted.mul(hill)))
  material.userData.ownNightMinimum = true
  // Expose the unperturbed geometric normal so grazing vehicle headlights on flat tunnel floors
  // stay smooth while steep cave walls keep full rock relief (#1278).
  ;(material as unknown as { headlightBaseNormal?: N }).headlightBaseNormal = normalViewGeometry
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'underwater'
  // A cave's walls span the air they are seen through: they keep the per-pixel air (#771).
  material.userData.airVolume = false
  useAdaptiveRoughEnvironment(material, 0.84)
  if (!isArch) {
    setSkyAccessShare(material, float(1).sub(smoothstep(0, OUTER_ROCK_ISO, a0).mul(openLip)))
    // The lip in front of it is lit by its hill's sky (material.ts), and the stone goes on from that.
    setHillSkyShare(material, float(1))
  }
  // Evaluate stone.gain at top level (stone.normal already requires stone's height unconditionally
  // for 2x2 quad derivatives) so Three.js r187 emits stoneLook strictly once across color,
  // roughness, and normal instead of re-emitting it inside each If/ElseIf branch.
  // Share one groundColourPair pass (with slow/big macro noise in vertex varyings and one
  // emitted post-blend tail) across cave interiors, collar blends, and natural arches.
  // Rebuild colorNode if active ground biome flags (snow/alpine/lava) toggle across world switches.
  // Keep volcanic glass out of the shader graph entirely on cold worlds.
  // Local metres preserve fine striae across wrapped copies of a ridge.
  const hot = () => !isArch && !!look.activeGroundBiomes?.lava
  // Glacial's bare ground and an ordinary snowless world can have the same ground key.
  // Only Glacial has a nonzero frost profile. Keep the uniform path for an unspecified look.
  const iceCave = () => look.activeGroundBiomes?.glacial !== false
  const q = positionLocal
  const shear = sin(q.x.mul(0.54).add(q.z.mul(0.36))).add(q.y.mul(1.34))
  const facets = fastNoise3(q.mul(vec3(.45, 1.9, .38)))
  const grain = sin(shear.mul(12).add(facets.mul(2.8))).mul(.5).add(.5)
  const polished = smoothstep(-.4, .55, facets.add(grain.mul(.35)))
  const glassW = biomeA.z.mul(inside).mul(smoothstep(.15, .86, fill))
  const warp = fastNoise3(q.mul(.69)).mul(1.24).add(fastNoise3(q.mul(3.4)).mul(.22))
  const a = vec3(1.16, 1.38, .31), b = vec3(.17, -1.29, 1.03)
  // Offset the cross faults independently so cracks split and taper
  // instead of crossing at the same angle all the way around the vault.
  const offset = fastNoise3(q.mul(.41)).mul(2.46).add(facets.mul(.39))
  const joint = vec2(q.dot(a).add(warp).add(offset.mul(.34)), q.dot(b).add(offset).sub(warp.mul(.68)))
  const hotZone = smoothstep(-.12, .42, fastNoise3(q.mul(.23)))
  const gapWidth = hotZone.mul(.089).add(.042).add(facets.mul(.048)).max(.024)
  // Cross faults pinch shut where the bed changes. Use the same taper
  // in the lip and both depth samples to avoid a lattice of glowing lines.
  const pinch = smoothstep(-.46, .17, offset.add(warp.mul(.53))).mul(.36)
  const gap = (uv: THREE.Node<'vec2'>) => {
    const d = abs(sin(uv))
    return min(d.x, d.y.add(pinch))
  }
  const surfaceGap = gap(joint)
  // An arch stands in its ground (#1842): the land's own colour climbs its foot along a broken edge, and its light turns to the
  // ground's over the last half metre, where a clean line used to cut the stone off.
  const broken = isArch ? fastNoise3(pN.mul(1.15)).add(fastNoise3(pN.mul(4.3)).mul(0.4)) : null
  const footing = broken ? float(1).sub(smoothstep(0.05, 1.35, cavernData.z.add(broken.mul(0.75)))).mul(float(1).sub(a0)) : null
  const buildColorNode = () => skipInNormalsPrePass(Fn(() => {
    const ny = normalGeometry.y.toVar()
    const stoneGain = stone.gain.toVar()
    const rockVol = select(archOn, volcanic, volcanic.max(0.55))
    const outCol = vec3(stone.anchor, stone.anchor, stone.anchor).toVar()
    const overHill = painted.greaterThan(0.5).and(lipSnow.lessThan(0.5))
    const wantRock = archOn.or(inside.greaterThan(0.001)).or(overHill)
    // On the green worlds the bare soil of the mouth goes on over the cave's own level floor (#1842), and thins out where no day comes.
    const earth = !isArch && look.activeGroundBiomes?.green ? smoothstep(MOUTH_GROUND.steep, MOUTH_GROUND.level, ny).mul(smoothstep(0.12, 0.45, light)).mul(inside).toVar() : null
    const outside = inside.lessThan(0.999)
    const wantGround = footing ? footing.greaterThan(0.003) : archOn.not().and(earth ? outside.or(earth.greaterThan(0.004)) : outside).and(overHill.not())
    // On the green worlds the hill's turf climbs the rock beside a mouth in patches. The stone behind the lip is asked at the slope
    // where the two mix, so the same noise paints it; Alpine's has its granite.
    const mossy = isArch || look.activeGroundBiomes?.alpine ? null : biomeA.x.mul(landLip).mul(float(1).sub(inside))
    const { rockBase, groundCol } = look.groundColourPair(p, footing ? float(1) : mossy ? mix(ny, max(ny, LIP_MOSS), mossy) : ny, rockVol, volcanic, wantRock, wantGround, !isArch)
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
      if (footing) outCol.assign(mix(outCol, groundCol, footing))
      outCol.mulAssign(light)
    }).Else(() => {
      // Fade exterior stone-grain relief smoothly to 0 at the split so outer cavern collar
      // lips match surrounding stratified cliffs and grassy hillsides 1:1 (#662, #705).
      const cliffW = float(1).sub(smoothstep(0.52, 0.84, ny)).mul(landLip.mul(0.35).add(0.45)).mul(exteriorStoneFade)
      const groundShaded = groundCol.mul(mix(vec3(1), stoneGain, cliffW)).toVar()
      if (iceCave()) If(lipSnow.greaterThan(0.01), () => { groundShaded.assign(mix(groundShaded, vec3(.64, .71, .77).mul(fastNoise3(pN.mul(2.6)).mul(.12).add(.94)), lipSnow.clamp(0, 1))) })
      const rockCol = rockBase.mul(mix(vec3(1), stoneGain, inside)).toVar()
      // Procedural rock stratification, canyon banding, damp moss, mineral veins, and glacial frost (#805).
      If(inside.greaterThan(0.001), () => {
        const strataCoord = pN.y.mul(0.62)
          .add(sin(pN.x.mul(0.085).add(pN.z.mul(0.07))).mul(1.15))
          .add(sin(pN.x.mul(0.23).sub(pN.z.mul(0.19))).mul(0.35))
        const bandBroad = sin(strataCoord.mul(1.8)).mul(0.5).add(0.5)
        const bandFine = sin(strataCoord.mul(5.7).add(sin(pN.z.mul(0.4)).mul(0.7))).mul(0.5).add(0.5)
        const parting = smoothstep(0.09, 0.0, abs(fract(strataCoord.mul(0.55)).sub(0.5)))
        // Universal subtle sedimentary bedding contrast + recessed parting lines.
        const strataGain = float(0.81).add(bandBroad.mul(0.25)).add(bandFine.mul(0.11)).sub(parting.mul(0.22))
        // Dripstone grew after the beds formed. The embedded rim has
        // the host's skin value, so its bands meet the roof unchanged.
        const bedding = inside.mul(bedShare).toVar()
        rockCol.mulAssign(mix(float(1), strataGain, bedding))
        // Layered sandstone and terracotta canyon bands on Desert, Badlands, and Mars.
        const canyonW = biomeA.w.mul(bedding).toVar()
        If(canyonW.greaterThan(0.001), () => {
          const canyonTone = mix(biomeB.xyz.mul(0.72), biomeB.xyz.mul(1.22), bandBroad.mul(0.65).add(bandFine.mul(0.35)))
          const wallMask = float(1).sub(smoothstep(0.55, 0.92, ny)).mul(0.55).add(0.45)
          rockCol.assign(mix(rockCol, rockCol.mul(0.55).add(canyonTone.mul(0.45)), canyonW.mul(wallMask).mul(0.42)))
        })
        if (hot()) {
          const cleft = mix(color(glass.facetDeep), color(glass.rockLight), polished)
          const band = mix(cleft, color(glass.facetEdge), smoothstep(.91, 1, grain).mul(.34))
          const crust = float(1).sub(smoothstep(gapWidth, gapWidth.add(.16), surfaceGap)).mul(hotZone)
          const bevel = band.mul(stoneGain).mul(float(1).sub(crust.mul(.78)))
          rockCol.assign(mix(rockCol, bevel, glassW.mul(.92)))
        }
        // Damp moss and mineral streaks on Alpine, Tropic, and Mire cave ledges and walls.
        const mossW = biomeA.x.mul(inside).toVar()
        If(mossW.greaterThan(0.001), () => {
          const ledge = smoothstep(-0.15, 0.72, ny)
          const dampPatch = smoothstep(0.38, 0.88, sin(pN.x.mul(0.41).add(sin(pN.z.mul(0.29)).mul(1.8))).mul(cos(pN.y.mul(0.53).sub(pN.z.mul(0.37)))).mul(0.5).add(0.5))
          const mossMask = ledge.mul(dampPatch).mul(light.clamp(0.35, 1)).mul(mossW).mul(0.52)
          rockCol.assign(mix(rockCol, biomeB.xyz, mossMask))
        })
        // Delicate broken calcite and quartz mineral hairlines on steep walls catching headlights deep in passages.
        const veinWall = float(1).sub(smoothstep(0.58, 0.88, abs(ny)))
        const veinWarp = sin(pN.x.mul(0.95).sub(pN.z.mul(0.83))).mul(0.7).add(cos(pN.y.mul(1.35).add(pN.x.mul(0.47))).mul(0.45))
        const veinPhase = abs(sin(pN.x.mul(0.73).add(pN.y.mul(1.45)).sub(pN.z.mul(0.61)).add(veinWarp)))
        const veinPatch = smoothstep(0.52, 0.90, sin(pN.x.mul(0.29).add(pN.z.mul(0.23))).mul(cos(pN.y.mul(0.37).sub(pN.x.mul(0.17)))).mul(0.5).add(0.5))
        const calcite = smoothstep(0.976, 0.996, veinPhase).mul(veinPatch).mul(veinWall).mul(inside).mul(0.085)
        rockCol.assign(mix(rockCol, vec3(0.80, 0.82, 0.85), calcite))
        // Organic crystalline rime frost and blue-ice glazing on Glacial caves (lit only, never self-luminous).
        const frostW = biomeA.y.mul(inside)
        if (iceCave()) If(frostW.greaterThan(0.001), () => {
          const chips = fastNoise3(pN.mul(2.6)).toVar()
          // Long, gently dipping ice sheets. Fine fractures stop at the
          // snow line rather than stretching across the floor.
          const layer = fastNoise3(pN.mul(vec3(.106, .45, .13))).add(chips.mul(.064)).toVar()
          const seam = float(1).sub(smoothstep(.002, .019, abs(layer))).mul(veinPatch)
          const ledge = smoothstep(.53, .95, ny)
          const glass = mix(vec3(.27, .42, .54), vec3(.36, .55, .69), smoothstep(-.42, .45, layer))
          const snow = vec3(.78, .87, .94).mul(chips.mul(.12).add(.94))
          const relief = mix(glass.add(seam.mul(.11)), snow, ledge).mul(stoneGain)
          rockCol.assign(mix(rockCol, relief, frostW.mul(.91)))
        })
      })
      if (earth) rockCol.assign(mix(rockCol, groundCol, earth))
      // The hill's ground gives way to the cave's along a ragged edge, not one even front (#1364).
      const front = inside.toVar()
      If(overHill.not().and(inside.greaterThan(0.001)).and(inside.lessThan(0.999)), () => {
        const between = inside.mul(float(1).sub(inside)).toVar()
        front.assign(inside.add(fastNoise3(pN.mul(1.3)).mul(between).mul(2.4)).clamp(0, 1))
        // Glacial's snow thins out onto the ice: it holds longest on ledges and breaks up along the grain.
        if (iceCave()) If(lipSnow.greaterThan(0.5), () => {
          front.assign(smoothstep(.25, .75, front.sub(ny.mul(.5).add(fastNoise3(pN.mul(4.3)).mul(.6)).mul(between).mul(1.6))))
        })
      })
      const blended = overHill.or(inside.greaterThanEqual(0.999)).select(rockCol, inside.lessThanEqual(0.001).select(groundShaded, mix(groundShaded, rockCol, front)))
      // On exterior hill skin (inside = 0), `light` carries pre-carve #428 baked cavity AO
      // applied through `aoNode` below (matching clipmap material.aoNode) plus gentle crevice
      // weathering matching clipmap `weathered`, while interior rock (inside = 1) scales albedo by
      // cave depth occlusion `light` as before (#662, #762).
      const exteriorWeathered = float(1).sub(float(1).sub(light).mul(0.24))
      outCol.assign(blended.mul(mix(exteriorWeathered, light, inside)).mul(dayCover))
    })
    return outCol
  })(), vec3(0.5))
  material.aoNode = skipInNormalsPrePass(select(archOn, float(1), mix(light, float(1), inside)), float(1))
  const buildRoughness = () => skipInNormalsPrePass(Fn(() => {
    const baseRough = select(archOn, mix(float(0.42), stone.roughness, inside), mix(float(0.92), stone.roughness, inside)).toVar()
    // Wet-floor mineral sheen, damp seepage streaks, and glacial ice glints inside caves (#805):
    // lowers roughness so headlights and crystals catch rich specular highlights without breaking #715 darkness.
    If(archOn.not().and(inside.greaterThan(0.001)), () => {
      const ny = normalGeometry.y
      const dampFloor = smoothstep(0.28, 0.92, ny)
      // Seepage follows the steep faces of damp stone. The rock's own
      // grain and dry partings break up the runs. A repeating mask
      // draws stripes across the whole vault in reflected light (#1494).
      const seepage = smoothstep(0.68, 0.86, stone.roughness.add(abs(ny).mul(0.24))).oneMinus()
      const frostGlint = biomeA.y.mul(0.42)
      const wetW = dayCover.mul(dampFloor).mul(0.55).add(seepage.mul(0.66)).add(waterBounce.mul(0.35)).add(frostGlint).clamp(0, 1).mul(biomeB.w).mul(inside)
      baseRough.assign(mix(baseRough, float(0.19), wetW))
      // Negative cavernData.x means wet dripstone, always interior. Keep the vault finish at the root.
      baseRough.assign(mix(baseRough, float(0.21), a0.negate().clamp(0, 1)))
    })
    if (hot()) {
      const ledge = smoothstep(.58, .96, normalGeometry.y)
      const gloss = mix(float(.37), float(.16), polished).add(ledge.mul(.26))
      baseRough.assign(mix(baseRough, gloss, glassW))
    }
    return baseRough
  })(), float(1))
  const ownNormal = stone.normal(select(archOn, inside, max(inside, float(1).sub(smoothstep(0.52, 0.84, normalGeometry.y)).mul(0.5).mul(exteriorStoneFade))))
  material.normalNode = footing
    ? mix(vec3(ownNormal), cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz, footing.mul(float(1).sub(smoothstep(0, 0.6, cavernData.z))).mul(0.75)).normalize()
    : ownNormal
  const buildEmission = () => skipInNormalsPrePass(Fn(() => {
    const out = vec3(0).toVar()
    // Interpolate intensity separately from the signed colour. A triangle
    // spanning firelit snow and blue ice otherwise has a black seam.
    // Mire reserves negative glow on mossy rock for the reflected light
    // of the garden. Glacial ice has no moss and keeps its signed blend.
    const garden = glow.lessThan(0).and(biomeA.x.greaterThan(.99))
    // Reuse the existing stone sample. A constant glow fills the seams
    // between the beds and makes a wall look flat behind a bright shelf.
    const relief = stone.gain.toVar()
    const g = caveLight.z.mul(garden.select(float(1),lavaGlow)).toVar()
    If(g.greaterThan(0.001), () => {
      // Fade interior magma bounce past 120..260 m so distant mountain caves never
      // read as a bright floating disc across a dark valley at night (#615).
      const dCam = p.sub(cameraPosition)
      const distFade = float(1).sub(smoothstep(120 * 120, 260 * 260, dCam.dot(dCam))).toVar()
      If(distFade.greaterThan(0.001), () => {
        const pulse = sin(clock.mul(1.5).add(pN.x.mul(0.22)).add(pN.z.mul(0.19))).mul(0.12).add(0.94)
        // Warm golden campfire bounce on Glacial Yeti home caverns (#1272); molten magma orange on hot worlds.
        const blend = smoothstep(-.04, .05, glow)
        const ice = mix(vec3(.36, .79, 1.44), vec3(1.58, .76, .36), blend)
        // Outside Glacial only a cold spring can write negative cavernData.z.
        // Broader, fainter bounce farther from the water carries more
        // movement. At the foot the stronger negative weight steadies it.
        const drift = sin(time.add(pN.x).add(pN.z)).mul(glow.add(0.1)).add(1)
        // A world with lava has no cold spring. There a negative glow is a magma pool's light on the rock (#1028).
        const magma = vec3(1.25, .28, .03)
        const bounce = hot() ? magma : mix(springLight.mul(drift), magma, step(0, glow))
        const glowHue = iceCave() ? mix(bounce, ice, biomeA.y) : bounce
        const tint = iceCave() ? mix(vec3(1), diffuseColor.rgb.mul(.7).add(.67), biomeA.y) : vec3(1)
        const dusk = (iceCave() ? float(1).sub(smoothstep(.02, .35, sunOnGround.g).mul(biomeA.y).mul(.75)) : float(1))
          .add(float(1).sub(dayCover).mul(blend).mul(2.1))
        const grain = relief.mul(relief).mul(.85).add(.085)
        const jade = vec3(.31,.68,.66).mul(grain).mul(diffuseColor.rgb.mul(3.4).add(.49))
        out.assign(garden.select(jade,glowHue).mul(g).mul(pulse).mul(distFade).mul(tint).mul(dusk))
      })
    })
    if (hot()) {
      // Look through a fractured crust along the tangent component of
      // the eye ray. Test the lip, halfway down, and the recessed seam.
      const cam = cameraPosition.sub(p)
      const fade = float(1).sub(smoothstep(90 * 90, 200 * 200, cam.dot(cam)))
      const wall = float(1).sub(smoothstep(.56, .94, abs(normalGeometry.y)))
      const weight = glassW.mul(wall).mul(fade)
      If(weight.greaterThan(.001), () => {
        const eye = cam.normalize()
        const facing = eye.dot(normalGeometry).clamp(0, 1)
        const ray = normalGeometry.mul(facing).sub(eye).div(facing.max(.28))
        const step = vec2(ray.dot(a), ray.dot(b)).mul(.052)
        const lip = surfaceGap
        const mid = gap(joint.add(step))
        const deep = gap(joint.add(step.mul(2)))
        const field = hotZone.mul(smoothstep(-.68, -.13, facets))
        const width = gapWidth
        const opening = float(1).sub(smoothstep(width, width.add(.04), lip))
        const shaft = float(1).sub(smoothstep(.05, .18, mid))
        const core = float(1).sub(smoothstep(.015, .115, deep))
        const bevel = float(1).sub(smoothstep(.018, .13, abs(lip.sub(width))))
        const fire = opening.mul(shaft).mul(core.mul(1.3).add(.16))
        const rim = bevel.mul(float(1).sub(facing).mul(.33).add(.07)).mul(polished.add(.35))
        const pulse = sin(clock.mul(1.28).add(shear)).mul(.085).add(.915)
        const glow = vec3(1.32, .269, .028).mul(fire).add(vec3(.95, .22, .05).mul(rim))
        out.addAssign(glow.mul(weight).mul(field).mul(pulse))
      })
    }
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
    const reach = mix(float(1), access, fillFollows).toVar()
    // Walls never go fully black (#715, the owner 15 December 2026): a faint cool light on every cave
    // rock surface under cover (walls, roof, floor, and the hill's own ground where it runs inside),
    // never an arch, scaled by neither the night level, the depth nor the rock's colour, strongest where
    // the rock faces the eye so the passage keeps its shape. In open air (sky access 1) it gives way to
    // the open ground's, as on the terrain beside it (terrain/material.ts), and arches stand in the open:
    // this material adds its own minimum, so the sky's light adds none for it (#1156).
    const within = caveInside(access).mul(select(archOn, float(0), float(1)))
    const { form, floor: openFloor } = outdoorMinimum(normalView)
    out.addAssign(mix(openFloor, caveMinimumRadiance.mul(form), within))
    // Indirect daylight from the open galleries. Modulate the dim floor
    // by the actual bedding and surface orientation so the ribs stay legible.
    // It comes in through the openings, so it fades with the distance to them (#1028).
    const facet = normalGeometry.x.mul(0.32).add(normalGeometry.z.mul(0.18)).add(0.68)
    const indirect = sunOnGround.g.clamp(0, 1).mul(within).mul(reach).mul(fill).mul(facet)
    out.addAssign(diffuseColor.rgb.div(light.max(0.32)).mul(vec3(.24, .29, .33)).mul(indirect))
    // Ice scatters cool skylight between the lantern pools, even where
    // their warm contribution cancels the blue of the shaft.
    // By day the sun comes through the ice as well (#1028): on the walls and the vault, less on the floor, and nothing at night.
    const throughIce = mix(iceDay.x, iceDay.y, normalGeometry.y.clamp(0, 1)).mul(within)
    const iceForm = mix(float(ICE_HOLLOW), float(ICE_BULGE), smoothstep(0.38, 0.75, light)).add(a0.negate().clamp(0, 1).mul(ICE_ICICLE))
    const iceHue = mix(vec3(1), vec3(...ICE_TURQUOISE), iceDay.z).mul(max(iceDay.w, mix(float(1), iceForm, iceDay.z)))
    if (iceCave()) out.addAssign(vec3(...ICE_HALL_BASE_RGB).mul(frost).mul(fill).mul(inside).mul(form).mul(iceHue.mul(throughIce).add(1)))
    If(fill.greaterThan(0.001).and(bounce.greaterThan(0)).and(waterBounce.lessThan(0.5)), () => {
      // The rock's own colour, before the baked darkening with depth (`light`, down to 0.38): that
      // darkening stands for the direct light lost deep in, so keeping it would darken the bounce
      // twice (#602 tuning frames, 12 December 2026).
      const rgb = diffuseColor.rgb.div(light.max(0.25))
      const rockHue = rgb.div(max(max(rgb.r, rgb.g), max(rgb.b, float(0.001))))
      const og = outsideGround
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
      out.addAssign(rgb.mul(hue).mul(sunOnGround).mul(fill.mul(dayCover).mul(bounce).mul(floorWeight).mul(shortfall).mul(reach).mul(1 / Math.PI)))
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
      out.addAssign(rgb.mul(sunOnGround).mul(fill.mul(ceilingWall).mul(depthFade).mul(reach).mul(0.55 / Math.PI)))
    })
    // Uniform-guarded analytical headlight beam cone for tiers without real-time SpotLights (#1254).
    // Skipped on the first uniform branch in daylight, on arches, and whenever real SpotLights are on.
    // Lights tunnel floor, coves, curved walls, ribs, and vaults continuously with zero extra draws,
    // zero extra dynamic lights, and zero extra texture samplers.
    addCaveHeadlight(out, p, normalWorldGeometry, archOn.not())
    return out
  })(), vec3(0))
  material.customProgramCacheKey = () => `cave-rock${look.groundBiomeKey ?? (look.hasSnow ? '-snow' : '')}${look.activeGroundBiomes?.green && !look.activeGroundBiomes.alpine ? '-green' : ''}${iceCave() ? '-ice' : ''}`
  const refresh = () => {
    material.colorNode = buildColorNode()
    material.roughnessNode = buildRoughness()
    material.emissiveNode = buildEmission()
  }
  refresh()
  const stopBiome = (look.onGroundBiomeChange ?? look.onSnowChange)?.(() => {
    refresh()
    material.needsUpdate = true
  })
  if (stopBiome) material.addEventListener('dispose', stopBiome)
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
      return mix(x, mouthUnit.mul(l).mul(mouthGain), w)
    }
    class CaveAmbientLighting extends THREE.PhysicalLightingModel {
      override indirect(builder: THREE.NodeBuilder): void {
        const ctx = (builder as unknown as { context: { irradiance?: N; radiance?: N } }).context
        if (ctx.irradiance) ctx.irradiance.assign(recolour(ctx.irradiance))
        if (ctx.radiance) {
          // Only the sky reflection sees the sun's distance cutoff (#1456). Fade it faster
          // at grazing angles where Fresnel makes even a sliver of sky look like a mirror.
          const sky = smoothstep(CAVE_SUN_GONE, CAVE_SUN_FULL, access).toVar()
          const facing = abs(dot(normalView, positionViewDirection))
          ctx.radiance.assign(recolour(ctx.radiance).mul(mix(sky.mul(sky), sky, facing)))
        }
        super.indirect(builder)
      }
    }
    material.setupLightingModel = () => new CaveAmbientLighting()
  }
  applyCurve(material)
  return { material, lavaGlow, clock, sunOnGround, outsideGround, skyLight, dispose: () => material.dispose() }
}

/**
 * Added to the volcanic share (0 to 1, or the Yeti hall's shelter, down to -1) of stone that goes on from a land cave's lip:
 * only there the lip has the open sky. Twice on the Yeti hall's stone, where only level ground has it. Half of it must lie
 * above every share without it and below every share with it.
 */
export const LAND_LIP = 3

/** How level the stone behind a lip counts on the green worlds: where rock and turf mix (rockCover.ts, cliffStart). */
const LIP_MOSS = 0.67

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

/**
 * Procedural TSL shaders, palette, and compact geometry batching for the Mars Metropolis (#2086).
 *
 * Zero bitmap textures, zero extra texture samplers, zero flat-faceted natural forms:
 *  - `solid`: warm sintered Martian sandstone, dark basalt plinths, crisp alabaster-titanium
 *    parametric ribs, restrained cyan trim inlays, and Solar Collector Ring gold, with
 *    anti-aliased architectural micro-grain and a 0..3 m Martian dust blend at ground contact.
 *  - `windows`: staggered 100,000-person residential interior window grid driven purely
 *    procedurally in facade coordinates (2400K amber to 3600K ivory, per-apartment occupancy,
 *    subtle interior parallax depth cue, crisp mullions, clean `nightLevel` modulation).
 *  - `glass`: sweeping panoramic curtain glass & crown conservatories (Fresnel rim reflection,
 *    subtle dusk warm interior bounce, registered via `registerAcrossWater`).
 *  - `foliage`: organic emerald hanging-garden terraces & sky-garden drapes with multi-octave
 *    canopy tone variation, gentle breeze sway, and subtle warm dusk/night botanical uplighting.
 *
 * Every material takes the scene's shared atmosphere fog (`fog: true`), bends with the round
 * planet via `applyCurve`, and cross-fades cleanly between discrete LOD0..3 via `lodDitherKeep`.
 */
import * as THREE from 'three/webgpu'
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  cos,
  dot,
  float,
  floor,
  fract,
  max,
  min,
  mix,
  mx_noise_float,
  normalLocal,
  normalView,
  normalWorld,
  positionGeometry,
  positionLocal,
  positionViewDirection,
  positionWorld,
  pow,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl'
import type { RAPIER } from '../../../core/physics'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { MARS_COLORS } from '../../terrain/marsRegolith'
import { useAdaptiveRoughEnvironment } from '../../terrain/vegBlend'
import { applySpaceBaseNightFloor } from '../spaceBaseNightFloor'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const _sampleFloatUniform = () => uniform(0)
export type UniformFloat = ReturnType<typeof _sampleFloatUniform>

/** Owner-locked Option A palette (sRGB hex and linear-ready RGB tuples). */
export const MARS_ARCOLOGY_PALETTE = {
  basalt: [0.16, 0.13, 0.13] as const,
  basaltDark: [0.10, 0.085, 0.088] as const,
  sandstone: [0.76, 0.50, 0.33] as const,
  sandstoneWarm: [0.83, 0.59, 0.40] as const,
  sandstoneDark: [0.52, 0.31, 0.20] as const,
  alabaster: [0.92, 0.89, 0.84] as const,
  titanium: [0.78, 0.75, 0.71] as const,
  cyanTrim: [0.24, 0.86, 0.96] as const,
  solarGold: [0.98, 0.76, 0.34] as const,
  solarCollectorDark: [0.12, 0.15, 0.21] as const,
  emeraldDeep: [0.10, 0.34, 0.18] as const,
  emeraldMid: [0.19, 0.49, 0.24] as const,
  emeraldBright: [0.33, 0.62, 0.29] as const,
  dustRegolith: (() => {
    const c = new THREE.Color(MARS_COLORS.dustMantle)
    return [c.r, c.g, c.b] as const
  })(),
} as const

/** Surface material roles packed into `aArcology.x` on the solid batch. */
export const ARCOLOGY_ROLE = {
  basalt: 0,
  sandstone: 1,
  alabaster: 2,
  cyanTrim: 3,
  solarGold: 4,
} as const

/** Window facade modes packed into `aWindowFrame.w` on the windows batch. */
export const WINDOW_STYLE = {
  residential: 0,
  spireCore: 1,
  solarCollector: 2,
} as const

export type ArcologyLod = 0 | 1 | 2 | 3

export type RGB3 = readonly [number, number, number]

export interface HeightSamplerLike {
  heightAt(x: number, z: number): number
}

export type SiteClearanceFn = (x: number, z: number, radius: number) => boolean

export interface LodBatchStats {
  readonly lod: ArcologyLod
  readonly drawCalls: number
  readonly triangles: number
  readonly vertices: number
  readonly byBatch: {
    readonly solid: number
    readonly windows: number
    readonly glass: number
    readonly foliage: number
  }
}

export interface PlinthColliderSpec {
  readonly kind: 'cylinder' | 'box'
  readonly x: number
  readonly y: number
  readonly z: number
  readonly halfHeight: number
  readonly radius?: number
  readonly halfX?: number
  readonly halfZ?: number
  readonly yaw?: number
  readonly label: string
}

export interface MarsArchitectureResult {
  readonly group: THREE.Group
  readonly colliders: readonly RAPIER.Collider[]
  readonly colliderSpecs: readonly PlinthColliderSpec[]
  readonly lodStats: readonly LodBatchStats[]
  readonly materials: ArcologyMaterialSet
  draw(dt: number, camPos: { x: number; y: number; z: number }, night: number, roomTimeSec: number, fovDeg?: number): void
  fixedUpdate(playerPos: { x: number; y: number; z: number }): void
  dispose(): void
}

export interface ArcologyMaterialSet {
  readonly solid: THREE.MeshStandardNodeMaterial
  readonly windows: THREE.MeshStandardNodeMaterial
  readonly glass: THREE.MeshStandardNodeMaterial
  readonly foliage: THREE.MeshStandardNodeMaterial
  readonly uniforms: {
    readonly night: UniformFloat
    readonly time: UniformFloat
  }
  dispose(): void
}

export interface CreateArcologyMaterialsOptions {
  readonly applyPlanetCurve?: boolean
  readonly night?: UniformFloat
  readonly time?: UniformFloat
}

/** Deterministic PRNG (Mulberry32) for reproducible metropolis layouts. */
export function arcologyRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Deterministic 2D hash in TSL returning [0, 1) without texture lookups. */
function hash21(p: N): N {
  const q: N = fract(vec2(p).mul(vec2(123.34, 456.21)))
  const d = dot(q, q.add(45.32))
  return fract(q.x.add(d).mul(q.y.add(d)))
}

/** Screen-space dither mask driven by each mesh's `userData.lodFade` (0..1 or -2..-1). */
function arcologyLodMask() {
  const fade = uniform(1).onObjectUpdate(({ object }) => {
    const v = object?.userData?.lodFade
    return typeof v === 'number' && Number.isFinite(v) ? v : 1
  })
  return lodDitherKeep(fade)
}

/** Smooth alpha cross-fade factor (0..1) from `userData.lodFade` for transparent glass batches. */
function arcologyGlassFade(): N {
  const fade: N = uniform(1).onObjectUpdate(({ object }) => {
    const v = object?.userData?.lodFade
    return typeof v === 'number' && Number.isFinite(v) ? v : 1
  })
  return clamp(fade.greaterThanEqual(0).select(fade, float(2.0).add(fade)), 0.0, 1.0)
}

/**
 * Create the 4 shared pure-TSL procedural materials for all Mars Metropolis towers and arcologies.
 *
 * Uses zero bitmap textures and zero extra samplers, respects shared scene atmosphere fog,
 * applies round-planet curvature (`applyCurve`), and supports smooth `lodDitherKeep` transitions.
 */
export function createArcologyMaterials(opts: CreateArcologyMaterialsOptions = {}): ArcologyMaterialSet {
  const uNight = opts.night ?? uniform(0.0)
  const uTime = opts.time ?? uniform(0.0)
  const useCurve = opts.applyPlanetCurve !== false
  const isMobile = resolvedQualityProfile() === 'mobile'

  // ---------------------------------------------------------------------------
  // 1. SOLID ARCHITECTURE MATERIAL (basalt, sandstone, alabaster-titanium, trim, solar gold)
  // ---------------------------------------------------------------------------
  const solid = new THREE.MeshStandardNodeMaterial({
    side: THREE.FrontSide,
    fog: true,
  })
  solid.name = 'mars-arcology-solid'
  solid.shadowSide = THREE.FrontSide
  solid.vertexColors = false
  if (isMobile) solid.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(solid, 0.86)

  const vColor = attribute('color', 'vec3')
  // aArcology = vec4(role, groundClearanceM, emissiveGain, seedPhase)
  const aArc = attribute('aArcology', 'vec4')
  const role = aArc.x
  const groundClearance = aArc.y
  const ownGain = aArc.z
  const seedPhase = aArc.w

  const pLoc = positionLocal
  const pSpan = max(pLoc.dFdx().length(), pLoc.dFdy().length())
  const resolved = (scale: number) => float(1).sub(smoothstep(0.18, 0.52, pSpan.mul(scale)))

  const isBasalt = role.lessThan(0.5)
  const isSandstone = role.greaterThanEqual(0.5).and(role.lessThan(1.5))
  const isAlabaster = role.greaterThanEqual(1.5).and(role.lessThan(2.5))
  const isCyan = role.greaterThanEqual(2.5).and(role.lessThan(3.5))
  const isSolar = role.greaterThanEqual(3.5)

  // Architectural stone / ceramic micro-grain (anti-aliased by footprint span).
  const macroNoise = mx_noise_float(pLoc.mul(0.085)).mul(resolved(0.16))
  const midNoise = mx_noise_float(pLoc.mul(0.55).add(vec3(11.3, 4.7, 7.1))).mul(resolved(0.85))
  const fineGrain = mx_noise_float(pLoc.mul(2.9).add(vec3(31.7, 19.2, 5.4))).mul(resolved(3.4))
  // Horizontal sintered sandstone strata courses on stone retaining parapets.
  const strata = sin(pLoc.y.mul(2.6).add(macroNoise.mul(1.8))).mul(0.5).add(0.5).mul(resolved(1.4))

  const stoneMod = macroNoise.mul(0.11).add(midNoise.mul(0.07)).add(fineGrain.mul(0.045))
    .add(strata.sub(0.5).mul(isSandstone.select(0.07, 0.0)))
  const ceramicMod = macroNoise.mul(0.035).add(midNoise.mul(0.02)).add(fineGrain.mul(0.015))
  const grainDelta = isAlabaster.select(ceramicMod, stoneMod)

  // Subtle Martian regolith dust blend creeping organically up the bottom <= 3.0 m of ground contact.
  const dustNoise = mx_noise_float(pLoc.mul(vec3(0.22, 0.45, 0.22)).add(vec3(5.2, 0.0, 9.8)))
  const dustHeight = groundClearance.sub(dustNoise.mul(0.75))
  const upwardDust = smoothstep(0.15, 0.85, normalLocal.y).mul(0.28)
  const dustMask = clamp(
    float(1.0).sub(smoothstep(0.0, 3.0, dustHeight)).add(upwardDust.mul(float(1.0).sub(smoothstep(0.0, 6.0, groundClearance)))),
    0.0,
    0.85,
  ).mul(isCyan.or(isSolar).select(0.0, 1.0))

  const dustCol = vec3(
    MARS_ARCOLOGY_PALETTE.dustRegolith[0],
    MARS_ARCOLOGY_PALETTE.dustRegolith[1],
    MARS_ARCOLOGY_PALETTE.dustRegolith[2],
  )
  const baseWeathered = vColor.mul(float(1.0).add(grainDelta))
  const finalSolidColor = mix(baseWeathered, dustCol.mul(float(0.92).add(fineGrain.mul(0.08))), dustMask)

  const baseRough = isBasalt.select(
    float(0.80),
    isSandstone.select(
      float(0.84),
      isAlabaster.select(float(0.36), isSolar.select(float(0.28), float(0.32))),
    ),
  )
  const solidRough = clamp(mix(baseRough.add(midNoise.mul(0.06)), float(0.93), dustMask), 0.22, 0.96)
  const baseMetal = isAlabaster.select(float(0.22), isSolar.select(float(0.68), isCyan.select(float(0.15), float(0.04))))
  const solidMetal = mix(baseMetal, float(0.02), dustMask)

  // Subtle architectural breathing pulse for restrained cyan energy veins & solar ring landmark beacon.
  const breath = sin(uTime.mul(0.85).add(seedPhase.mul(6.28318))).mul(0.12).add(0.88)
  const cyanEmissive = vColor.mul(ownGain).mul(mix(float(0.16), float(1.15), uNight)).mul(breath)
  const solarEmissive = vec3(1.0, 0.72, 0.28).mul(ownGain).mul(mix(float(0.55), float(2.35), uNight)).mul(breath)
  const solidEmissive = isSolar.select(solarEmissive, isCyan.select(cyanEmissive, vec3(0.0)))

  solid.colorNode = skipInNormalsPrePass(finalSolidColor, vec3(0.5))
  solid.roughnessNode = skipInNormalsPrePass(solidRough, float(0.5))
  solid.metalnessNode = skipInNormalsPrePass(solidMetal, float(0.0))
  solid.emissiveNode = skipInNormalsPrePass(solidEmissive, vec3(0.0))
  solid.maskNode = arcologyLodMask()
  applySpaceBaseNightFloor(solid, finalSolidColor)
  solid.customProgramCacheKey = () => 'mars-arcology-solid-v1'
  if (useCurve) applyCurve(solid)

  // ---------------------------------------------------------------------------
  // 2. STAGGERED 100,000-PERSON RESIDENTIAL WINDOW GRID MATERIAL
  // ---------------------------------------------------------------------------
  const windows = new THREE.MeshStandardNodeMaterial({
    side: THREE.FrontSide,
    fog: true,
  })
  windows.name = 'mars-arcology-windows'
  windows.shadowSide = THREE.FrontSide
  windows.vertexColors = false
  if (isMobile) windows.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(windows, 0.85)

  // aWindowFrame = vec4(uMetres, vMetres, buildingSeed, style)
  const aWin = attribute('aWindowFrame', 'vec4')
  const uM = aWin.x
  const vM = aWin.y
  const bSeed = aWin.z
  const wStyle = aWin.w

  const isSpireCore = wStyle.greaterThanEqual(0.5).and(wStyle.lessThan(1.5))
  const isSolarEmitter = wStyle.greaterThanEqual(1.5)

  // Apartment dimensions: 3.8 m wide bays x 3.35 m storey height (slenderer on spire transit core).
  const bayWidth = isSpireCore.select(float(2.6), float(3.8))
  const floorHeight = isSpireCore.select(float(4.2), float(3.35))

  const floorIdx = floor(vM.div(floorHeight))
  // Stagger every floor horizontally by a golden-ratio fraction so apartments read organically.
  const floorStagger = fract(floorIdx.mul(0.618034).add(bSeed.mul(0.137))).mul(bayWidth)
  const uShifted = uM.add(floorStagger)
  const bayIdx = floor(uShifted.div(bayWidth))

  const localU = fract(uShifted.div(bayWidth))
  const localV = fract(vM.div(floorHeight))

  // Anti-aliased mullions & spandrel slabs via continuous screen derivatives.
  const du = clamp(uM.div(bayWidth).fwidth(), 0.008, 0.35)
  const dv = clamp(vM.div(floorHeight).fwidth(), 0.008, 0.35)
  // Vertical side frame & central apartment divider mullion.
  const edgeU = min(localU, float(1.0).sub(localU))
  const edgeV = min(localV, float(1.0).sub(localV))
  const frameMaskU = smoothstep(float(0.065).sub(du), float(0.065).add(du), edgeU)
  const frameMaskV = smoothstep(float(0.14).sub(dv), float(0.14).add(dv), edgeV)
  const centerMullion = smoothstep(float(0.022).sub(du), float(0.022).add(du), abs(localU.sub(0.5)))
  const paneOpen = frameMaskU.mul(frameMaskV).mul(mix(float(0.45), float(1.0), centerMullion))

  // Deterministic per-apartment occupancy, warmth temperature (2400K..3600K), and subtle slow life.
  const cellId = vec2(bayIdx.add(bSeed.mul(37.0)), floorIdx.add(bSeed.mul(19.0)))
  const hOcc = hash21(cellId)
  const hTemp = hash21(cellId.add(vec2(17.3, 91.7)))
  const hBright = hash21(cellId.add(vec2(53.1, 29.4)))

  // Gentle slow human activity variation over roomTimeSec (never flickering or flashing).
  const slowLife = sin(uTime.mul(0.055).add(hOcc.mul(62.83))).mul(0.5).add(0.5)
  const occupied = smoothstep(0.24, 0.42, hOcc.add(slowLife.mul(0.08)))
  const dimRoom = smoothstep(0.08, 0.28, hOcc).mul(0.24)
  const roomOccupancy = max(occupied, dimRoom)

  // Subtle interior parallax depth cue: shift room lighting along view ray so windows feel 3D!
  const viewDirW = cameraPosition.sub(positionWorld).normalize()
  const tangentParallax = vec2(
    dot(viewDirW, vec3(normalWorld.z.negate(), float(0.0), normalWorld.x)),
    viewDirW.y,
  )
  const depthUV = vec2(localU, localV).sub(tangentParallax.mul(0.16))
  // Warm interior ceiling lamp pool + subtle recessed interior curtain / shelf silhouette.
  const lampDist = vec2(depthUV.x.sub(mix(0.32, 0.68, hBright)).mul(1.35), depthUV.y.sub(0.74)).length()
  const ceilingPool = float(1.0).div(lampDist.mul(lampDist).mul(9.5).add(0.55))
  const interiorGrad = smoothstep(0.05, 0.92, depthUV.y).mul(0.55).add(0.45)
  const curtainBand = smoothstep(0.18, 0.34, abs(depthUV.x.sub(0.5))).mul(0.28).add(0.72)
  const interiorDetail = clamp(ceilingPool.mul(0.65).add(0.35), 0.25, 1.35).mul(interiorGrad).mul(curtainBand)

  // 2400K deep amber -> 2900K warm gold -> 3600K cozy ivory (plus ~6% cool cyan bio-studio accents).
  const warm2400 = vec3(1.0, 0.45, 0.14)
  const warm3000 = vec3(1.0, 0.69, 0.31)
  const ivory3600 = vec3(1.0, 0.87, 0.62)
  const cyanStudio = vec3(0.42, 0.88, 0.96)
  const warmColor = mix(
    mix(warm2400, warm3000, smoothstep(0.0, 0.55, hTemp)),
    ivory3600,
    smoothstep(0.55, 0.94, hTemp),
  )
  const roomColor = hTemp.greaterThan(0.94).select(cyanStudio, warmColor)

  // Daytime architectural glass reflection (cool sky/amber bounce) + dusk/night residential bloom.
  const ndvW = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const glassFresnel = pow(float(1.0).sub(ndvW), 2.3)
  const daylight = float(1.0).sub(uNight)
  const dayGlassColor = mix(vec3(0.06, 0.11, 0.15), vec3(0.36, 0.46, 0.52), glassFresnel)
  const frameColor = vec3(0.11, 0.09, 0.085)

  // Solar collector underside emitter mode (style === 2): radial honeycomb energy glow.
  const collectorPattern = sin(uM.mul(1.8)).mul(cos(vM.mul(1.8))).mul(0.14).add(0.86)
  const collectorGlow = vec3(1.0, 0.74, 0.30).mul(collectorPattern).mul(mix(float(0.65), float(2.5), uNight))

  const nightBoost = mix(float(0.09), float(1.85), smoothstep(0.05, 0.95, uNight))
  const residentialGlow = roomColor
    .mul(roomOccupancy)
    .mul(interiorDetail)
    .mul(mix(float(0.65), float(1.22), hBright))
    .mul(paneOpen)
    .mul(nightBoost)
    .mul(isSpireCore.select(float(1.25), float(1.0)))

  const winAlbedo = isSolarEmitter.select(
    vec3(0.42, 0.30, 0.14),
    mix(frameColor, dayGlassColor.mul(daylight.mul(0.75).add(0.25)), paneOpen),
  )
  const winRough = isSolarEmitter.select(float(0.30), mix(float(0.62), float(0.14), paneOpen))
  const winMetal = isSolarEmitter.select(float(0.55), mix(float(0.35), float(0.08), paneOpen))
  const winEmissive = isSolarEmitter.select(collectorGlow, residentialGlow)

  windows.colorNode = skipInNormalsPrePass(winAlbedo, vec3(0.15))
  windows.roughnessNode = skipInNormalsPrePass(winRough, float(0.25))
  windows.metalnessNode = skipInNormalsPrePass(winMetal, float(0.1))
  windows.emissiveNode = skipInNormalsPrePass(winEmissive, vec3(0.0))
  windows.maskNode = arcologyLodMask()
  windows.customProgramCacheKey = () => 'mars-arcology-windows-v1'
  if (useCurve) applyCurve(windows)

  // ---------------------------------------------------------------------------
  // 3. PANORAMIC GLASS CURTAIN WALL & SKY-CONSERVATORY MATERIAL (transparent)
  // ---------------------------------------------------------------------------
  const glass = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
  })
  glass.name = 'mars-arcology-glass'
  glass.forceSinglePass = true
  glass.vertexColors = false
  if (isMobile) glass.userData.leanFog = 'fx'

  const ndvG = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const fresnelG = pow(float(1.0).sub(ndvG), 2.5)
  const skyTint = vec3(0.62, 0.84, 0.92)
  const warmBounce = vec3(1.0, 0.72, 0.36)
  const glassBase = mix(vec3(0.16, 0.30, 0.36), skyTint, clamp(fresnelG.mul(0.75).add(0.15), 0.0, 1.0))
  const glassColor = mix(glassBase, warmBounce, uNight.mul(0.36))
  const glassGlow = skyTint.mul(fresnelG.mul(0.18).add(0.025)).mul(float(1.0).sub(uNight.mul(0.5)))
    .add(warmBounce.mul(uNight.mul(fresnelG.mul(0.32).add(0.12))))
  const glassOpacity = clamp(fresnelG.mul(0.46).add(0.16).add(uNight.mul(0.08)), 0.14, 0.76)

  const glassFade = arcologyGlassFade()
  glass.colorNode = glassColor
  glass.roughnessNode = float(0.12)
  glass.metalnessNode = float(0.05)
  glass.emissiveNode = glassGlow.mul(glassFade)
  glass.opacityNode = glassOpacity.mul(glassFade)
  glass.customProgramCacheKey = () => 'mars-arcology-glass-v1'
  if (useCurve) applyCurve(glass)

  // ---------------------------------------------------------------------------
  // 4. BACKLIT EMERALD HANGING-GARDEN FOLIAGE MATERIAL
  // ---------------------------------------------------------------------------
  const foliage = new THREE.MeshStandardNodeMaterial({
    side: THREE.FrontSide,
    fog: true,
  })
  foliage.name = 'mars-arcology-foliage'
  foliage.shadowSide = THREE.FrontSide
  foliage.vertexColors = false
  if (isMobile) foliage.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(foliage, 0.90)

  const fColor = attribute('color', 'vec3')
  // aArcology on foliage: x = overhangWeight (0..1), y = groundClearanceM, z = backlightGain (0..1), w = phase
  const fArc = attribute('aArcology', 'vec4')
  const overhang = fArc.x
  const fBacklight = fArc.z
  const fPhase = fArc.w

  // Subtle botanical breeze sway on overhanging frond tips only (anchored planter base stays still).
  const breeze = sin(uTime.mul(1.35).add(positionGeometry.x.mul(0.28)).add(positionGeometry.z.mul(0.24)).add(fPhase.mul(6.283)))
  const swayOffset = vec3(breeze.mul(0.055), cos(uTime.mul(1.05).add(fPhase.mul(6.283))).mul(0.03), breeze.mul(0.04))
    .mul(overhang)
  foliage.positionNode = positionGeometry.add(swayOffset)

  const fSpan = max(positionLocal.dFdx().length(), positionLocal.dFdy().length())
  const fRes = (scale: number) => float(1).sub(smoothstep(0.18, 0.55, fSpan.mul(scale)))
  const canopyMacro = mx_noise_float(positionLocal.mul(0.32)).mul(fRes(0.45))
  const leafCluster = mx_noise_float(positionLocal.mul(1.65).add(vec3(9.4, 3.1, 14.2))).mul(fRes(2.1))
  const upSun = smoothstep(-0.2, 0.85, normalLocal.y)

  const deepEmerald = vec3(MARS_ARCOLOGY_PALETTE.emeraldDeep[0], MARS_ARCOLOGY_PALETTE.emeraldDeep[1], MARS_ARCOLOGY_PALETTE.emeraldDeep[2])
  const brightEmerald = vec3(MARS_ARCOLOGY_PALETTE.emeraldBright[0], MARS_ARCOLOGY_PALETTE.emeraldBright[1], MARS_ARCOLOGY_PALETTE.emeraldBright[2])
  const leafMix = clamp(upSun.mul(0.55).add(canopyMacro.mul(0.35)).add(leafCluster.mul(0.25)).add(0.22), 0.0, 1.0)
  const leafColor = mix(deepEmerald, mix(fColor, brightEmerald, 0.5), leafMix)

  // Gentle warm terrace uplighting on hanging-garden strips at dusk/night (organic, never garish neon).
  const uplightBand = clamp(float(0.35).add(overhang.mul(0.55)).add(float(1.0).sub(upSun).mul(0.35)), 0.0, 1.0)
  const gardenGlow = vec3(0.34, 0.72, 0.36)
    .mul(mix(vec3(1.0, 0.92, 0.76), vec3(0.85, 1.0, 0.82), upSun))
    .mul(fBacklight)
    .mul(uplightBand)
    .mul(smoothstep(0.08, 0.92, uNight))
    .mul(0.58)

  foliage.colorNode = skipInNormalsPrePass(leafColor, vec3(0.2, 0.45, 0.22))
  foliage.roughnessNode = skipInNormalsPrePass(clamp(float(0.74).sub(leafCluster.mul(0.10)), 0.56, 0.92), float(0.78))
  foliage.metalnessNode = float(0.0)
  foliage.emissiveNode = skipInNormalsPrePass(gardenGlow, vec3(0.0))
  foliage.maskNode = arcologyLodMask()
  applySpaceBaseNightFloor(foliage, leafColor)
  foliage.customProgramCacheKey = () => 'mars-arcology-foliage-v1'
  if (useCurve) applyCurve(foliage)

  return {
    solid,
    windows,
    glass,
    foliage,
    uniforms: { night: uNight, time: uTime },
    dispose() {
      solid.dispose()
      windows.dispose()
      glass.dispose()
      foliage.dispose()
    },
  }
}

// =============================================================================
// SHARED PROCEDURAL GEOMETRY BATCH COLLECTOR (welded normals & bevelled solids)
// =============================================================================

interface VertexSink {
  pos: number[]
  col: number[]
  extra: number[] // vec4: aArcology for solid/foliage, aWindowFrame for windows
  idx: number[]
}

function emptySink(): VertexSink {
  return { pos: [], col: [], extra: [], idx: [] }
}

/**
 * Compact 4-batch procedural geometry builder shared by helical bio-towers, the Solar Ring Spire,
 * and terraced canyon arcologies.
 *
 * Keeps normals smooth and welded across continuous swept rings/curves, while allowing deliberate
 * sharp machined creases at bevel boundaries. Produces at most 4 BufferGeometries per LOD level.
 */
export class ArcologyBatchCollector {
  readonly solid = emptySink()
  readonly windows = emptySink()
  readonly glass = emptySink()
  readonly foliage = emptySink()

  /** Emit a smooth welded tubular / lofted ring strip (e.g., swept helical ribs, curved parapets, foliage bolsters). */
  addLoftStrip(
    target: 'solid' | 'windows' | 'glass' | 'foliage',
    rings: readonly (readonly { x: number; y: number; z: number; u?: number; v?: number; groundClearance?: number }[])[],
    closedAround: boolean,
    color: RGB3,
    extra: readonly [number, number, number, number],
    closedAlong = false,
  ): void {
    const ringCount = rings.length
    if (ringCount < 2) return
    const segs = rings[0].length
    if (segs < 2) return
    const sink = this[target]
    const baseVertex = sink.pos.length / 3
    const stride = segs

    for (let r = 0; r < ringCount; r++) {
      const ring = rings[r]
      for (let s = 0; s < segs; s++) {
        const pt = ring[s]
        sink.pos.push(pt.x, pt.y, pt.z)
        sink.col.push(color[0], color[1], color[2])
        if (target === 'windows') {
          sink.extra.push(pt.u ?? extra[0], pt.v ?? extra[1], extra[2], extra[3])
        } else {
          sink.extra.push(extra[0], pt.groundClearance ?? extra[1], extra[2], extra[3])
        }
      }
    }

    const rMax = closedAlong ? ringCount : ringCount - 1
    const sMax = closedAround ? segs : segs - 1
    for (let r = 0; r < rMax; r++) {
      const rNext = (r + 1) % ringCount
      for (let s = 0; s < sMax; s++) {
        const sNext = (s + 1) % segs
        const a = baseVertex + r * stride + s
        const b = baseVertex + r * stride + sNext
        const c = baseVertex + rNext * stride + sNext
        const d = baseVertex + rNext * stride + s
        sink.idx.push(a, b, c, a, c, d)
      }
    }
  }

  /** Emit a single crisp-creased quad (separate vertices for machined architectural bevel faces). */
  addQuad(
    target: 'solid' | 'windows' | 'glass' | 'foliage',
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
    d: readonly [number, number, number],
    color: RGB3,
    extra: readonly [number, number, number, number],
    uvs?: readonly [
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
    ],
    clearances?: readonly [number, number, number, number],
  ): void {
    const sink = this[target]
    const base = sink.pos.length / 3
    const pts = [a, b, c, d] as const
    for (let i = 0; i < 4; i++) {
      const p = pts[i]
      sink.pos.push(p[0], p[1], p[2])
      sink.col.push(color[0], color[1], color[2])
      if (target === 'windows') {
        sink.extra.push(uvs ? uvs[i][0] : extra[0], uvs ? uvs[i][1] : extra[1], extra[2], extra[3])
      } else {
        sink.extra.push(extra[0], clearances ? clearances[i] : extra[1], extra[2], extra[3])
      }
    }
    sink.idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }

  /** Emit a closed flat/domed cap ring around a center point (smooth normals across the cap). */
  addCapFan(
    target: 'solid' | 'windows' | 'glass' | 'foliage',
    center: readonly [number, number, number],
    ring: readonly (readonly [number, number, number])[],
    flipWinding: boolean,
    color: RGB3,
    extra: readonly [number, number, number, number],
    groundClearance = 12,
  ): void {
    if (ring.length < 3) return
    const sink = this[target]
    const cIdx = sink.pos.length / 3
    sink.pos.push(center[0], center[1], center[2])
    sink.col.push(color[0], color[1], color[2])
    sink.extra.push(extra[0], target === 'windows' ? extra[1] : groundClearance, extra[2], extra[3])

    for (let i = 0; i < ring.length; i++) {
      const p = ring[i]
      sink.pos.push(p[0], p[1], p[2])
      sink.col.push(color[0], color[1], color[2])
      sink.extra.push(extra[0], target === 'windows' ? extra[1] : groundClearance, extra[2], extra[3])
    }

    for (let i = 0; i < ring.length; i++) {
      const a = cIdx + 1 + i
      const b = cIdx + 1 + ((i + 1) % ring.length)
      if (flipWinding) sink.idx.push(cIdx, b, a)
      else sink.idx.push(cIdx, a, b)
    }
  }

  /** Convert accumulated buffers into compact indexed BufferGeometries (null when a batch is empty). */
  buildGeometries(): {
    solid: THREE.BufferGeometry | null
    windows: THREE.BufferGeometry | null
    glass: THREE.BufferGeometry | null
    foliage: THREE.BufferGeometry | null
    stats: {
      drawCalls: number
      triangles: number
      vertices: number
      byBatch: { solid: number; windows: number; glass: number; foliage: number }
    }
  } {
    const buildOne = (sink: VertexSink, extraAttrName: 'aArcology' | 'aWindowFrame' | null): THREE.BufferGeometry | null => {
      if (sink.idx.length === 0) return null
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(sink.pos, 3))
      g.setAttribute('color', new THREE.Float32BufferAttribute(sink.col, 3))
      if (extraAttrName) {
        g.setAttribute(extraAttrName, new THREE.Float32BufferAttribute(sink.extra, 4))
      }
      g.setIndex(sink.idx)
      g.computeVertexNormals()
      g.computeBoundingBox()
      g.computeBoundingSphere()
      return g
    }

    const solid = buildOne(this.solid, 'aArcology')
    const windows = buildOne(this.windows, 'aWindowFrame')
    const glass = buildOne(this.glass, null)
    const foliage = buildOne(this.foliage, 'aArcology')

    const tris = (s: VertexSink) => Math.floor(s.idx.length / 3)
    const verts = (s: VertexSink) => Math.floor(s.pos.length / 3)
    const byBatch = {
      solid: tris(this.solid),
      windows: tris(this.windows),
      glass: tris(this.glass),
      foliage: tris(this.foliage),
    }
    const drawCalls = (solid ? 1 : 0) + (windows ? 1 : 0) + (glass ? 1 : 0) + (foliage ? 1 : 0)
    const triangles = byBatch.solid + byBatch.windows + byBatch.glass + byBatch.foliage
    const vertices = verts(this.solid) + verts(this.windows) + verts(this.glass) + verts(this.foliage)

    return {
      solid,
      windows,
      glass,
      foliage,
      stats: { drawCalls, triangles, vertices, byBatch },
    }
  }
}

/** Sample lowest and highest terrain elevation across center + perimeter ring. */
export function sampleFootprintElevation(
  heightAt: (x: number, z: number) => number,
  cx: number,
  cz: number,
  radius: number,
  samples = 8,
): { center: number; min: number; max: number } {
  const center = heightAt(cx, cz)
  let minY = center
  let maxY = center
  const count = Math.max(4, samples)
  for (let i = 0; i < count; i++) {
    const ang = (i / count) * Math.PI * 2
    const y = heightAt(cx + Math.cos(ang) * radius, cz + Math.sin(ang) * radius)
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return { center, min: minY, max: maxY }
}

/** Estimate terrain surface gradient `(dh/dx, dh/dz)` at `(x, z)` using central differences. */
export function sampleTerrainGradient(
  heightAt: (x: number, z: number) => number,
  x: number,
  z: number,
  step = 6,
): { dx: number; dz: number; slope: number } {
  const hx0 = heightAt(x - step, z)
  const hx1 = heightAt(x + step, z)
  const hz0 = heightAt(x, z - step)
  const hz1 = heightAt(x, z + step)
  const dx = (hx1 - hx0) / (2 * step)
  const dz = (hz1 - hz0) / (2 * step)
  return { dx, dz, slope: Math.hypot(dx, dz) }
}

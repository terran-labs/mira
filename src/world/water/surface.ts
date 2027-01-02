/**
 * One water surface for the sea, the lake, the pools, the rivers and their waterfalls.
 *
 * The same node graph in three modes:
 *  - 'sea'   the shared field's swells (liquidWaves.ts) move the vertices (the same sum of sines the
 *            physics floats on), shrunk in the shallows; rolling foam lines run in to the
 *            coast; whitecaps on the crests when the sea is high.
 *  - 'still' lake and pools: no swell, light wind ripples.
 *  - 'river' a ribbon at the river's true surface whose detail runs downstream at the speed
 *            Manning's formula gives each stretch, turning to white water where the bed is
 *            steep: a cascade on a steep run, a falling sheet on the steepest. Where it meets
 *            still water its `confluence` attribute (falls.ts confluenceLine) turns it into the
 *            'still' surface and thins it away, so no line shows where one ends (issue 289).
 *
 * Everything is generated: no textures. Depth comes from a `groundHeight` attribute (the bed
 * under each vertex), so shore effects need no depth pass.
 *
 * From below (the camera underwater) the surface shows Snell's window: the sky through a
 * cone of 48.6 degrees round straight up (the critical angle for water, asin(1 / 1.333)),
 * and dark total internal reflection outside it.
 */
import { glacialShoreDetail, glacialSurface } from '../sky/glacialOrbitNodes'
import * as THREE from 'three/webgpu'
import {
  abs, array, attribute, Break, cameraNear, cameraPosition, select, cameraViewMatrix, cameraWorldMatrix, color, cos, dFdx, dFdy, dot, exp, faceDirection, float, floor, pow, inverseSqrt, Loop, mat3, max, min, mix, modelWorldMatrix,
  Fn, If, normalize, positionGeometry, positionView, positionLocal, positionWorld, property, sin, smoothstep, step, texture, time, uniform, uniformArray, uv, vec2, vec3, vec4, renderGroup, wgslFn,
} from 'three/tsl'
import { connectFallRows, type FallSection } from '../terrain/obsidianBlades/falls'
import type { StillOutletTrim } from './falls'
import { SEA_COMPONENTS as WAVE_COUNT, waterTime, waveScale } from './seaWaves'
import { rippleField } from './ripples'
import { waterMeniscus, worldGravity } from '../../../shared/params'
import {
  MAX_SURF_BREAKS, SURF_CELL_FADE_MAX, SURF_CELL_FADE_MIN, SURF_GROUP_K_RATIO, SURF_HARMONIC_ALPHA,
  SURF_HARMONIC_R, SURF_VIS_FADE_MAX, SURF_VIS_FADE_MIN, packSurfUniformFrame,
} from '../../../shared/water/surfBreaks'
import {
  CHOP, WARP, chop, chopPhase0, chopPhase1, chopWeight0, chopWeight1, currentSeaDetailSnapshot, detailHeight, detailOn,
  gustBandsAt, patchAtWind, patchiness, seaFoamPhase, seaNoiseTime, seaSeedOffset, seaWindDir, seaWindStrength, visual,
} from './seaDetail'
export { CHOP, VISUAL_DETAIL_MAX, visualDetailHeight } from './seaDetail'
import {
  waterAltitudeBreakup, waterChop, waterClarity, waterGlitter, waterReflection, waterRipple, waterScatter, waterSeaFrozen,
  waterShoreFade, waterShoreFoam, waterShoreFoamOffset, waterShoreFoamWidth, waterSunPath, waterUnderTirAngle, waterUnderWindowOpacity, waterUnderWindowSoftness,
} from './params'
import { clipmapNodes } from './clipmap'
import { bentGrazing, curveFactor, curveInverseRadius } from '../curve'
import { NO_BED, type WaterBed } from './bed'
import { ICE_WAVE_BLEND } from '../terrain/alpineIce'
import { cameraInPocketNode, cameraInWaterNode, liquidDaylightNode } from './daylight'
import { airFogOf, waterFogComposerOf, waterSurfaceMaterials } from './underwater'
import { mediumHere, seaUnderAtLensVar, undersideVisibility, undersideVisibilityCpu, useLensSeaVertex, waterlineProbe } from './drawnSurface'
import { useInlandVertex } from './inlandLens'
import { REFRACT_DEPTH, refractThrough, sceneCopyNodes, waterSceneCopy } from './refraction'
import { seaReflectionWeight, traceReflection, waterSsr } from './ssr'
import { capillarySlope, waterCapillary } from './capillary'
import { CONTACT_DEPTH, CONTACT_FLOOR } from './caustics'
import { directWaterDistance } from './directOptics'
import { midPassCopyAllowed } from '../../core/midPassCopy'
import { ABSORB_SPREAD, CLARITY_TENTH, SSS_CREST, SSS_GAIN, SSS_NORMAL_BEND, absorbRates, sssSunShare } from './opticalLook'
import { waterLakeStreaks, waterOpticalLook, weatherCloudShadows } from '../../../shared/previewParams'
import { cutCockpit } from './vehicleCutout'
import { songLight } from '../creatures/seaFauna/songRings'
import { useWaterLighting, WaterLightingModel, type WaterLightingOptions } from './headlightGlint'
import { flashSwitches } from '../../core/flashSwitches'
import {
  LEAN_SOLAR_VARIANCE, LEAN_UNRES_FAR, LEAN_UNRES_NEAR, LEAN_WAVE_COV_SCALE, leanReflectionNormal, leanSunSpecular,
  rotateWindCov, slopeAaCovariance, windFoamStreakCoord,
} from './leanGlitter'
import { daylightAt } from '../sky/terminatorNodes'
import { caveInside, caveMinimumRadiance, caveSkyAccess } from '../terrain/caves/skyAccessNodes'
import { CAVE_MIN_EDGE } from '../terrain/caves/skyAccessParams'
export { buildBedTexture, type WaterBed } from './bed'
import { fogLayersOf } from '../weather/fog'
import { airTo, applyAir } from '../weather/atmosphere'
import { LAND_SHADE_SEA, landShadow, landShadowNow, landSunlight } from '../weather/terrainShade'
import { cloudShade } from '../weather/cloudShadow'
import { compact, enableF16, fastSimplex3, useShaderF16 } from '../../core/shaderF16'
import { qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { drain, type SliceStep } from '../../core/sliced'
import { createShoreFoam } from './shorelineFoam'
import { RIVER_DRAPE_DEPTH, riverBankWeight, riverSectionY, riverProfileAt, indexRiverSurface } from '../terrain/lava'
import { aerationLight, riverFlow } from './riverFlow'
import { createMobileSeaSurface, type SunkIce } from './mobileSea'
import { calmLakeOptics, clearLakeOptics } from './calmOptics'
import { createCanopyBed, type CanopyWorld } from './canopyBed'
import { undersideLighting, undersideRippleSlope, undersideShade } from './underside'

/** A float node that sums are folded into. TSL's operator typings do not narrow through a loop. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sum = any
const bodyRatesScratch: [number, number, number] = [1, 1, 1]

const hermite = (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number | THREE.Node<'float'>): THREE.Node<'float'> => {
  if (typeof lo === 'number' && typeof invSpan === 'number' && invSpan > 0) return smoothstep(lo, lo + 1 / invSpan, x)
  const shifted = lo === 0 ? x : x.sub(lo)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}
const invHermite = (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number | THREE.Node<'float'>): THREE.Node<'float'> =>
  float(1).sub(hermite(x, lo, invSpan))

export type WaterMode = 'sea' | 'singing-sea' | 'still' | 'river' | 'singing-river'

export interface WaterSurface {
  material: THREE.MeshStandardNodeMaterial | THREE.MeshBasicNodeMaterial
  /** The planet's water colours (palettes.ts seaShallow and seaDeep), so the sea matches the lobby globe. */
  setColours(shallow: number, deep: number): void
  /** Per frame: sea level and, for the sea, the current wave phases. */
  update(level: number): void
  /** Select the desktop shader variant even when a covered draw skips the wave update. */
  prepareQuality?(): void
  /** The bed under the water, from `buildBedTexture`: depth per pixel, not per sea vertex. */
  setBed(bed: WaterBed): void
  setCanopy?(data: CanopyWorld): void
  setIceLine(line: number): void
  /** The sky reflection capture. Mirrored at full strength, not at the scene's subdued fill. */
  setEnvironment(texture: THREE.Texture | null): void
  /** Direction toward the active directional light (sun/moon) and its linear radiance. */
  setSun(dir: THREE.Vector3, color: THREE.Color): void
  /**
   * The waves this surface shows: the shared field for its body, `() => liquidWaves(body)`
   * (liquidWaves.ts), so what floats and what is drawn are the same surface. Flat until set.
   */
  setWaveSource(source: WaveSource | null): void
}

/**
 * One body's waves now, in the shape of liquidWaves.ts LiquidWaveField (which it accepts as is):
 * sines with their current phase (radians) and amplitude (metres, every scaling folded in), and
 * the shoaling numbers. `active` false marks a component the physics does not lift on: it only
 * tilts the light. Called once a frame; the result may be reused by the caller.
 */
export interface WaveField {
  components: readonly { kx: number; kz: number; amplitude: number; phase: number; active?: boolean }[]
  /** Depth (m) at which the waves are whole. */
  shoalDepth: number
  /** Share left in very shallow water (0 when absent). */
  shoalFloor?: number
  /** Depth (m) over which they fade to nothing at the waterline (none when absent). */
  shoalLip?: number
}
export type WaveSource = () => WaveField | null

/** Share of the waves at water `depth`, as liquidShoal in the physics: CPU twin of the shader's. */
export function shoal(depth: number, f: Pick<WaveField, 'shoalDepth' | 'shoalFloor' | 'shoalLip'>): number {
  if (!(depth > 0)) return 0
  const s = (a: number, b: number, x: number) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u) }
  const lip = Math.max(1e-3, f.shoalLip ?? 1e-3), floor = f.shoalFloor ?? 0
  return s(0, lip, depth) * (floor + (1 - floor) * s(0, Math.max(1e-3, f.shoalDepth), depth))
}

/**
 * Metres from `(x, z)` to the water's edge (`toShore` in the water fragment shader, CPU twin).
 * Uses the exact anti-diagonal triangle-split bed height for `depth` and, for shallow above-water
 * fragments (`depth < 4 m`), central differences of four bilinear bed samples blended smoothly
 * back to the cell gradient over `3 m` to `4 m` so `toShore` stays continuous across grid lines (#1683).
 */
export function shoreDistanceAt(bed: WaterBed, x: number, z: number, surfaceY: number, fromAbove = true): number {
  const n = bed.texture.image.width as number
  const data = bed.texture.image.data as Uint16Array
  const fromHalf = THREE.DataUtils.fromHalfFloat
  const wrapIdx = (i: number) => ((i % n) + n) % n
  const texel = (ix: number, iz: number) => fromHalf(data[wrapIdx(iz) * n + wrapIdx(ix)])
  const bilinear = (gx: number, gz: number) => {
    const ix = Math.floor(gx), iz = Math.floor(gz)
    const fx = gx - ix, fz = gz - iz
    const a = texel(ix, iz) + (texel(ix + 1, iz) - texel(ix, iz)) * fx
    const b = texel(ix, iz + 1) + (texel(ix + 1, iz + 1) - texel(ix, iz + 1)) * fx
    return a + (b - a) * fz
  }
  const gx = (x / bed.size + 0.5) * n, gz = (z / bed.size + 0.5) * n
  const bx = Math.floor(gx), bz = Math.floor(gz)
  const fx = gx - bx, fz = gz - bz
  const c00 = texel(bx, bz), c10 = texel(bx + 1, bz), c01 = texel(bx, bz + 1), c11 = texel(bx + 1, bz + 1)
  const bedH = (fx + fz <= 1
    ? c00 + fx * (c10 - c00) + fz * (c01 - c00)
    : c11 + (1 - fx) * (c01 - c11) + (1 - fz) * (c10 - c11)) + bed.reference
  const depth = surfaceY - bedH
  const invCell = n / bed.size
  let slope = 1
  if (fromAbove) {
    const sx = (c10 - c00) + ((c11 - c01) - (c10 - c00)) * fz
    const sz = (c01 - c00) + ((c11 - c10) - (c01 - c00)) * fx
    slope = Math.hypot(sx, sz) * invCell
    if (depth < 4) {
      const dx = bilinear(gx + 1, gz) - bilinear(gx - 1, gz)
      const dz = bilinear(gx, gz + 1) - bilinear(gx, gz - 1)
      const smoothSlope = Math.hypot(dx, dz) * (invCell * 0.5)
      const u = Math.min(1, Math.max(0, depth - 3))
      const t = u * u * (3 - 2 * u)
      slope = smoothSlope + (slope - smoothSlope) * t
    }
  }
  return Math.max(depth, 0) / Math.max(slope, 0.01)
}


/** Chop shorter than this, metres, counts as fine ripples. */
export const RIPPLE_LENGTH = 1.5

/**
 * Breaking up the sea's repeating pattern with height and distance (issue 439, water.altitudeBreakup).
 * A sum of a few sine waves repeats, and from 150 m up the eye finds the lattice. Four things
 * take it apart, all in the lighting and the colour only (the water's height, and so buoyancy,
 * is untouched):
 *  - the swell and the long chop fade as the camera climbs and with distance, and what they lose
 *    goes into the surface's roughness in full, so the sea keeps its sheen;
 *  - each wave's phase is pushed by two slow noises with its own pair of weights, so no two
 *    waves shift together and the lattice cannot survive as a rubber sheet of itself;
 *  - the crest colour takes the same fade as the slope it belongs to;
 *  - three bands of noise at lengths in no simple ratio, each stretched along its crests and
 *    turned its own angle from the wind, carry the far sea's shape where the waves have faded.
 * 0 leaves the shipped sea, exactly.
 */
/** `breakup` starts at these camera heights and distances and is whole at the second of each, metres. */
export const BREAK_HEIGHT: readonly [number, number] = [25, 155]
export const BREAK_DISTANCE: readonly [number, number] = [70, 340]
/** The least of the swell and of the long chop that is ever kept, and how fast each fades. */
export const SWELL_KEEP_LEAST = 0.08, SWELL_FADE = 0.82, CHOP_KEEP_LEAST = 0.18, CHOP_FADE = 0.75
const ramp = (x: number, lo: number, hi: number) => { const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo))); return t * t * (3 - 2 * t) }
/** How far the pattern is broken up for a camera `height` metres over the water looking `distance` metres, at the setting. */
export function breakupAt(height: number, distance: number, setting = 1): number {
  if (!Number.isFinite(height + distance + setting)) return 0
  return Math.max(ramp(Math.max(height, 0), BREAK_HEIGHT[0], BREAK_HEIGHT[1]), ramp(distance, BREAK_DISTANCE[0], BREAK_DISTANCE[1])) * Math.min(2, Math.max(0, setting))
}
/** The share of the swell's slope kept at a breakup, and of the long chop's. */
export const swellKeepAt = (breakup: number): number => Math.max(SWELL_KEEP_LEAST, 1 - Math.min(breakup, 1.25) * SWELL_FADE)
export const chopKeepAt = (breakup: number): number => Math.max(CHOP_KEEP_LEAST, 1 - Math.min(breakup, 1.1) * CHOP_FADE)
/** Radians each swell component's phase is pushed by the two slow noises at full breakup: no two alike, none in a simple ratio. */
export const SWELL_WARP: readonly [number, number][] = [
  [2.71, -1.83], [-1.97, 2.59], [1.62, 2.93], [-2.87, -1.69], [2.23, -2.41],
  [-1.71, -2.77], [2.97, 1.77], [-2.53, 2.11], [1.89, -2.99], [-1.67, -2.21],
]
/** The same for the long chop. */
export const CHOP_WARP: readonly [number, number][] = [[2.83, -2.17], [-2.39, 3.11], [3.19, 2.03], [-2.07, -2.91]]
/**
 * The far sea's three bands: length (m), turn from the wind (radians) and slope at full breakup.
 * Lengths in no simple ratio, so the three never line up into a pattern of their own.
 */
export const OCEAN_BANDS: readonly [number, number, number][] = [[18, 0.12, 0.05], [58, -0.51, 0.04], [185, 0.89, 0.026]]
/** A band is this many times finer along its travel than along its crests. */
export const BAND_STRETCH = 2.2
/** How much the widest band moves the surface's roughness: slicks and ruffled water, by the wind and its patchiness. */
export const SLICK_ROUGHNESS = 0.045
/** Metres from the camera over which fine ripples go from seen one by one to sheen only. */
const RIPPLE_SEEN: readonly [number, number] = [15, 55]
/** Radians of the fine noise's bend on each ripple's phase (alternate signs per ripple). */
const RIPPLE_BREAK = 3.2
/** Pixel footprints per wavelength over which a fine ripple goes from sheen only to drawn. */
const RIPPLE_FOOTPRINTS: readonly [number, number] = [6, 16]
/**
 * The footprint filter's ramp, in pixel footprints per wavelength: a wave is gone at
 * FOOTPRINT_GONE (a little above the two a pixel grid can sample at all) and whole from
 * FOOTPRINT_WHOLE. Between them it fades, and what it loses roughens the surface instead.
 */
export const FOOTPRINT_GONE = 2.5
export const FOOTPRINT_WHOLE = 7

/**
 * Roughness for a surface whose base roughness is `base` and from which the footprint filter
 * removed slope variance `lost` (summed over both axes). GGX alpha is roughness squared, and
 * alpha squared is the variance of the microfacet slopes, so the removed variance adds to it:
 * alpha = sqrt(alpha0^2 + lost). The usual Toksvig-style correction, done on known sines.
 */
export function filteredRoughness(base: THREE.Node<'float'>, lost: THREE.Node<'float'>) {
  const a0 = base.mul(base).toVar()
  return a0.mul(a0).add(lost).sqrt().sqrt().min(1)
}

/** Specular anti-aliasing: the screen-space filter's variance (a pixel-wide Gaussian) and the most it may add to alpha squared. */
const SPECULAR_AA_VARIANCE = 0.1
const SPECULAR_AA_MAX = 0.08
/** Share of the way from the shallow to the deep colour the lagoon's middle band sits. */
const LAGOON_BAND = 0.45
/** Peak slope of the noise ripple near the camera on the sea and still water. */
const SLOPE_NOISE = 0.05

/** Cosine of the critical angle of water: the edge of Snell's window seen from below. */
const SNELL_COS = Math.cos(Math.asin(1 / 1.333))

const SHALLOW = 0x2fc4bd
const DEEP = 0x0a3562
const FOAM = 0xf4fbff

/** Refractive index of water squared: Snell's law for the ray that continues below. */
const IOR2 = 1.333 * 1.333

const INV_IOR2 = 1 / IOR2
const ONE_MINUS_INV_IOR2 = 1 - INV_IOR2

/** Metres of water a sight line crosses to reach the bed: deeper, and longer when oblique. */
function waterPath(depth: THREE.Node<'float'>, grazing: THREE.Node<'float'> = bentGrazing(positionWorld, cameraPosition)) {
  // The true angle of the sight line to the surface as it is drawn (round planet included).
  const up = abs(grazing).min(1)
  // The refracted ray is never flatter than 41 degrees below the surface, so the path is at
  // most one and a half times the depth however low the camera sits.
  return max(depth, 0).mul(inverseSqrt(up.mul(up).mul(INV_IOR2).add(ONE_MINUS_INV_IOR2)))
}

/** Least sine of the view angle a sight path is divided by: a ray along the surface still ends. */
export const SIGHT_GRAZE_MIN = 0.012

/**
 * Metres a straight sight line runs under the surface before it meets a bed `depth` below (#731):
 * what plain blending shows through this pixel. Looking straight down it is the depth; at a grazing
 * angle it is many times that. The owner, 15 December 2026: transparency "as a function of the depth
 * behind that visible pixel of water rather than as a function of depth of the water versus the
 * terrain". Every shore, river and clarity term from above reads this (or, with refraction, the
 * measured distance to the object seen), so sea, lakes and rivers share one rule.
 */
export function sightPath(depth: THREE.Node<'float'>, grazing: THREE.Node<'float'>): THREE.Node<'float'> {
  return max(depth, 0).div(abs(grazing).max(SIGHT_GRAZE_MIN))
}
/** CPU twin of `sightPath`, for tests. */
export function sightPathCpu(depth: number, grazing: number): number {
  return Math.max(depth, 0) / Math.max(Math.abs(grazing), SIGHT_GRAZE_MIN)
}
/** CPU twin of the shore fade on a sight path (`hermite(path, 0, 1 / fade)`), for tests. */
export function shoreFadeCpu(path: number, fade: number): number {
  const t = Math.min(1, Math.max(0, path / Math.max(1e-3, fade)))
  return t * t * (3 - 2 * t)
}
/** CPU twin of the water's opacity from above (waterOpacityFn with no foam), for tests. */
export function waterOpacityCpu(path: number, clarity: number, grazing: number): number {
  const kept = Math.exp(-2.3 * Math.max(path, 0) / Math.max(1e-4, clarity))
  const f1 = 1 - Math.min(1, Math.abs(grazing))
  const mirror = f1 ** 5 * 0.98 + 0.02
  return 1 - (1 - mirror) * kept
}

/**
 * How much of what lies behind the water a pixel keeps. Alpha blending shows the real bed
 * and anything opaque under the surface; there is no refraction pass or second scene render.
 *
 * Two physical terms. Beer-Lambert: light from the bed dies off along its path through the
 * water, and `water.clarity` is the distance at which a tenth survives. Fresnel: the surface
 * mirrors the sky more the shallower the view, so the far sea is a mirror and the water at
 * your wheels is a window. The same graph on both backends and every quality tier.
 */
const waterOpacityFn = Fn(([vy, floorOp, pathVal, negInvClarity, grz]: [N, N, N, N, N]) => {
  const out = float(1).toVar()
  If(vy.greaterThanEqual(0), () => {
    If(floorOp.greaterThanEqual(0.999), () => {
      out.assign(floorOp)
    }).Else(() => {
      const attenArg = pathVal.mul(negInvClarity).toVar()
      // Deep open-ocean pixels (attenArg <= -12 -> exp(-12) < 6.2e-6) are fully opaque: skip exp() and Fresnel pow5.
      If(attenArg.greaterThan(-12), () => {
        const kept = attenArg.exp()
        const f1 = float(1).sub(abs(grz).min(1)).toVar()
        const f2 = f1.mul(f1).toVar()
        const mirror = f2.mul(f2).mul(f1).mul(0.98).add(0.02)
        // Whole where the straight sight line leaves the water without meeting the bed (sightLineMeetsBed).
        out.assign(max(float(1).sub(float(1).sub(mirror).mul(kept)), floorOp))
      })
    })
  }).Else(() => {
    // From underwater, a clear Snell window and nearly opaque reflection outside its cone.
    const window = hermite(vy.negate(), SNELL_COS - 0.14, 5)
    out.assign(mix(float(.98), float(.12), window))
  })
  return out
}, { vy: 'float', floorOp: 'float', pathVal: 'float', negInvClarity: 'float', grz: 'float', return: 'float' })

const waterOpacityF16 = wgslFn(compact(`
fn waterOpacityF16(vy : f32, floorOp : f32, pathVal : f32, negInvClarity : f32, grz : f32) -> f32 {
  if (vy >= 0.0) {
    if (floorOp >= 0.999) { return floorOp; }
    let attenArg = pathVal * negInvClarity;
    if (attenArg <= -12.0) { return 1.0; }
    let kept = exp(f16(attenArg));
    let f1 = 1.0h - min(abs(f16(grz)), 1.0h);
    let f2 = f1 * f1;
    let mirror = f2 * f2 * f1 * 0.98h + 0.02h;
    return f32(max(1.0h - (1.0h - mirror) * kept, f16(floorOp)));
  }
  let win = smoothstep(${ (SNELL_COS - 0.14).toFixed(6) }h, ${ (SNELL_COS + 0.06).toFixed(6) }h, f16(-vy));
  return f32(mix(0.98h, 0.12h, win));
}
`))

const callWaterOpacity = (vy: N, floorOp: N, pathVal: N, negInvClarity: N, grz: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return waterOpacityF16({ vy, floorOp, pathVal, negInvClarity, grz })
  }
  return waterOpacityFn(vy, floorOp, pathVal, negInvClarity, grz)
})()

export function waterOpacityNode(
  depth: THREE.Node<'float'>,
  foam: THREE.Node<'float'>,
  clarityScale = 1,
  behindIsAbove: THREE.Node<'float'> = float(0),
  precomputed?: { grazing?: THREE.Node<'float'>; path?: THREE.Node<'float'>; viewY?: THREE.Node<'float'> },
) {
  const negInvClarity = uniform(-2.3 / Math.max(1e-4, waterClarity.value * clarityScale))
    .setGroup(renderGroup)
    .onRenderUpdate(() => -2.3 / Math.max(1e-4, waterClarity.value * clarityScale))
  const viewY = precomputed?.viewY ?? (() => {
    const tc = cameraPosition.sub(positionWorld)
    return tc.y.mul(inverseSqrt(max(tc.dot(tc), 1e-8)))
  })()
  // Fresnel from the true grazing angle: on a small planet the near surface is tilted toward the
  // camera, so it mirrors less than the flat angle says.
  const grazing = precomputed?.grazing ?? bentGrazing(positionWorld, cameraPosition)
  const floorOp = max(foam.mul(0.9), behindIsAbove)
  const pathVal = precomputed?.path ?? waterPath(depth, grazing)
  return callWaterOpacity(viewY, floorOp, pathVal, negInvClarity, grazing)
}

/** Metres below the bed over which a sight line counts as reaching it (sightLineMeetsBed). */
const SIGHT_LINE_MARGIN = 1.5

/**
 * Does the straight sight line through this pixel get below the bed before it comes back out of
 * the water? 1 when it does (what alpha blending shows behind the surface is the bed, as the
 * opacity assumes), 0 when it does not. Then what lies behind is above the water, and the water
 * must be whole. The owner, on v26.11.1801: "why can I see these distant hills underneath the
 * ocean?" On the drawn round planet (curve.ts) a line entering shallow water at the edge of a
 * drop-off runs on over deep water, comes back out of the curving surface and meets the hills.
 *
 * Exact on the drawn sphere: in the plane through the camera, the pixel and the planet's centre,
 * the line from its entry is stepped at eight distances growing by doubles, from where a flat bed
 * at this pixel's depth would be met out to where the line leaves the water (2 R sin a). At each
 * the line's height over the sphere is compared with the bed under its ground point. Eight bed
 * fetches per pixel; no extra pass. Always 1 on a flat world, where the line never comes back out.
 * tools/sea-see-through-scan.ts casts the same test over real terrain.
 */
function sightLineMeetsBed(surfaceY: THREE.Node<'float'>, depth: THREE.Node<'float'>, baseOpacity: THREE.Node<'float'>, grazing: THREE.Node<'float'>, bedAt: (xz: THREE.Node<'vec2'>) => THREE.Node<'float'>) {
  return Fn(([sy, dep, baseOp, grz]: [any, any, any, any]) => {
    const out = float(1).toVar()
    const invR = curveInverseRadius
    // Skip 8 bedMap fetches + 8 atan2/sqrt on opaque deep/grazing ocean pixels (~85% of sea)
    // and underwater views where baseOpacity already reaches 1.0 or surfaceOpacity is unused.
    If(invR.greaterThan(0).and(baseOp.lessThan(0.998)).and(faceDirection.greaterThan(0)), () => {
      const curveRadius = uniform(1e9).setGroup(renderGroup).onRenderUpdate(() => 1 / Math.max(curveFactor(), 1e-9))
      const clarityVec = new THREE.Vector4()
      const clarityParams = uniform(clarityVec).setGroup(renderGroup).onRenderUpdate(() => {
        const cl = waterClarity.value
        return clarityVec.set(cl, cl * 2.8, cl * 1.2, (1 / 1.6) / Math.max(cl, 1e-4))
      })
      const R = curveRadius
      const sinA = grz.max(1e-3).toVar()
      const chord = sinA.mul(2).mul(R)
      const reachLimit = chord.mul(0.95).min(clarityParams.y).toVar()
      const u = max(dep, 0.05).div(sinA).toVar()
      const best = float(0).toVar()
      // invHermite(s, 1.2*cl, 1/(1.6*cl)) is identically 0 for s >= 2.8*cl: skip sin/cos,
      // inverseSqrt, and the entire 8-tap bedMap raymarch whenever the first step already clears clarity.
      If(min(u, reachLimit).lessThan(clarityParams.y), () => {
        const camXZ = vec2(cameraPosition.x, cameraPosition.z).toVar()
        const flat = vec2(positionWorld.x, positionWorld.z).sub(camXZ).toVar()
        const flatSq = max(flat.dot(flat), 1e-8).toVar(), invFlat = inverseSqrt(flatSq).toVar(), d = flatSq.mul(invFlat), dirR = flat.mul(invFlat).mul(R).toVar()
        // The entry as drawn, the camera at (0, camera height) over its own ground point, the centre at (0, -R).
        const t0 = d.mul(invR).min(Math.PI).toVar(), r0 = R.add(sy).toVar()
        const ex = r0.mul(sin(t0)).toVar(), ey = r0.mul(cos(t0)).sub(R).toVar()
        const ray = vec2(ex, ey.sub(cameraPosition.y)).toVar(), v = ray.mul(inverseSqrt(max(dot(ray, ray), 1e-12))).toVar()
        const done = float(0).toVar()
        const clarity12 = clarityParams.z, invClaritySpan = clarityParams.w
        // Early-break as soon as the sight line hits the bed (best >= 0.999), reaches reachLimit
        // once, or crosses 2.8*cl where withinClarity == 0, skipping redundant bedMap fetches and atan2/sqrt.
        Loop(8, () => {
          If(best.greaterThan(0.999).or(done.greaterThan(0.5)), () => { Break() })
          const s = min(u, reachLimit).toVar()
          If(s.greaterThanEqual(clarityParams.y), () => { Break() })
          If(u.greaterThanEqual(reachLimit), () => { done.assign(1) })
          const px = ex.add(v.x.mul(s)).toVar(), pyR = ey.add(v.y.mul(s)).add(R).toVar()
          const rho = vec2(px, pyR).length(), t = px.atan(pyR)
          const ground = camXZ.add(dirR.mul(t))
          const hit = hermite(bedAt(ground).sub(rho.sub(R)), 0, 1 / SIGHT_LINE_MARGIN)
          // Far shores across open water exceed water clarity, so they cannot clear foreground opacity.
          const withinClarity = invHermite(s, clarity12, invClaritySpan)
          const cand = hit.mul(withinClarity).toVar()
          If(cand.greaterThan(best), () => { best.assign(cand) })
          u.mulAssign(2)
        })
      })
      out.assign(best)
    })
    return out
  })(surfaceY, depth, baseOpacity, grazing)
}

/** Above the surface, use the same air as land. The refraction path applies it to the final
 * composite. Below the surface, keep the underwater medium and the existing lens transition. */
export function configureWaterFog(material: THREE.NodeMaterial): void {
  type FogSetup = (this: unknown, builder: { fogNode: unknown }, output: THREE.Node) => THREE.Node
  const target = material as unknown as { setupFog: FogSetup }
  const base = Object.getPrototypeOf(material).setupFog as FogSetup
  target.setupFog = function waterFog(builder, output) {
    if (!builder.fogNode) return base.call(this, builder, output)
    const layers = fogLayersOf(airFogOf(builder.fogNode))
    if (!layers?.airAt) return base.call(this, builder, output)
    const underwater = waterFogComposerOf(builder.fogNode)
    return Fn(() => {
      const plain = output as THREE.Node<'vec4'>
      const result = vec4(plain).toVar()
      If(faceDirection.greaterThan(0), () => {
        If(waterSceneCopy.lessThan(0.5), () => {
          result.rgb.assign(applyAir(plain.rgb, airTo(builder.fogNode)))
        })
      }).Else(() => {
        if (underwater && layers?.evalInScope) {
          result.assign(underwater(plain, seen => applyAir(seen, airTo(builder.fogNode)), layers.evalInScope))
        } else {
          result.assign(base.call(this, builder, output) as THREE.Node<'vec4'>)
        }
      })
      return result
    })()
  }
}

/**
 * Visibility weight for a double-sided, depthWrite-off water sheet (#702, #1348).
 * By the Intermediate Value Theorem on a single-valued wave heightfield, air rays only meet
 * front-facing (`faceSign > 0`) wave tops first and water rays only meet back-facing (`faceSign < 0`)
 * undersides first; `inWater` is the per-pixel near-plane medium in `[0, 1]`.
 * The underside stays hidden across the air side of the waterline feather (`inWater <= 0.5`) so
 * grazing back faces never paint a pale strip or bright dashes over the air-side waves.
 */
export function waterFaceVisibility(faceSign: 1 | -1, inWater: number): number {
  const w = Math.max(0, Math.min(1, inWater))
  return faceSign > 0 ? 1 - w : undersideVisibilityCpu(w)
}

export function configureWaterBlending(material: THREE.MeshStandardNodeMaterial | THREE.MeshBasicNodeMaterial): void {
  material.transparent = true
  material.depthWrite = false
  // These surfaces are single sheets; drawing both faces twice darkens the water needlessly.
  material.forceSinglePass = true
}

const chopLostBaseVec = new THREE.Vector2()
/** Precomputed 0.5 * sum((steepness_i * weight_i)^2) for chop (x) and ripple (y) bands on CPU. */
const chopLostBase = uniform(chopLostBaseVec).setGroup(renderGroup).onRenderUpdate(() => {
  const weights = currentSeaDetailSnapshot().weights
  let cSum = 0, rSum = 0
  for (let i = 0; i < CHOP.length; i++) {
    const sw = CHOP[i][2] * weights[i]
    const v = 0.5 * sw * sw
    if (CHOP[i][0] < RIPPLE_LENGTH) rSum += v
    else cSum += v
  }
  return chopLostBaseVec.set(cSum, rSum)
})

const chopCovLongVec = new THREE.Vector4()
const chopCovFineVec = new THREE.Vector4()
/** Precomputed wind-frame 2x2 slope covariance (wAA, wRR, wAR, trace) for long chop and fine ripples (#1431). */
const chopCovLong = uniform(chopCovLongVec).setGroup(renderGroup).onRenderUpdate(() => {
  const weights = currentSeaDetailSnapshot().weights
  let aa = 0, rr = 0, ar = 0, tr = 0
  for (let i = 0; i < CHOP.length; i++) {
    if (CHOP[i][0] < RIPPLE_LENGTH) continue
    const sw = CHOP[i][2] * weights[i]
    const v = 0.5 * sw * sw
    const c = Math.cos(CHOP[i][1]), s = Math.sin(CHOP[i][1])
    aa += v * c * c; rr += v * s * s; ar += v * c * s; tr += v
  }
  return chopCovLongVec.set(aa, rr, ar, tr)
})
const chopCovFine = uniform(chopCovFineVec).setGroup(renderGroup).onRenderUpdate(() => {
  const weights = currentSeaDetailSnapshot().weights
  let aa = 0, rr = 0, ar = 0, tr = 0
  for (let i = 0; i < CHOP.length; i++) {
    if (CHOP[i][0] >= RIPPLE_LENGTH) continue
    const sw = CHOP[i][2] * weights[i]
    const v = 0.5 * sw * sw
    const c = Math.cos(CHOP[i][1]), s = Math.sin(CHOP[i][1])
    aa += v * c * c; rr += v * s * s; ar += v * c * s; tr += v
  }
  return chopCovFineVec.set(aa, rr, ar, tr)
})

/** Share of a cloud shadow's shade the water's body colour takes (its sun glint takes all of it). */
export const WATER_BODY_SUN = 0.5

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/**
 * Pure FP32 Ashima 3D Simplex noise in [-1, 1] for fragment-only visual water shading
 * (far-sea breakup, chop warp, foam breakup/lace, river rapids, sun sparkle).
 * Eliminates the 10-function MaterialX integer Perlin hash tree (224 u32 bit-ops per sample)
 * from the water fragment shader, cutting both Dawn/PowerVR compile time and per-pixel ALU.
 */
const mod289v3 = (x: N) => x.sub(floor(x.mul(1 / 289)).mul(289))
const permute4Fn = Fn(([x]: [N]) => {
  const t = x.mul(34).add(10).mul(x).toVar() as N
  return t.sub(floor(t.mul(1 / 289)).mul(289))
}, { x: 'vec4', return: 'vec4' })
const waterNoise3DFp32 = Fn(([v]: [N]) => {
  const i = floor(v.add(dot(v, vec3(1 / 3, 1 / 3, 1 / 3)))).toVar() as N
  const x0 = v.sub(i).add(dot(i, vec3(1 / 6, 1 / 6, 1 / 6))).toVar() as N
  const g = step(x0.yzx, x0.xyz).toVar() as N
  const l = vec3(1, 1, 1).sub(g).toVar() as N
  const i1 = min(g, l.zxy).toVar() as N
  const i2 = max(g, l.zxy).toVar() as N
  const x1 = x0.sub(i1).add(1 / 6).toVar() as N
  const x2 = x0.sub(i2).add(1 / 3).toVar() as N
  const x3 = x0.sub(0.5).toVar() as N
  const im = mod289v3(i).toVar() as N
  const p = permute4Fn(permute4Fn(permute4Fn(vec4(0, i1.z, i2.z, 1).add(im.z)).add(im.y).add(vec4(0, i1.y, i2.y, 1))).add(im.x).add(vec4(0, i1.x, i2.x, 1))).toVar() as N
  const n7 = 1 / 7
  const nsX = n7 * 2
  const nsY = n7 * 0.5 - 1
  const j = p.sub(floor(p.mul(n7 * n7)).mul(49)).toVar() as N
  const x_ = floor(j.mul(n7)).toVar() as N
  const y_ = floor(j.sub(x_.mul(7))).toVar() as N
  const x = x_.mul(nsX).add(nsY).toVar() as N
  const y = y_.mul(nsX).add(nsY).toVar() as N
  const h = vec4(1, 1, 1, 1).sub(abs(x)).sub(abs(y)).toVar() as N
  const b0 = vec4(x.xy, y.xy).toVar() as N
  const b1 = vec4(x.zw, y.zw).toVar() as N
  const s0 = floor(b0).mul(2).add(1).toVar() as N
  const s1 = floor(b1).mul(2).add(1).toVar() as N
  const sh = step(h, vec4(0, 0, 0, 0)).negate().toVar() as N
  const a0 = b0.xzyw.add(s0.xzyw.mul(sh.xxyy)).toVar() as N
  const a1 = b1.xzyw.add(s1.xzyw.mul(sh.zzww)).toVar() as N
  const p0 = vec3(a0.xy, h.x).toVar() as N
  const p1g = vec3(a0.zw, h.y).toVar() as N
  const p2g = vec3(a1.xy, h.z).toVar() as N
  const p3g = vec3(a1.zw, h.w).toVar() as N
  const norm = float(1.79284291400159).sub(
    vec4(dot(p0, p0), dot(p1g, p1g), dot(p2g, p2g), dot(p3g, p3g)).mul(0.85373472095314),
  ).toVar() as N
  const m = max(
    vec4(0.6, 0.6, 0.6, 0.6).sub(vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3))),
    vec4(0, 0, 0, 0),
  ).toVar() as N
  const m2 = m.mul(m).toVar() as N
  const d = (vec4 as N)(
    dot(p0, x0).mul(norm.x),
    dot(p1g, x1).mul(norm.y),
    dot(p2g, x2).mul(norm.z),
    dot(p3g, x3).mul(norm.w),
  )
  return dot(m2.mul(m2), d).mul(42)
}, { v: 'vec3', return: 'float' })
const waterNoise3DFn = (v: N): THREE.Node<'float'> => fastSimplex3(v, waterNoise3DFp32 as N)

/** Pure typed WGSL helper for one chop/ripple wave slot inside the 4-wave fragment loops. */
const chopSlotFn = Fn(([along, across, k, cOff, sOff, phase, slope, keep, warp]: [N, N, N, N, N, N, N, N, N]) => {
  const lost = slope.mul(slope).mul(0.5).mul(float(1).sub(keep.mul(keep)))
  const ca = float(0).toVar() as N
  const cr = float(0).toVar() as N
  If(keep.greaterThan(0.001), () => {
    const arg = along.mul(k.mul(cOff)).add(across.mul(k.mul(sOff))).add(phase).add(warp)
    const c = cos(arg).mul(slope).mul(keep).toVar() as N
    ca.assign(c.mul(cOff))
    cr.assign(c.mul(sOff))
  })
  return vec3(ca, cr, lost)
}, {
  along: 'float', across: 'float', k: 'float', cOff: 'float', sOff: 'float',
  phase: 'float', slope: 'float', keep: 'float', warp: 'float', return: 'vec3',
})

const chopSlotF16 = wgslFn(compact(`
fn chopSlotF16(along : f32, across : f32, k : f32, cOff : f32, sOff : f32, phase : f32, slope : f32, keep : f32, warp : f32) -> vec3<f32> {
  let sl = f16(slope);
  let kp = f16(keep);
  let lost = sl * sl * 0.5h * (1.0h - kp * kp);
  if (kp <= 0.001h) { return vec3<f32>(0.0, 0.0, f32(lost)); }
  let arg = along * (k * cOff) + across * (k * sOff) + phase + warp;
  let c = f16(cos(arg)) * sl * kp;
  return vec3<f32>(f32(c * f16(cOff)), f32(c * f16(sOff)), f32(lost));
}
`))

const callChopSlot = (along: N, across: N, k: N, cOff: N, sOff: N, phase: N, slope: N, keep: N, warp: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return chopSlotF16({ along, across, k, cOff, sOff, phase, slope, keep, warp })
  }
  return chopSlotFn(along, across, k, cOff, sOff, phase, slope, keep, warp)
})()

// Phone waves have no phase warp and always attenuate the crest with the slope.
// Omit the four constant arguments and their arithmetic from the phone program.
const makeSwellSlotF16 = (mobile: boolean) => wgslFn(compact(`
fn swellSlotF16(
  px : f32, pz : f32, u : vec4<f32>, wMeta : vec4<f32>,${mobile ? '' : ' sw : vec2<f32>,'}
  shadeDistFade : f32, fpGone : f32, invFpSpan : f32,
  swellKeep : f32,${mobile ? '' : ' breakOn : f32, pushLo : f32, pushMid : f32,'} aboveWater : f32
) -> vec4<f32> {
  if (wMeta.x <= 0.0001 && u.w <= 0.0001) { return vec4<f32>(0.0); }
  let uw = f16(u.w);
  let a = uw + (f16(wMeta.x) - uw) * f16(shadeDistFade);
  let k = f16(wMeta.y);
  let t = clamp(f16((wMeta.z - fpGone) * invFpSpan), 0.0h, 1.0h);
  let w = t * t * (3.0h - t * 2.0h);
  let wk = w * f16(swellKeep);
  let ak = a * k;
  let dl = ak * ak * 0.5h * (1.0h - wk * wk);
  let needCos = wk > 0.0001h;
  let crestKeep = ${mobile ? 'wk' : 'mix(1.0h, wk, f16(breakOn))'};
  let needSin = aboveWater > 0.5 && uw > 0.0001h && crestKeep > 0.0001h;
  var sxW : f16 = 0.0h;
  var szW : f16 = 0.0h;
  var csW : f16 = 0.0h;
  if (needCos || needSin) {
    ${mobile ? '' : 'let pp = pushLo * sw.x + pushMid * sw.y;'}
    let arg = u.x * px + u.y * pz + u.z${mobile ? '' : ' + pp'};
    if (needCos) {
      let c = f16(cos(arg)) * a * wk;
      sxW = c * f16(u.x);
      szW = c * f16(u.y);
    }
    if (needSin) {
      csW = f16(sin(arg)) * uw * crestKeep;
    }
  }
  return vec4<f32>(f32(sxW), f32(szW), f32(csW), f32(dl));
}
`))

const swellSlotF16 = makeSwellSlotF16(false)
const mobileSwellSlotF16 = makeSwellSlotF16(true)

const waterSunPathCoreF16 = wgslFn(`
fn waterSunPathCoreF16(
  hRaw : vec3<f32>, invH : f32, vhSq : f32, crossNum : f32, crossWidth : f32,
  upNormal : vec3<f32>, dist : f32, gWave1 : f32, gWave2 : f32,
  grazingHere : f32, foam : f32, depthMask : f32, glitter : f32,
  sunPathStrength : f32, sunPathParams : vec4<f32>, sunLightCol : vec3<f32>,
  dayAt : f32, landLit : f32, waterCloudLit : f32
) -> vec3<f32> {
  let H = vec3<f16>(hRaw * invH);
  var facetNormal = vec3<f16>(upNormal);
  if (dist < 950.0) {
    var glintFade : f16 = 1.0h;
    if (dist > 220.0) { glintFade = 1.0h - smoothstep(220.0h, 950.0h, f16(dist)); }
    let w1 = f16(gWave1);
    let w2 = f16(gWave2);
    let pert = vec3<f16>((w1 * 0.08h + w2 * 0.05h) * glintFade, 0.0h, (w2 * 0.08h - w1 * 0.05h) * glintFade);
    facetNormal = normalize(facetNormal + pert);
  }
  let hDotN = max(dot(H, facetNormal), 0.0h);
  if (hDotN <= 0.001h) { return vec3<f32>(0.0); }
  let crossLobe = 1.0h - smoothstep(0.0h, 1.0h, f16(crossNum * invH * inverseSqrt(vhSq) / crossWidth));
  let alongLobe = f16(pow(f32(hDotN), sunPathParams.y));
  let sparkleNoise = clamp((f16(gWave1) + f16(gWave2)) * 0.25h + 0.5h, 0.0h, 1.0h);
  let sp2 = sparkleNoise * sparkleNoise;
  let sparkle = sp2 * sp2 * sp2 * 2.8h + 0.32h;
  let fr1 = 1.0h - min(abs(f16(grazingHere)), 1.0h);
  let fr2 = fr1 * fr1;
  let fresnelAbove = fr2 * fr2 * fr1 * 0.98h + 0.02h;
  let foamMask = max(1.0h - f16(foam) * 0.85h, 0.0h);
  let spScalar = crossLobe * alongLobe * sparkle * fresnelAbove * foamMask * f16(depthMask) * f16(glitter) * f16(sunPathStrength) * f16(sunPathParams.x);
  let gain = min(spScalar * f16(sunPathParams.z), 3.5h) * f16(sunPathParams.w) * f16(dayAt) * f16(landLit * landLit) * f16(waterCloudLit);
  return vec3<f32>(vec3<f16>(sunLightCol) * gain);
}
`)

const waterCrestLightF16 = wgslFn(`
fn waterCrestLightF16(
  toCam : vec3<f32>, invDist : f32, sunDir : vec3<f32>, upNormal : vec3<f32>,
  crestN : f32, sunLowShare : f32, shallowCol : vec3<f32>, sunLightCol : vec3<f32>,
  dayAt : f32, landLit : f32, waterCloudLit : f32, foam : f32
) -> vec3<f32> {
  let viewDir = vec3<f16>(toCam * invDist);
  let bend = normalize(vec3<f16>(sunDir) + vec3<f16>(upNormal) * ${ SSS_NORMAL_BEND.toFixed(4) }h);
  let against = max(dot(viewDir, -bend), 0.0h);
  if (against <= 0.2h) { return vec3<f32>(0.0); }
  let a2 = against * against;
  let thin = smoothstep(${ SSS_CREST[0].toFixed(4) }h, ${ SSS_CREST[1].toFixed(4) }h, f16(crestN));
  let gain = a2 * a2 * thin * f16(sunLowShare) * ${ SSS_GAIN.toFixed(4) }h * f16(dayAt) * f16(landLit) * f16(waterCloudLit) * max(1.0h - f16(foam) * 0.85h, 0.0h);
  return vec3<f32>(vec3<f16>(shallowCol) * vec3<f16>(sunLightCol) * gain);
}
`)

const FOAM_LIN = new THREE.Color(FOAM)
// The f32 paths share the same channel loss as waterBodyLiftedF16. Skip the
// three powers in deep water, where only the deep colour can survive.
function waterBodyColour(grade: Sum, shallowColour: Sum, deepColour: Sum, bodyRates: Sum, opticalOn: Sum) {
  return Fn(() => {
    const out = vec3(deepColour).toVar()
    const g = grade.toVar()
    If(g.lessThan(0.9999), () => {
      If(opticalOn.greaterThan(0.5), () => {
        const rem = float(1).sub(g).clamp().toVar()
        const keep = pow(vec3(rem), bodyRates)
        out.assign(deepColour.add(shallowColour.sub(deepColour).mul(keep)))
      }).Else(() => {
        out.assign(mix(shallowColour, deepColour, g))
      })
    })
    return out
  })()
}

const waterBodyLiftedF16 = wgslFn(compact(`
fn waterBodyLiftedF16(
  path : f32, opticalOn : f32,
  shallowCol : vec3<f32>, deepCol : vec3<f32>, bodyRates : vec3<f32>,
  crestN : f32, visual : f32, scatter : f32, foam : f32
) -> vec3<f32> {
  let p = f16(min(path, 60.0));
  let t1 = clamp((p - 1.5h) * ${(1 / 7.5).toFixed(6)}h, 0.0h, 1.0h);
  let h1 = t1 * t1 * (3.0h - t1 * 2.0h);
  let t2 = clamp((p - 9.0h) * ${(1 / 21).toFixed(6)}h, 0.0h, 1.0h);
  let h2 = t2 * t2 * (3.0h - t2 * 2.0h);
  let grade = h1 * ${LAGOON_BAND.toFixed(4)}h + h2 * ${(1 - LAGOON_BAND).toFixed(4)}h;
  let sh = vec3<f16>(shallowCol);
  let dp = vec3<f16>(deepCol);
  var body = dp;
  if (grade < 0.999h) {
    if (opticalOn > 0.5) {
      let rem = clamp(1.0h - grade, 0.0h, 1.0h);
      let keep = vec3<f16>(pow(vec3<f32>(f32(rem)), bodyRates));
      body = dp + (sh - dp) * keep;
    } else {
      body = mix(sh, dp, grade);
    }
  }
  let tc = clamp((f16(crestN) - 0.2h) * 1.25h, 0.0h, 1.0h);
  let hc = tc * tc * (3.0h - tc * 2.0h);
  let lifted = mix(body, sh * 1.15h, hc * 0.25h * min(f16(visual), 1.5h)) * f16(scatter);
  let foamCol = vec3<f16>(${FOAM_LIN.r.toFixed(5)}h, ${FOAM_LIN.g.toFixed(5)}h, ${FOAM_LIN.b.toFixed(5)}h);
  return vec3<f32>(mix(lifted, foamCol, f16(foam) * 0.9h));
}
`))

const waterRoughnessF16 = wgslFn(`
fn waterRoughnessF16(
  nx : vec3<f32>, ny : vec3<f32>, wLo : f32, farBreak : f32,
  seaWindStrength : f32, patchiness : f32, foam : f32, rx : f32, lost : f32
) -> f32 {
  let nxh = vec3<f16>(nx);
  let nyh = vec3<f16>(ny);
  let kernel = min((dot(nxh, nxh) + dot(nyh, nyh)) * ${(SPECULAR_AA_VARIANCE * 2).toFixed(4)}h, ${SPECULAR_AA_MAX.toFixed(4)}h);
  let slick = f16(wLo) * min(f16(farBreak), 1.0h) * f16(seaWindStrength) * f16(patchiness) * ${SLICK_ROUGHNESS.toFixed(4)}h;
  let base = max(0.05h + f16(foam) * 0.6h + abs(f16(rx)) * 0.03h + slick, 0.02h);
  let a0 = f32(base) * f32(base);
  return min(sqrt(sqrt(a0 * a0 + lost + f32(kernel))), 1.0);
}
`)

/**
 * `calmLake` (#762): with `alpineAscentLake`, the full calm-lake look (canopy bed, traced shore,
 * gravel, calm optics) on a surface drawn at its own height ('river'), for a landlocked world's
 * inland lakes; the sea's lake variant draws only at sea level. Off: as before.
 *
 * `still` (#892): a surface that never carries swell or surf, such as the water in a lead in the
 * sea ice. The swell and surf blocks are left out of the graph at build time, not just switched
 * off by their uniforms, so their five uniform arrays are never bound: a lead's water binds five
 * fewer uniform buffers per stage than the sea (WebGPU allows 12). Chop, ripples and every optic
 * stay. Off (every other caller): the graph is exactly as before.
 *
 * `sunk` (#1019): metres down to ice that lies in the water over the bed, for a phone, whose water
 * sees only the bed. A desktop's water sees whatever is behind it and never asks.
 *
 * `least` (#1019): metres of water that a marked receiver (refraction.ts SurfaceOptics.marked) is taken to lie under at
 * the least, seen from above where the frame copy is read. A lead's water passes its shelf's (seaIce.ts leadLipDepth).
 */
export function createWaterSurface(variant: WaterMode, alpineAscentLake = false, calmLake = false, still = false, sunk?: SunkIce, least?: THREE.Node<'float'>): WaterSurface {
  if (resolvedQualityProfile() === 'mobile') {
    return createMobileSeaSurface(variant, {
      hermite, invHermite, waterPath, sightPath, callWaterOpacity, waterNoise3DFn,
      callChopSlot, swellSlotF16: mobileSwellSlotF16, waterBodyLiftedF16, waterBodyColour,
      chopLostBase, configureWaterBlending, filteredRoughness,
    }, alpineAscentLake, calmLake, still, sunk)
  }
  // Keep separate bindings but identical shader text for the sea and its rivers.
  // The uniform below limits the song to the ocean.
  const mode = variant === 'singing-sea' ? 'sea' : variant === 'singing-river' ? 'river' : variant
  const leanOn = !flashSwitches.waterLean0
  // The level, waves and shoaling are one body's, the same for every mesh and pass that draws
  // it, and update() writes them once a frame. In the shared render group they are uploaded once
  // per pass; in the default per-object group every water mesh re-uploaded its own copy of the
  // moving wave phases in every pass.
  const level = uniform(0).setGroup(renderGroup)
  // Wave i: (kx, kz, phase, geometric amplitude) and precomputed (shadeAmp, k, 2*PI / max(k, 1e-4), 0).
  // Packed in two uniformArrays so vertex and fragment use compact 10-iteration loops instead of
  // 40 render-struct uniforms and 10x unrolled code blocks.
  const waveVecs = Array.from({ length: WAVE_COUNT }, () => new THREE.Vector4())
  const waveMetaVecs = Array.from({ length: WAVE_COUNT }, () => new THREE.Vector4(0, 0, Math.PI * 2 / 1e-4, 0))
  const waveArr = (uniformArray(waveVecs, 'vec4') as N).setGroup(renderGroup)
  const waveMetaArr = (uniformArray(waveMetaVecs, 'vec4') as N).setGroup(renderGroup)
  const anySwell = uniform(0).setGroup(renderGroup)
  const surfActive = uniform(0).setGroup(renderGroup)
  const surfWorld = uniform(new THREE.Vector4(2048, 1 / 2048, 3.0, 1 / 4.5)).setGroup(renderGroup)
  const surfGeomVecs = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4())
  const surfDirVecs = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4(1, 0, 0, 1))
  const surfPhaseVecs = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4())
  const surfGeomArr = (uniformArray(surfGeomVecs, 'vec4') as N).setGroup(renderGroup)
  const surfDirArr = (uniformArray(surfDirVecs, 'vec4') as N).setGroup(renderGroup)
  const surfPhaseArr = (uniformArray(surfPhaseVecs, 'vec4') as N).setGroup(renderGroup)
  /** Depth over which waves grow from nothing to full: a tenth of the dominant wavelength. */
  const shoalDepth = uniform(6).setGroup(renderGroup)
  const invShoalDepth = uniform(1 / 6).setGroup(renderGroup)
  const shoalFloor = uniform(0).setGroup(renderGroup)
  const invShoalLip = uniform(1000).setGroup(renderGroup)
  /** The shader's twin of `shoal()`. */
  const shoalNode = (d: THREE.Node<'float'>) => {
    const dv = d.toVar()
    return hermite(dv, 0, invShoalLip).mul(shoalFloor.add(float(1).sub(shoalFloor).mul(hermite(dv, 0, invShoalDepth))))
  }
  let source: WaveSource | null = null
  /** Total geometric amplitude, for normalising crest height. */
  const ampTotal = uniform(0).setGroup(renderGroup)
  const invAmpTotal = uniform(1000).setGroup(renderGroup)

  const shallowColour = uniform(new THREE.Color(SHALLOW))
  const deepColour = uniform(new THREE.Color(DEEP))
  // Pack the per-material mode flags so Ocean and Inland water can use the same shader code.
  const waterModeU = uniform(new THREE.Vector4(mode === 'sea' ? 1 : 0, mode === 'river' ? 1 : 0, mode !== 'river' ? 1 : 0, mode === 'sea' ? 1 : 0.45))
  const uIsSea = waterModeU.x.greaterThan(0.5)
  const uIsRiver = waterModeU.y.greaterThan(0.5)
  const uBreaks = waterModeU.z
  const uStillScale = waterModeU.w
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.08, metalness: 0, side: THREE.DoubleSide })
  waterSurfaceMaterials.add(material)
  configureWaterBlending(material)
  const p = positionWorld
  const bedMap = texture(NO_BED)
  const glacialGravel = alpineAscentLake && (mode === 'sea' || calmLake) ? uniform(0).setGroup(renderGroup) : null
  const canopyBed = glacialGravel ? createCanopyBed((texture, glacial) => {
    bedMap.value = texture
    glacialGravel.value = Number(glacial)
  }) : null
  if (canopyBed) material.addEventListener('dispose', canopyBed.dispose)
  // Keep the apron and river on one shader. Only the sea supplies a level to simulate.
  const localFoam = mode !== 'still' && !still ? createShoreFoam(mode === 'sea' ? level : null) : null
  let foamInGraph = !!localFoam && qualityLevel.value >= 3
  if (localFoam) material.addEventListener('dispose', localFoam.dispose)
  /** (1 / tile size, half a texel, height the texture is relative to, texture width in texels). */
  const bedFrame = uniform(new THREE.Vector4(1 / 2048, 0, 0, 5e6))
  // A river's confluence weights, per vertex (falls.ts confluenceLine; 0 and 1 along a free
  // river, so an unseated river is drawn exactly as before): `settle` is how far the ribbon has
  // become the still water it meets, `thin` fades an end that lies on that water to nothing.
  // Both 'sea' (clipmap.ts) and 'river' carry these 6 attributes so they compile ONE identical
  // vertex+fragment GPURenderPipeline; 'still' (lab-only plain meshes) uses constant defaults.
  const hasRiverAttrs = mode !== 'still'
  const confluence = hasRiverAttrs ? attribute<'vec2'>('confluence', 'vec2') : null
  const vertSettle: THREE.Node<'float'> = confluence ? confluence.x : float(0)
  const vertChurn: THREE.Node<'float'> = hasRiverAttrs ? attribute<'float'>('churn', 'float') : float(0)
  const vWaterRiverA = (hasRiverAttrs
    ? vec4(attribute<'float'>('flowSpeed', 'float'), attribute<'float'>('slope', 'float'), confluence!.x, confluence!.y)
    : vec4(0, 0, 1, 1)).toVarying('vWaterRiverA')
  const vWaterRiverB = (hasRiverAttrs
    ? vec4(vertChurn, attribute<'float'>('edge', 'float'), uv().x, uv().y)
    : vec4(0, 0, 0, 0)).toVarying('vWaterRiverB')
  const vWaterSurfY = (hasRiverAttrs ? select(uIsSea, level, positionGeometry.y) : positionGeometry.y.add(level.mul(0))).toVarying('vWaterSurfY')
  const flowSpeed = vWaterRiverA.x
  const steep = vWaterRiverA.y
  const settle = vWaterRiverA.z
  const thinAttr = vWaterRiverA.w
  const churn = vWaterRiverB.x
  const edge = vWaterRiverB.y
  const riverUv = vWaterRiverB.zw
  // Refraction reconstructs the receiver, but still blends the result over the lake
  // with coverage alpha. Let the confluence thin that second draw on every backend.
  const thin: THREE.Node<'float'> = select(uIsRiver, thinAttr, float(1))

  const shoreFade = uniform(waterShoreFade.value).setGroup(renderGroup).onRenderUpdate(() => waterShoreFade.value)
  const invShoreFade = uniform(1 / Math.max(1e-3, waterShoreFade.value)).setGroup(renderGroup).onRenderUpdate(() => 1 / Math.max(1e-3, waterShoreFade.value))
  const shoreOffset = uniform(waterShoreFoamOffset.value).setGroup(renderGroup).onRenderUpdate(() => waterShoreFoamOffset.value)
  const invShoreRoll = uniform(1 / Math.max(1e-3, waterShoreFoamOffset.value + 0.2)).setGroup(renderGroup).onRenderUpdate(() => 1 / Math.max(1e-3, waterShoreFoamOffset.value + 0.2))
  const shoreWidth = uniform(waterShoreFoamWidth.value).setGroup(renderGroup).onRenderUpdate(() => waterShoreFoamWidth.value)
  const invShoreHalf = uniform(2 / Math.max(1e-3, waterShoreFoamWidth.value)).setGroup(renderGroup).onRenderUpdate(() => 2 / Math.max(1e-3, waterShoreFoamWidth.value))
  const shoreFoam = uniform(waterShoreFoam.value).setGroup(renderGroup).onRenderUpdate(() => waterShoreFoam.value)

  // Water depth at rest, per pixel, from the height field itself.
  const surfaceY = vWaterSurfY
  const bedAt = (xz: THREE.Node<'vec2'>) => bedMap.sample(xz.mul(bedFrame.x).add(bedFrame.y.add(0.5))).level(float(0)).r.add(bedFrame.z)
  // Filtered by hand: the four texels round the pixel, each read at its centre, blended in full
  // precision along the same anti-diagonal triangle split the terrain mesh and collider use so
  // shallow shorelines never slice along bilinear-vs-triangle seams.
  // Precomputed on CPU in bedFrame.w (avoids per-vertex & per-fragment 0.5 / max(bedFrame.y, 1e-7)).
  const bedTexels = bedFrame.w
  // Vertex-only height uses 3 texel fetches (the active triangle's vertices) and skips slope ALU.
  const sampleBedHeight = (xz: THREE.Node<'vec2'>) => Fn(([pos]: [any]) => {
    const bedCell = pos.mul(bedFrame.x).add(0.5).mul(bedTexels).toVar()
    const bedBase = bedCell.floor().toVar(), bedFrac = bedCell.sub(bedBase).toVar()
    const invTexels = bedFrame.y.mul(2).toVar()
    const tex = (dx: number, dz: number) => bedMap.sample(bedBase.add(vec2(dx + 0.5, dz + 0.5)).mul(invTexels)).level(float(0)).r
    const c10 = tex(1, 0).toVar(), c01 = tex(0, 1).toVar()
    const h = float(0).toVar()
    If(bedFrac.x.add(bedFrac.y).lessThanEqual(1), () => {
      const c00 = tex(0, 0).toVar()
      h.assign(c00.add(bedFrac.x.mul(c10.sub(c00))).add(bedFrac.y.mul(c01.sub(c00))))
    }).Else(() => {
      const c11 = tex(1, 1).toVar()
      h.assign(c11.add(float(1).sub(bedFrac.x).mul(c01.sub(c11))).add(float(1).sub(bedFrac.y).mul(c10.sub(c11))))
    })
    return h.add(bedFrame.z)
  })(xz)
  // Fragment bed sample: 1 hardware-bilinear fetch on deep open water (depth > shallowGuard),
  // reserving the exact anti-diagonal triangle-split + slope for shorelines and shoals.
  // Precompute shallowGuard once per render pass on CPU instead of per fragment.
  const shallowGuard = uniform(12).setGroup(renderGroup).onRenderUpdate(
    () => Math.max(shoalDepth.value, waterShoreFoamOffset.value + waterShoreFoamWidth.value * 1.5 + 6) + 6,
  )
  const bed = Fn(() => {
    const xz = vec2(p.x, p.z).toVar()
    const coarse = bedAt(xz).toVar()
    const outH = float(coarse).toVar()
    const outS = float(1).toVar()
    If(surfaceY.sub(coarse).lessThan(shallowGuard), () => {
      const bedCell = xz.mul(bedFrame.x).add(0.5).mul(bedTexels).toVar()
      const bedBase = bedCell.floor().toVar(), bedFrac = bedCell.sub(bedBase).toVar()
      const invTexels = bedFrame.y.mul(2).toVar()
      const tex = (dx: number, dz: number) => bedMap.sample(bedBase.add(vec2(dx + 0.5, dz + 0.5)).mul(invTexels)).level(float(0)).r
      const c10 = tex(1, 0).toVar(), c01 = tex(0, 1).toVar()
      // Above-water faces need bed slope (all 4 corners); underwater underside skips slope and the 4th corner tap.
      If(faceDirection.greaterThan(0), () => {
        const c00 = tex(0, 0).toVar(), c11 = tex(1, 1).toVar()
        const tri1 = c00.add(bedFrac.x.mul(c10.sub(c00))).add(bedFrac.y.mul(c01.sub(c00)))
        const tri2 = c11.add(float(1).sub(bedFrac.x).mul(c01.sub(c11))).add(float(1).sub(bedFrac.y).mul(c10.sub(c11)))
        outH.assign(select(bedFrac.x.add(bedFrac.y).lessThanEqual(1), tri1, tri2).add(bedFrame.z))
        const cellSlope = vec2(mix(c10.sub(c00), c11.sub(c01), bedFrac.y), mix(c01.sub(c00), c11.sub(c10), bedFrac.x)).length().mul(bedTexels.mul(bedFrame.x)).toVar()
        outS.assign(cellSlope)
        const shallowDepth = surfaceY.sub(outH).toVar()
        // Smooth central-difference bed slope for shallow above-water shores so toShore stays continuous across terrain grid lines (#1683).
        If(shallowDepth.lessThan(4), () => {
          const uv0 = xz.mul(bedFrame.x).add(bedFrame.y.add(0.5)).toVar()
          const hxP = bedMap.sample(uv0.add(vec2(invTexels, 0))).level(float(0)).r
          const hxM = bedMap.sample(uv0.sub(vec2(invTexels, 0))).level(float(0)).r
          const hzP = bedMap.sample(uv0.add(vec2(0, invTexels))).level(float(0)).r
          const hzM = bedMap.sample(uv0.sub(vec2(0, invTexels))).level(float(0)).r
          const smoothSlope = vec2(hxP.sub(hxM), hzP.sub(hzM)).length().mul(bedTexels.mul(bedFrame.x).mul(0.5))
          outS.assign(mix(smoothSlope, cellSlope, smoothstep(float(3), float(4), shallowDepth)))
        })
      }).Else(() => {
        If(bedFrac.x.add(bedFrac.y).lessThanEqual(1), () => {
          const c00 = tex(0, 0).toVar()
          outH.assign(c00.add(bedFrac.x.mul(c10.sub(c00))).add(bedFrac.y.mul(c01.sub(c00))).add(bedFrame.z))
        }).Else(() => {
          const c11 = tex(1, 1).toVar()
          outH.assign(c11.add(float(1).sub(bedFrac.x).mul(c01.sub(c11))).add(float(1).sub(bedFrac.y).mul(c10.sub(c11))).add(bedFrame.z))
        })
      })
    })
    return vec2(outH, outS)
  })().toVar()
  const bedHeight = bed.x
  const depth = surfaceY.sub(bedHeight).toVar()
  /** Rise of the bed per metre across the ground here (texels per metre times rise per texel). */
  const bedSlope = bed.y
  /** Metres from here to the water's edge, the bank taken as a plane at this slope. */
  const toShore = max(depth, 0).div(bedSlope.max(0.01)).toVar()
  const shoalHere = shoalNode(depth).toVar()

  const glitter = uniform(waterGlitter.value).setGroup(renderGroup).onRenderUpdate(() => waterGlitter.value)
  const meniscus = uniform(0).setGroup(renderGroup).onRenderUpdate(() => waterMeniscus.value)
  const rippleStrength = uniform(waterRipple.value).setGroup(renderGroup).onRenderUpdate(() => waterRipple.value)
  const altBreakup = uniform(waterAltitudeBreakup.value).setGroup(renderGroup).onRenderUpdate(() => waterAltitudeBreakup.value)
  const underTirCos = uniform(Math.cos((waterUnderTirAngle.value * Math.PI) / 180)).setGroup(renderGroup).onRenderUpdate(() => Math.cos((waterUnderTirAngle.value * Math.PI) / 180))
  const capParamsVec = new THREE.Vector4(0.68, 1 / 0.26, 0.55, 1 / 0.29)
  const capParams = uniform(capParamsVec).setGroup(renderGroup).onRenderUpdate(() => {
    const w = currentSeaDetailSnapshot().windStrength
    return capParamsVec.set(0.68 - w * 0.16, 1 / (0.26 + w * 0.08), 0.55 - w * 0.22, 1 / (0.29 + w * 0.08))
  })
  const underWindowOpacity = uniform(waterUnderWindowOpacity.value).setGroup(renderGroup).onRenderUpdate(() => waterUnderWindowOpacity.value)
  // The underside's ripples and the least half-width of Snell's window's edge, as a cosine about the critical angle (#785).
  const chopStrength = uniform(waterChop.value).setGroup(renderGroup).onRenderUpdate(() => waterChop.value)
  const underMinEdge = uniform(0).setGroup(renderGroup).onRenderUpdate(() =>
    Math.sin((waterUnderTirAngle.value * Math.PI) / 180) * (waterUnderWindowSoftness.value * Math.PI) / 180)
  const sunDir = uniform(new THREE.Vector3(0.4, 0.5, 0.7).normalize()).setGroup(renderGroup)
  const sunLightCol = uniform(new THREE.Color(1, 1, 1)).setGroup(renderGroup)
  const computeSunPathParams = (dirY: number, col: THREE.Color, out: THREE.Vector4) => {
    const lt = Math.max(0, Math.min(1, (0.55 - dirY) / (0.55 - 0.06)))
    const ls = lt * lt * (3 - 2 * lt)
    const lowSunBoost = 1.0 + (2.4 - 1.0) * ls
    const alongExp = 28 + (9 - 28) * ls
    const at = Math.max(0, Math.min(1, dirY / 0.04))
    const sunAbove = at * at * (3 - 2 * at)
    const sunMax = Math.max(col.r, col.g, col.b, 1e-4)
    return out.set(lowSunBoost * sunAbove * 0.65, alongExp, sunMax, 1 / sunMax)
  }
  const sunPathParams = uniform(computeSunPathParams(sunDir.value.y, sunLightCol.value, new THREE.Vector4())).setGroup(renderGroup)
  const sunPathStrength = uniform(waterSunPath.value).setGroup(renderGroup).onRenderUpdate(() => waterSunPath.value)
  const inlandIce = uniform(new THREE.Vector2(0, 0)).setGroup(renderGroup)
  // Vertex: unified swell and detail displacement for Ocean ('sea') and Inland water ('river').
  // Uniform-branching clipmap vs mesh geometry inside one vertex shader lets Ocean and Inland water
  // share ONE compiled 166 KB GPURenderPipeline instead of compiling two separate PowerVR pipelines.
  if (hasRiverAttrs) {
    const grid = clipmapNodes()
    const spacingVec = new THREE.Vector4(3, 9, 0.5 / 3, 0)
    const spacingParams = uniform(spacingVec).onObjectUpdate(({ object }) => {
      const s = (object?.userData as { spacing?: number } | undefined)?.spacing ?? 3
      return spacingVec.set(s, s * 3, 0.5 / Math.max(s, 1e-5), 0)
    })
    material.positionNode = Fn(() => {
      const w = vec2(0).toVar()
      const cellStep = float(3).toVar()
      const c3 = float(9).toVar()
      const invCell2 = float(0.5 / 3).toVar()
      const baseY = float(0).toVar()
      const basePos = vec3(positionLocal).toVar()
      If(uIsSea, () => {
        w.assign(grid.world)
        cellStep.assign(grid.fadeCell)
        c3.assign(grid.fadeCell.mul(3))
        invCell2.assign(float(0.5).div(grid.fadeCell.max(1e-5)))
        baseY.assign(level)
        basePos.assign(vec3(grid.local.x, 0, grid.local.y))
      }).Else(() => {
        w.assign(modelWorldMatrix.mul(vec4(positionGeometry, 1)).xz)
        cellStep.assign(spacingParams.x)
        c3.assign(spacingParams.y)
        invCell2.assign(spacingParams.z)
        baseY.assign(positionGeometry.y)
      })
      const lift = float(0).toVar()
      const lensVertex = float(0).toVar()
      If(uIsSea, () => {
        useLensSeaVertex(w, grid.cell, (height) => {
          lift.assign(height.sub(baseY))
          lensVertex.assign(1)
        })
      })
      If(lensVertex.lessThan(0.5), () => {
        const bedHere = sampleBedHeight(w)
        const waterDepth = baseY.sub(bedHere).toVar()
        const shoal = shoalNode(waterDepth).toVar()
        If(shoal.greaterThan(0.0001), () => {
          const sum = float(0).toVar()
          if (!still) If(anySwell.greaterThan(0.0001), () => {
            Loop(WAVE_COUNT, ({ i }) => {
              const u = waveArr.element(i).toVar()
              If(u.w.greaterThan(0.0001), () => {
                const len = waveMetaArr.element(i).z
                sum.addAssign(u.w.mul(hermite(len, c3, invCell2)).mul(sin(u.x.mul(w.x).add(u.y.mul(w.y)).add(u.z))))
              })
            })
          })
          const detailScale = mix(mix(float(0.4), float(0.7), vertSettle), float(1), waterModeU.x)
          const rippleScale = mix(vertSettle, float(1), waterModeU.x)
          // Sheltered spring cave pools encode churn = -1 to damp swell lift into glassy calm (#569).
          const calmLift = select(vertChurn.lessThan(-0.5), float(0.08), float(1))
          const baseLift = sum.add(detailHeight(w, cellStep, undefined, c3, invCell2).mul(detailScale)).add(rippleField.rippleLift(w).mul(rippleScale)).mul(shoal).mul(calmLift).toVar()
          const surfLift = float(0).toVar()
          if (!still) If(uIsSea.and(surfActive.greaterThan(0.5)), () => {
            const sShoal = smoothstep(0, 1, waterDepth.sub(surfWorld.z).mul(surfWorld.w)).toVar()
            If(sShoal.greaterThan(0.0001), () => {
              const invTile = surfWorld.y, tile = surfWorld.x
              Loop(MAX_SURF_BREAKS, ({ i }) => {
                const geom = surfGeomArr.element(i).toVar()
                const sPhase = surfPhaseArr.element(i).toVar()
                If(sPhase.z.greaterThan(0.0001), () => {
                  const sDir = surfDirArr.element(i).toVar()
                  const rawDx = w.x.sub(geom.x), rawDz = w.y.sub(geom.y)
                  const dx = rawDx.sub(floor(rawDx.mul(invTile).add(0.5)).mul(tile)).toVar()
                  const dz = rawDz.sub(floor(rawDz.mul(invTile).add(0.5)).mul(tile)).toVar()
                  const along = dx.mul(sDir.x).add(dz.mul(sDir.y)).toVar()
                  const across = dz.mul(sDir.x).sub(dx.mul(sDir.y)).toVar()
                  const r2 = along.mul(along).mul(geom.z).add(across.mul(across).mul(geom.w)).toVar()
                  If(r2.lessThan(1), () => {
                    const tM = float(1).sub(r2).toVar()
                    const mask = tM.mul(tM).mul(float(1).add(r2.mul(2)))
                    const theta = sDir.z.mul(along).add(sPhase.x).toVar()
                    const uEnv = float(0.5).add(float(0.5).mul(sin(sDir.z.mul(SURF_GROUP_K_RATIO).mul(along).add(sPhase.y))))
                    const sEnv = float(0.4).add(float(0.6).mul(uEnv.mul(uEnv)))
                    const wv = sin(theta).sub(sin(theta.mul(2).add(SURF_HARMONIC_ALPHA)).mul(SURF_HARMONIC_R))
                    const surfCellFade = float(1).sub(smoothstep(SURF_CELL_FADE_MIN, SURF_CELL_FADE_MAX, cellStep))
                    surfLift.addAssign(sPhase.z.mul(hermite(sDir.w, c3, invCell2)).mul(surfCellFade).mul(mask).mul(sEnv).mul(wv))
                  })
                })
              })
              surfLift.mulAssign(sShoal)
            })
          })
          lift.assign(baseLift.add(surfLift))
        })
      })
      If(inlandIce.x.greaterThan(0.5).and(uIsSea.not()), () => {
        lift.mulAssign(smoothstep(0, ICE_WAVE_BLEND, inlandIce.y.sub(baseY)))
      })
      If(uIsSea.not(), () => {
        useInlandVertex(w, height => lift.assign(height.sub(baseY)))
      })
      return basePos.add(vec3(0, lift, 0))
    })()
  } else {
    // Lab-only 'still' mode on plain geometry without river vertex attributes.
    const spacingVec = new THREE.Vector4(3, 9, 0.5 / 3, 0)
    const spacingParams = uniform(spacingVec).onObjectUpdate(({ object }) => {
      const s = (object?.userData as { spacing?: number } | undefined)?.spacing ?? 3
      return spacingVec.set(s, s * 3, 0.5 / Math.max(s, 1e-5), 0)
    })
    const spacing = spacingParams.x.toVar()
    const s3 = spacingParams.y.toVar()
    const invS2 = spacingParams.z.toVar()
    const w = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xz.toVar()
    const bedHere = sampleBedHeight(w)
    const shoal = shoalNode(positionGeometry.y.add(level.mul(0)).sub(bedHere)).toVar()
    const lift = Fn(() => {
      const out = float(0).toVar()
      If(shoal.greaterThan(0.0001), () => {
        const sum = float(0).toVar()
        if (!still) If(anySwell.greaterThan(0.0001), () => {
          Loop(WAVE_COUNT, ({ i }) => {
            const u = waveArr.element(i).toVar()
            If(u.w.greaterThan(0.0001), () => {
              const len = waveMetaArr.element(i).z
              sum.addAssign(u.w.mul(hermite(len, s3, invS2)).mul(sin(u.x.mul(w.x).add(u.y.mul(w.y)).add(u.z))))
            })
          })
        })
        out.assign(sum.add(detailHeight(w, spacing, undefined, s3, invS2).mul(0.7)).add(rippleField.rippleLift(w)).mul(shoal))
      })
      return out
    })()
    material.positionNode = positionLocal.add(vec3(spacingParams.w.mul(0), lift, 0))
  }

  // Fragment: slope of the swell, every component; the ones too short for the mesh fade with
  // distance so they do not shimmer. Share one inverseSqrt for dist and invDist.
  const toCam = cameraPosition.sub(p).toVar()
  const distSq = toCam.dot(toCam).toVar()
  const invDist = inverseSqrt(max(distSq, 1e-8)).toVar()
  const dist = distSq.mul(invDist).toVar()
  const near = invHermite(dist, 60, 1 / 440).toVar()
  const pDx = dFdx(p.xz).toVar(), pDy = dFdy(p.xz).toVar()
  const footprintSq = max(pDx.dot(pDx), pDy.dot(pDy)).max(1e-8).toVar()
  const invFootprint = inverseSqrt(footprintSq).toVar()
  const footprint = footprintSq.mul(invFootprint).toVar()
  // Evaluate fwidth outside the divergent receiver branches. A near edge catches a
  // few centimetres of light. A distant one fades instead of thickening indefinitely.
  const contactPixel = abs(pDx).add(abs(pDy)).toVar()
  const contactSpan = max(contactPixel.x, contactPixel.y).toVar()
  const fpGone = footprint.mul(FOOTPRINT_GONE).toVar()
  const invFpSpan = invFootprint.mul(1 / (FOOTPRINT_WHOLE - FOOTPRINT_GONE)).toVar()
  const resolved = (length: THREE.Node<'float'> | number) => hermite(typeof length === 'number' ? float(length) : length, fpGone, invFpSpan)
  let lost: Sum = float(0)
  let sx: Sum = float(0)
  let sz: Sum = float(0)
  let crest: Sum = float(0)
  let crestFar: Sum = float(0)
  let cov: Sum = vec3(0, 0, 0)
  const camAlt = max(cameraPosition.y.sub(level), float(0))
  // Rivers keep their own running texture: uBreaks is 0 on rivers so farBreak == 0 skips farNoise and bands.
  const farBreak = max(hermite(camAlt, BREAK_HEIGHT[0], 1 / (BREAK_HEIGHT[1] - BREAK_HEIGHT[0])), hermite(dist, BREAK_DISTANCE[0], 1 / (BREAK_DISTANCE[1] - BREAK_DISTANCE[0]))).mul(altBreakup.min(2)).mul(uBreaks).toVar()
  const macroT = seaNoiseTime.mul(0.06)
  // Each band's own frame: the wind's, turned by the band's angle, precomputed once per render pass on CPU.
  const bandDir = OCEAN_BANDS.map(([, turn]) => {
    const c = Math.cos(turn), sn = Math.sin(turn)
    const v = new THREE.Vector2(c, sn)
    return uniform(v).setGroup(renderGroup).onRenderUpdate(() => {
      const s = currentSeaDetailSnapshot()
      const x = s.windCos * c - s.windSin * sn
      const y = s.windCos * sn + s.windSin * c
      if (v.x !== x || v.y !== y) v.set(x, y)
      return v
    })
  })
  const bandCoord = (b: number, shift: THREE.Node<'vec2'> | null = null) => {
    const d = bandDir[b], f = 1 / OCEAN_BANDS[b][0]
    const q = shift ? p.xz.add(shift) : p.xz
    return vec2(q.x.mul(d.x).add(q.y.mul(d.y)).mul(f * Math.sqrt(BAND_STRETCH)), q.y.mul(d.x).sub(q.x.mul(d.y)).mul(f / Math.sqrt(BAND_STRETCH)))
  }
  // Two slow noises and an offset twin of each, behind farBreak > 0.001 so the near sea and rivers skip them:
  // (mid, mid twin, wide, wide twin). The offset twins (wMidB, wLoB) are only multiplied by w2/w3 or inside
  // w1 > 0.001 (with w1 <= w2 <= w3), so guard each twin behind its band's resolution weight to skip 1-2
  // 3D Simplex noise calls on distant horizon ocean pixels.
  const bandW1 = float(0).toVar(), bandW2 = float(0).toVar(), bandW3 = float(0).toVar()
  const farNoise = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(farBreak.greaterThan(0.001), () => {
      bandW1.assign(resolved(OCEAN_BANDS[0][0]))
      bandW2.assign(resolved(OCEAN_BANDS[1][0]))
      bandW3.assign(resolved(OCEAN_BANDS[2][0]))
      const m = bandCoord(1).toVar(), l = bandCoord(2).toVar()
      const mQ = vec3(m.x.add(seaSeedOffset.x).add(41.3), m.y.add(seaSeedOffset.y).add(19.7), macroT.mul(1.7)).toVar()
      const lQ = vec3(l.x.add(seaSeedOffset.x), l.y.add(seaSeedOffset.y), macroT).toVar()
      out.x.assign(waterNoise3DFn(mQ))
      If(bandW2.greaterThan(0.001), () => {
        out.y.assign(waterNoise3DFn(mQ.add(vec3(11.4, 37.9, 8.1))))
      })
      out.z.assign(waterNoise3DFn(lQ))
      If(bandW3.greaterThan(0.001), () => {
        out.w.assign(waterNoise3DFn(lQ.add(vec3(29.1, 13.7, 5.3))))
      })
    })
    return out
  })().toVar()
  const wMid = farNoise.x, wMidB = farNoise.y, wLo = farNoise.z, wLoB = farNoise.w
  const breakOn = altBreakup.min(1).mul(uBreaks)
  const swellKeep = mix(float(1), float(1).sub(farBreak.min(1.25).mul(SWELL_FADE)).max(SWELL_KEEP_LEAST), uBreaks).toVar()
  const chopKeep = mix(float(1), float(1).sub(farBreak.min(1.1).mul(CHOP_FADE)).max(CHOP_KEEP_LEAST), uBreaks).toVar()
  // The phase push at this pixel, per radian of a wave's weight (0 on rivers where farBreak == 0).
  const pushLo = wLo.mul(farBreak.min(1.5)).toVar(), pushMid = wMid.mul(farBreak.min(1.5)).toVar()
  {
    const swellWarpArr = array(SWELL_WARP.map(([a, b]) => vec2(a, b))).toConst() as N
    const swellSum = Fn(() => {
      const acc = vec4(0, 0, 0, 0).toVar() as N
      const accCov = vec3(0, 0, 0).toVar() as N
      if (!still) If(anySwell.greaterThan(0.0001), () => {
        const shadeDistFade = invHermite(dist, 150, 1 / 750).toVar()
        const aboveWater = select(faceDirection.greaterThan(0), float(1), float(0)).toVar()
        const warpTbl = swellWarpArr
        Loop(WAVE_COUNT, ({ i }) => {
          const u = waveArr.element(i).toVar() as N
          const wMeta = waveMetaArr.element(i).toVar() as N
          const sw = warpTbl.element(i).toVar() as N
          const slot = Fn((_: unknown[], builder: N) => {
            if (useShaderF16(builder)) {
              enableF16(builder)
              return swellSlotF16({
                px: p.x, pz: p.z, u, wMeta, sw,
                shadeDistFade, fpGone, invFpSpan,
                swellKeep, breakOn, pushLo, pushMid, aboveWater,
              })
            }
            const out = vec4(0, 0, 0, 0).toVar() as N
            If(wMeta.x.greaterThan(0.0001).or(u.w.greaterThan(0.0001)), () => {
              const a = u.w.add(wMeta.x.sub(u.w).mul(shadeDistFade)).toVar() as N
              const k = wMeta.y
              const t = wMeta.z.sub(fpGone).mul(invFpSpan).clamp(0, 1).toVar() as N
              const w = t.mul(t).mul(float(3).sub(t.mul(2)))
              const wk = w.mul(swellKeep).toVar() as N
              const ak = a.mul(k).toVar() as N
              const dl = ak.mul(ak).mul(0.5).mul(float(1).sub(wk.mul(wk)))
              const needCos = wk.greaterThan(0.0001).toVar() as N
              const crestKeep = mix(float(1), wk, breakOn).toVar() as N
              const needSin = aboveWater.greaterThan(0.5).and(u.w.greaterThan(0.0001)).and(crestKeep.greaterThan(0.0001)).toVar() as N
              const sxW = float(0).toVar() as N
              const szW = float(0).toVar() as N
              const csW = float(0).toVar() as N
              If(needCos.or(needSin), () => {
                const pp = pushLo.mul(sw.x).add(pushMid.mul(sw.y))
                const arg = u.x.mul(p.x).add(u.y.mul(p.z)).add(u.z).add(pp).toVar() as N
                If(needCos, () => {
                  const c = cos(arg).mul(a).mul(wk).toVar() as N
                  sxW.assign(c.mul(u.x))
                  szW.assign(c.mul(u.y))
                })
                If(needSin, () => {
                  csW.assign(sin(arg).mul(u.w).mul(crestKeep))
                })
              })
              out.assign(vec4(sxW, szW, csW, dl))
            })
            return out
          })().toVar() as N
          acc.addAssign(slot)
          const dl = slot.w
          If(dl.greaterThan(1e-7), () => {
            const nxW = u.x.mul(wMeta.w).toConst()
            const nzW = u.y.mul(wMeta.w).toConst()
            accCov.addAssign(vec3(nxW.mul(nxW), nzW.mul(nzW), nxW.mul(nzW)).mul(dl))
          })
        })
      })
      return mat3(vec3(acc.x, acc.y, acc.z), vec3(acc.w, 0, 0), accCov)
    })().toVar() as N
    sx = swellSum.element(0).x
    sz = swellSum.element(0).y
    crest = swellSum.element(0).z
    lost = swellSum.element(1).x
    const swellCov = swellSum.element(2)
    {
      // The far sea's shape: three bands of noise, each the slope along its own travel and a lesser
      // one along its crests, turned back from its frame into the world's. Skipped on rivers (farBreak == 0).
      const bands = Fn(() => {
        const slopeX = float(0).toVar(), slopeZ = float(0).toVar(), gone = float(0).toVar(), high = float(0).toVar()
        const bCov = vec3(0, 0, 0).toVar()
        const fb = farBreak.min(1.2).toVar()
        If(fb.greaterThan(0.001), () => {
          const addBandCov = (b: number, g: THREE.Node<'float'>) => {
            const d = bandDir[b]
            const dx2 = d.x.mul(d.x), dy2 = d.y.mul(d.y), dxy = d.x.mul(d.y)
            bCov.addAssign(vec3(dx2.mul(0.8).add(dy2.mul(0.2)), dy2.mul(0.8).add(dx2.mul(0.2)), dxy.mul(0.6)).mul(g))
          }
          const put = (b: number, along: THREE.Node<'float'>, across: THREE.Node<'float'>, w: THREE.Node<'float'>) => {
            const sl = fb.mul(OCEAN_BANDS[b][2]).mul(uStillScale).toVar()
            const d = bandDir[b], a = along.mul(sl).mul(w).toVar(), c = across.mul(sl).mul(w).mul(1 / BAND_STRETCH).toVar()
            slopeX.addAssign(a.mul(d.x).sub(c.mul(d.y)))
            slopeZ.addAssign(a.mul(d.y).add(c.mul(d.x)))
            const g = sl.mul(sl).mul(0.5).mul(float(1).sub(w.mul(w))).toVar()
            gone.addAssign(g)
            addBandCov(b, g)
          }
          const w1 = bandW1, w2 = bandW2, w3 = bandW3
          put(1, wMid, wMidB, w2)
          put(2, wLo, wLoB, w3)
          // The finest band has its own two samples, and only where a pixel can show it.
          If(w1.greaterThan(0.001), () => {
            const q = bandCoord(0, vec2(wLo.mul(26).add(wMidB.mul(9)), wLoB.mul(26).add(wMid.mul(9)))).toVar()
            const fine = vec3(q.x.add(seaSeedOffset.x).add(7.9), q.y.add(seaSeedOffset.y).add(53.1), macroT.mul(2.6)).toVar()
            const n = waterNoise3DFn(fine).toVar()
            put(0, n, waterNoise3DFn(fine.add(vec3(23.7, 11.9, 4.1))), w1)
            high.addAssign(n.mul(w1))
          }).Else(() => {
            const sl = fb.mul(OCEAN_BANDS[0][2]).mul(uStillScale)
            const g = sl.mul(sl).mul(0.5).toVar()
            gone.addAssign(g)
            addBandCov(0, g)
          })
          // A little of the two finer bands' height for the crest colour: far sunlit crests with no stripes.
          high.assign(high.add(wMid.mul(w2)).mul(fb).mul(0.12))
        })
        return mat3(vec3(slopeX, slopeZ, gone), vec3(high, 0, 0), bCov)
      })().toVar() as N
      sx = sx.add(bands.element(0).x)
      sz = sz.add(bands.element(0).y)
      lost = lost.add(bands.element(0).z)
      crestFar = bands.element(1).x
      cov = swellCov.add(bands.element(2))
    }
    // No steepening with distance: the old far-field boost (up to 2.6 times) printed the
    // swell's interference lattice to the horizon. The far sea reads by its sheen instead.
    // Nor does wind raise a swell on a running stream: its slopes banded the water with the hillside (#816).
    const calmSwell = select(churn.lessThan(-0.5), float(0.08), mix(float(1), settle, waterModeU.y))
    const swellScale = shoalHere.mul(calmSwell).toVar()
    sx = sx.mul(swellScale)
    sz = sz.mul(swellScale)
    crest = crest.mul(calmSwell)
    cov = cov.mul(swellScale.mul(swellScale))
  }

  const surfFrag = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    if (!still) If(uIsSea.and(surfActive.greaterThan(0.5)), () => {
      const sShoal = smoothstep(0, 1, depth.sub(surfWorld.z).mul(surfWorld.w)).toVar()
      const surfVisFade = float(1).sub(smoothstep(SURF_VIS_FADE_MIN, SURF_VIS_FADE_MAX, dist)).toVar()
      If(sShoal.greaterThan(0.0001).and(surfVisFade.greaterThan(0.001)), () => {
        const invTile = surfWorld.y, tile = surfWorld.x
        const sX = float(0).toVar(), sZ = float(0).toVar(), sC = float(0).toVar(), sF = float(0).toVar()
        Loop(MAX_SURF_BREAKS, ({ i }) => {
          const geom = surfGeomArr.element(i).toVar()
          const sPhase = surfPhaseArr.element(i).toVar()
          If(sPhase.z.greaterThan(0.0001), () => {
            const sDir = surfDirArr.element(i).toVar()
            const rawDx = p.x.sub(geom.x), rawDz = p.z.sub(geom.y)
            const dx = rawDx.sub(floor(rawDx.mul(invTile).add(0.5)).mul(tile)).toVar()
            const dz = rawDz.sub(floor(rawDz.mul(invTile).add(0.5)).mul(tile)).toVar()
            const along = dx.mul(sDir.x).add(dz.mul(sDir.y)).toVar()
            const across = dz.mul(sDir.x).sub(dx.mul(sDir.y)).toVar()
            const r2 = along.mul(along).mul(geom.z).add(across.mul(across).mul(geom.w)).toVar()
            If(r2.lessThan(1), () => {
              const tM = float(1).sub(r2).toVar()
              const mask = tM.mul(tM).mul(float(1).add(r2.mul(2))).toVar()
              const dMDr2 = float(-6).mul(r2).mul(tM).toVar()
              const dMDA = dMDr2.mul(2).mul(along).mul(geom.z)
              const dMDC = dMDr2.mul(2).mul(across).mul(geom.w)
              const k = sDir.z.toVar()
              const kGrp = k.mul(SURF_GROUP_K_RATIO).toVar()
              const gArg = kGrp.mul(along).add(sPhase.y).toVar()
              const uEnv = float(0.5).add(float(0.5).mul(sin(gArg))).toVar()
              const sEnv = float(0.4).add(float(0.6).mul(uEnv.mul(uEnv))).toVar()
              const dEnvDA = uEnv.mul(0.6).mul(cos(gArg)).mul(kGrp)
              const theta = k.mul(along).add(sPhase.x).toVar()
              const th2 = theta.mul(2).add(SURF_HARMONIC_ALPHA).toVar()
              const wv = sin(theta).sub(sin(th2).mul(SURF_HARMONIC_R)).toVar()
              const dwv = cos(theta).sub(cos(th2).mul(2 * SURF_HARMONIC_R)).toVar()
              const sAmp = sPhase.z.mul(sShoal).toVar()
              const wk = resolved(sDir.w).toVar()
              const dHA = sAmp.mul(dMDA.mul(sEnv).mul(wv).add(mask.mul(dEnvDA.mul(wv).add(sEnv.mul(dwv).mul(k))))).toVar()
              const dHC = sAmp.mul(dMDC).mul(sEnv).mul(wv).toVar()
              sX.addAssign(dHA.mul(sDir.x).sub(dHC.mul(sDir.y)).mul(wk).mul(surfVisFade))
              sZ.addAssign(dHA.mul(sDir.y).add(dHC.mul(sDir.x)).mul(wk).mul(surfVisFade))
              const cHere = smoothstep(0.05, 1.15, wv).mul(mask).mul(sEnv).mul(sShoal).mul(wk).mul(surfVisFade)
              sC.assign(max(sC, cHere))
              const fHere = smoothstep(0.90, 1.22, wv).mul(float(1).sub(smoothstep(-0.65, -0.05, dwv))).mul(smoothstep(0.50, 0.92, sEnv)).mul(mask).mul(sShoal).mul(wk).mul(surfVisFade)
              sF.assign(max(sF, fHere))
            })
          })
        })
        out.assign(vec4(sX, sZ, sC, sF))
      })
    })
    return out
  })().toVar()
  sx = sx.add(surfFrag.x)
  sz = sz.add(surfFrag.y)

  const nearShoreBand = toShore.lessThan(shoreOffset.add(shoreWidth.mul(1.5)).add(0.5))

  // Detail: small wind ripples near the camera, and on a river they run downstream.
  const drift = time.mul(0.6)
  const seaDrift = seaNoiseTime.mul(0.6)
  // Static CHOP tables packed into const WGSL arrays so the 8 chop/ripple slots compile as
  // two compact 4-iteration loops instead of 8 unrolled 350-character call sites.
  const chopGeomArr = array(CHOP.map(([length, offset]) => vec4(length, (Math.PI * 2) / length, Math.cos(offset), Math.sin(offset)))).toConst() as N
  const chopParamArr = array(CHOP.map(([length, , steepness], i) => {
    const bend = Math.sqrt(CHOP[0][0] / length)
    const extra = i < 4 ? CHOP_WARP[i % CHOP_WARP.length][0] : RIPPLE_BREAK * (i % 2 ? -1 : 1)
    return vec4(steepness, WARP[i][0] * bend, WARP[i][1] * bend, extra)
  })).toConst() as N
  const chopWarpMidVec = vec4(CHOP_WARP[0][1], CHOP_WARP[1][1], CHOP_WARP[2][1], CHOP_WARP[3][1])
  // The sea and still water: chop and fine ripples driven by the room's shared wind and clock.
  const windDetailData = Fn(() => {
      const nx = float(0).toVar(), cx = float(0).toVar(), cz = float(0).toVar(), lostDetail = float(0).toVar()
      const wAA = float(0).toVar(), wRR = float(0).toVar(), wAR = float(0).toVar(), noiseVar = float(0).toVar()
      const lakeRipples = canopyBed ? vec2(0).toVar() : null
      const where = detailOn.greaterThan(0.5).and(uIsRiver.not().or(settle.greaterThan(0.001)))
      If(where, () => {
        const driftHere = seaDrift.toVar()
        const along = p.x.mul(seaWindDir.x).add(p.z.mul(seaWindDir.y)).toVar()
        const across = p.z.mul(seaWindDir.x).sub(p.x.mul(seaWindDir.y)).toVar()
        // The gust patches are bands 260 m and 155 m long: pushed by the two slow noises, they stop reading as stripes from high up.
        const fb = farBreak.min(1).toVar()
        const patch = patchAtWind(along.add(wLo.mul(85).add(wMid.mul(28)).mul(fb)), across.add(wLoB.mul(85).add(wMidB.mul(28)).mul(fb)), waterNoise3DFn as N).toVar()
        // Strong contrast between sheltered mirror lulls and wind-ruffled gust patches.
        const calmChop = select(churn.lessThan(-0.5), float(0.14), float(1))
        const chopShare = chop.mul(uStillScale).mul(calmChop).mul(float(0.35).add(patch.mul(0.65))).toVar()
        const rippleShare = chop.mul(uStillScale).mul(calmChop).mul(rippleStrength).mul(float(0.18).add(patch.mul(0.82))).toVar()
        const hasChop = resolved(CHOP[0][0]).greaterThan(0.0001)
        const needShoreNoise = uIsRiver.not().or(settle.greaterThan(0.001)).and(faceDirection.greaterThan(0)).and(nearShoreBand)
        // Skip n1, n2, n3 3D noises and 8x cos() on distant sea pixels where all chop waves
        // are sub-pixel, keeping the exact analytic Toksvig slope variance for far-sea sheen.
        If(hasChop.or(needShoreNoise), () => {
          const q = vec3(p.x.mul(0.3).add(seaSeedOffset.x), p.z.mul(0.3).add(seaSeedOffset.y), driftHere).toVar()
          const n1 = waterNoise3DFn(q).toVar(), n2 = waterNoise3DFn(q.add(vec3(17.3, 5.1, 0))).toVar()
          const rippleSeen = invHermite(dist, RIPPLE_SEEN[0], 1 / (RIPPLE_SEEN[1] - RIPPLE_SEEN[0])).toVar()
          // Faded with the longest chop, so the roughness it adds does not snap off where that chop goes sub-pixel.
          nx.assign(n1.mul(mix(float(1), resolved(CHOP[0][0]), breakOn)))
          const rFpGone = footprint.mul(RIPPLE_FOOTPRINTS[0]).toVar()
          const invRFpSpan = invFootprint.mul(1 / (RIPPLE_FOOTPRINTS[1] - RIPPLE_FOOTPRINTS[0])).toVar()
          const rippleResolved = (length: THREE.Node<'float'> | number) => hermite(typeof length === 'number' ? float(length) : length, rFpGone, invRFpSpan)
          const facet = mix(float(1), mix(float(0.45), float(1), glitter), hermite(dist, 30, 1 / 120)).toVar()
          const add = (gx: THREE.Node<'float'>, gz: THREE.Node<'float'>, length: number, slope: THREE.Node<'float'>, keep: THREE.Node<'float'>) => {
            const sl = slope.toVar(), kp = keep.toVar()
            const nv = sl.mul(sl).mul(0.5).mul(float(1).sub(kp.mul(kp))).toVar()
            lostDetail.addAssign(nv)
            noiseVar.addAssign(nv)
            cx.addAssign(gx.mul(sl).mul(kp))
            cz.addAssign(gz.mul(sl).mul(kp))
          }
          // Accumulate chop and fine-ripple slopes in the wind frame and rotate once into world XZ.
          const cAlong = float(0).toVar(), cAcross = float(0).toVar()
          const longCount = CHOP.findIndex(([length]) => length < RIPPLE_LENGTH)
          const longEnd = longCount >= 0 ? longCount : CHOP.length
          Loop(longEnd, ({ i }) => {
            const cg = chopGeomArr.element(i) as N
            const cp = chopParamArr.element(i) as N
            const phase = (chopPhase0 as N).element(i)
            const weight = (chopWeight0 as N).element(i)
            const slope = chopShare.mul(cp.x).mul(weight)
            const keep = resolved(cg.x).mul(facet).mul(chopKeep)
            const warp = n1.mul(cp.y).add(n2.mul(cp.z)).add(pushLo.mul(cp.w)).add(pushMid.mul((chopWarpMidVec as N).element(i)))
            const r = callChopSlot(along, across, cg.y, cg.z, cg.w, phase, slope, keep, warp).toVar()
            cAlong.addAssign(r.x); cAcross.addAssign(r.y); lostDetail.addAssign(r.z)
            wAA.addAssign(r.z.mul(cg.z).mul(cg.z)); wRR.addAssign(r.z.mul(cg.w).mul(cg.w)); wAR.addAssign(r.z.mul(cg.z).mul(cg.w))
          })
          if (longCount >= 0) {
            // CHOP is sorted descending by wavelength: if the longest fine ripple is out of range or
            // sub-pixel, all 4 fine ripples have keep == 0. Skip n3 (3D noise), 8 smoothsteps, and
            // 4 cos() branches and add the exact CPU-precomputed Toksvig variance in one multiply.
            const hasRipple = rippleSeen.greaterThan(0.001).and(rippleResolved(CHOP[longCount][0]).greaterThan(0.001))
            If(hasRipple, () => {
              const n3 = waterNoise3DFn(vec3(p.x.mul(1.7).add(seaSeedOffset.x), p.z.mul(1.7).add(seaSeedOffset.y), driftHere.mul(1.6).add(31.7))).toVar()
              const fineSlope = lakeRipples ? vec2(0).toVar() : null
              Loop(CHOP.length - longCount, ({ i }) => {
                const idx = i.add(longCount)
                const cg = chopGeomArr.element(idx) as N
                const cp = chopParamArr.element(idx) as N
                const phase = (chopPhase1 as N).element(i)
                const weight = (chopWeight1 as N).element(i)
                const slope = rippleShare.mul(cp.x).mul(weight)
                const keep = resolved(cg.x).mul(facet).mul(rippleSeen.mul(rippleResolved(cg.x)))
                const warp = n1.mul(cp.y).add(n2.mul(cp.z)).add(n3.mul(cp.w))
                const r = callChopSlot(along, across, cg.y, cg.z, cg.w, phase, slope, keep, warp).toVar()
                cAlong.addAssign(r.x); cAcross.addAssign(r.y); lostDetail.addAssign(r.z)
                wAA.addAssign(r.z.mul(cg.z).mul(cg.z)); wRR.addAssign(r.z.mul(cg.w).mul(cg.w)); wAR.addAssign(r.z.mul(cg.z).mul(cg.w))
                if (fineSlope) fineSlope.addAssign(r.xy)
              })
              if (lakeRipples && fineSlope) {
                lakeRipples.assign(vec2(
                  fineSlope.x.mul(seaWindDir.x).sub(fineSlope.y.mul(seaWindDir.y)),
                  fineSlope.x.mul(seaWindDir.y).add(fineSlope.y.mul(seaWindDir.x)),
                ))
              }
            }).Else(() => {
              const rs2 = rippleShare.mul(rippleShare).toVar()
              lostDetail.addAssign(rs2.mul(chopCovFine.w))
              wAA.addAssign(rs2.mul(chopCovFine.x)); wRR.addAssign(rs2.mul(chopCovFine.y)); wAR.addAssign(rs2.mul(chopCovFine.z))
            })
          }
          cx.assign(cAlong.mul(seaWindDir.x).sub(cAcross.mul(seaWindDir.y)))
          cz.assign(cAlong.mul(seaWindDir.y).add(cAcross.mul(seaWindDir.x)))
          // A little noise in the slope near the camera, scaled down cleanly in calm air.
          add(n1, n2, 3, near.mul(SLOPE_NOISE).mul(chop.min(1)).mul(uStillScale).mul(calmChop), resolved(3))
        }).Else(() => {
          const cs2 = chopShare.mul(chopShare).toVar()
          const rs2 = rippleShare.mul(rippleShare).toVar()
          lostDetail.addAssign(cs2.mul(chopCovLong.w).add(rs2.mul(chopCovFine.w)))
          wAA.addAssign(cs2.mul(chopCovLong.x).add(rs2.mul(chopCovFine.x)))
          wRR.addAssign(cs2.mul(chopCovLong.y).add(rs2.mul(chopCovFine.y)))
          wAR.addAssign(cs2.mul(chopCovLong.z).add(rs2.mul(chopCovFine.z)))
          const noiseSlope = near.mul(SLOPE_NOISE).mul(chop.min(1)).mul(uStillScale).mul(calmChop).toVar()
          const nv = noiseSlope.mul(noiseSlope).mul(0.5).toVar()
          lostDetail.addAssign(nv)
          noiseVar.addAssign(nv)
        })
      })
      const wCov = rotateWindCov(wAA, wRR, wAR, seaWindDir.x, seaWindDir.y).add(vec3(noiseVar.mul(0.5), noiseVar.mul(0.5), 0))
      // Column 0: (cx, cz, lostDetail), column 1: (nx, lakeRipples), column 2: world 2x2 slope covariance.
      return mat3(vec3(cx, cz, lostDetail), lakeRipples ? vec3(nx, lakeRipples) : vec3(nx, 0, 0), wCov)
    })().toVar() as N
  const windDetail = vec4(windDetailData.element(0), windDetailData.element(1).x)
  const lakeRipples = canopyBed ? windDetailData.element(1).yz : null
  const detailShare = mix(float(1), settle, waterModeU.y)
  lost = lost.add(windDetail.z.mul(detailShare))
  sx = sx.add(windDetail.x.mul(detailShare))
  sz = sz.add(windDetail.y.mul(detailShare))
  cov = cov.add(windDetailData.element(2).mul(detailShare))
  const riverSlope = Fn(() => {
    const out = vec4(0, 0, 0, windDetail.w).toVar()
    If(uIsRiver, () => {
      const rxR = float(0).toVar(), rzR = float(0).toVar()
      const chopX = float(0).toVar(), chopZ = float(0).toVar(), keep = float(0).toVar()
      const active = float(1).sub(settle).mul(near)
      If(active.greaterThan(0.001), () => {
        // A spatially varying speed multiplied by clock time shears the UVs without limit.
        const along = riverUv.y.sub(time.mul(3.6))
        const q = vec3(riverUv.x.mul(0.6), along.mul(0.35), drift).toVar()
        rxR.assign(waterNoise3DFn(q))
        rzR.assign(waterNoise3DFn(q.add(vec3(17.3, 5.1, 0))))
        // Broad swells alone mirror the bank and the sky as smooth blots, like oil. A stream over
        // stones is mostly short chop, so the broad swell stays low and carries it.
        keep.assign(resolved(0.55))
        If(keep.greaterThan(0.01), () => {
          const chop = vec3(riverUv.x.mul(2.7), riverUv.y.sub(time.mul(2.2)).mul(1.9), drift.mul(2.6).add(4)).toVar()
          chopX.assign(waterNoise3DFn(chop).mul(keep))
          chopZ.assign(waterNoise3DFn(chop.add(vec3(31.7, 11.9, 0))).mul(keep))
        })
      })
      const rippleGain = float(0.18).add(steep.min(1.2).mul(0.38)).mul(float(1).sub(settle)).toVar()
      const sMag = rippleGain.mul(near).toVar()
      // Far off, where the chop is too fine to draw, it blurs the mirror instead, and the swell
      // left over calms: alone it would flip whole patches between sky and hillside.
      const wKeep = resolved(2.5).mul(keep.mul(0.55).add(0.45)).toVar()
      out.x.assign(rxR.mul(0.5).mul(wKeep).add(chopX.mul(0.8)).mul(sMag))
      out.y.assign(rzR.mul(0.5).mul(wKeep).add(chopZ.mul(0.8)).mul(sMag))
      out.z.assign(sMag.mul(sMag).mul(0.5).mul(float(2).sub(wKeep.mul(wKeep)).sub(keep.mul(keep))))
      out.w.assign(mix(rxR, windDetail.w, settle))
    })
    return out
  })().toVar()
  sx = sx.add(riverSlope.x)
  sz = sz.add(riverSlope.y)
  lost = lost.add(riverSlope.z)
  cov = cov.add(vec3(riverSlope.z.mul(0.5), riverSlope.z.mul(0.5), 0))
  const rx: Sum = riverSlope.w
  // The simulated ripples round the camera (water.ripples): vehicle wakes and splashes. Zero
  // outside their window and while they are off. Seen in the lighting, on still water too.
  // On a river only where it has settled into still water, as that water shows them.
  {
    const ripple = rippleField.rippleSlope(p.xz)
    sx = sx.add(ripple.x.mul(detailShare))
    sz = sz.add(ripple.y.mul(detailShare))
  }

  // Lit as the slope says, flipped when seen from below. Share one normalized wave normal across
  // shading, underside Snell window, sun-path glint, and specular anti-aliasing.
  sx = sx.toVar()
  sz = sz.toVar()
  // Screen-space anisotropic slope AA covariance (#1431), evaluated in uniform top-level flow.
  const slopeAaCov = slopeAaCovariance(sx, sz).toVar()
  const slopeSq = sx.mul(sx).add(sz.mul(sz)).toVar()
  const toEye = toCam.mul(invDist)
  const current = waterModeU.y.mul(float(1).sub(settle)).mul(smoothstep(0.08, 0.58, steep)).toVar()
  // A fall leans, but its ripples take the water as level: seen from below it would face away, a
  // whole mirror that every ripple flips on or off. Turn it to the eye by as much as it is steep.
  // Alpine water keeps its level normal: its own Fresnel already hides a facet tilted past the eye.
  const facing = vec3(sx.negate(), 1, sz.negate()).mul(inverseSqrt(slopeSq.add(1)))
  const upNormal = (canopyBed ? facing : mix(facing, toEye, waterModeU.y.mul(settle.oneMinus()).mul(steep.min(0.6)).mul(faceDirection.max(0)))).toVar()

  // Colour from above: shallows to deep by depth, lifted a little on the crests.
  const crestN = crest.mul(invAmpTotal).add(crestFar).mul(shoalHere).add(surfFrag.z.mul(1.15)).toVar()
  // What the water itself sends back: the shallow tint where little of it lies along the
  // sight line, the deep colour once the line has crossed about a clarity's worth.
  // The same shallow-to-deep palette applies wherever this water flows or collects.
  const grazingHere = bentGrazing(p, cameraPosition).toVar()
  const clearLook = alpineAscentLake ? clearLakeOptics : null
  const calm = canopyBed ? calmLakeOptics : null
  const lakeGust = calm ? calm.gustAt(p.xz).toVar() : float(0)
  // Fine ripple streaks (#762): the reference's reflections break into thin horizontal streaks at
  // glancing angles. Crests about 1.5 m apart across the wind, their phase bent by one slow noise so
  // they never read as rulings; foreshortening at a low sight line stretches them along the view
  // into horizontal streaks. Faded before a crest spans a pixel. One noise per lake pixel within
  // 140 m at High and up (water.lakeStreaks), desktop only.
  const lakeStreaks = lakeRipples ? Fn(() => {
    const out = vec2(0).toVar()
    const streakOn = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (Number(waterLakeStreaks.value) > 0.5 ? 1 : 0))
    const glancing = float(1).sub(smoothstep(0.06, 0.4, toEye.y)).toVar()
    const seen = float(1).sub(smoothstep(0.07, 0.2, footprint)).mul(float(1).sub(smoothstep(90, 140, dist))).toVar()
    If(streakOn.greaterThan(0.5).and(glancing.mul(seen).greaterThan(0.001)).and(faceDirection.greaterThan(0)), () => {
      const along = p.x.mul(seaWindDir.x).add(p.z.mul(seaWindDir.y)).toVar()
      const across = p.z.mul(seaWindDir.x).sub(p.x.mul(seaWindDir.y)).toVar()
      const bend = waterNoise3DFn(vec3(across.mul(0.37), along.mul(0.09), seaNoiseTime.mul(0.3)))
      const crest = sin(along.mul(4.2).add(bend.mul(5.5)).sub(seaNoiseTime.mul(2.1)))
      const slope = crest.mul(0.055).mul(glancing).mul(seen).mul(mix(float(0.55), float(1), lakeGust)).mul(detailShare)
      out.assign(vec2(seaWindDir.x, seaWindDir.y).mul(slope))
    })
    return out
  })() : null
  // The resolved short band already lives in upNormal. Put a little more of that
  // band into glancing reflections without changing the base slope or tracing again.
  const reflectionRipples = lakeRipples && lakeStreaks
    ? lakeRipples.mul(detailShare).mul(float(1).sub(smoothstep(0.08, 0.54, toEye.y))).mul(0.55).add(lakeStreaks).toVar()
    : vec2(0)
  // Capillary wind ripples (capillary.ts, #762): calm lakes and still water whole, rivers some, the
  // open sea less as its wind rises. Seen from above only.
  const capillaryGain = uniform(waterCapillary.value).setGroup(renderGroup).onRenderUpdate(() => Number(waterCapillary.value))
  // From the mode uniform, not the mode itself: sea and river share one program (surf-breaks test).
  // Sea (x 1): less as its wind rises; river (y 1): 0.6; still water: whole. A calm lake builds its own.
  const calmness = calm ? float(1)
    : mix(mix(float(1), float(0.6), waterModeU.y), float(1).sub(smoothstep(0.35, 0.85, seaWindStrength)).max(0.2), waterModeU.x)
  // Running water keeps only a trace: whole, their long even crests ruled the stream in stripes of sky and bank (#816).
  const capillary = select(faceDirection.greaterThan(0),
    capillarySlope(p.xz, vec2(seaWindDir.x, seaWindDir.y), seaNoiseTime, footprint, calmness, capillaryGain.mul(mix(float(1), max(settle, 0.12), waterModeU.y))),
    vec2(0)).toVar()
  const lakeNormal = calm ? calm.reflectionNormal(upNormal, depth, lakeGust, reflectionRipples.add(capillary)) : upNormal
  const skySlope = (lakeRipples ? upNormal.xz.sub(reflectionRipples.mul(upNormal.y)) : upNormal.xz).sub(capillary.mul(upNormal.y))
  const surfaceNormal = select(faceDirection.greaterThan(0), vec3(skySlope.x, upNormal.y, skySlope.y).normalize(), upNormal)
  // Phase 1A+1B (#1431): calibrated Cox-Munk slope covariance + visible-facet grazing reflection tilt.
  // Bypass tilt on calm Alpine lakes so traced shore and SSR silhouettes stay aligned to banks.
  const unresFloor = float(LEAN_UNRES_NEAR).add(smoothstep(30, 500, dist).mul(LEAN_UNRES_FAR))
    .mul(calm ? float(0.25).add(lakeGust.mul(0.75)) : float(0.35).add(seaWindStrength.mul(0.65))).toVar()
  const waveCov = cov.mul(LEAN_WAVE_COV_SCALE).add(slopeAaCov).add(vec3(unresFloor, unresFloor, 0)).toVar()
  const reflectTiltStrength = (!leanOn || calm) ? float(0) : detailShare.mul(select(faceDirection.greaterThan(0), float(1), float(0)))
  const tiltedNormal = (!leanOn || calm) ? surfaceNormal : leanReflectionNormal(surfaceNormal, toEye, waveCov, reflectTiltStrength).toVar()
  // Decouple tilted reflection direction from grazing Fresnel (matching Noniv/web-ocean nV vs nF):
  // tilting material.normalNode lifts the sky reflection ray cleanly above the horizon, while
  // fresnelComp restores the exact un-tilted dielectric Fresnel reflectance on indirectSpecular.
  const fresnelComp = Fn(() => {
    const nvU = surfaceNormal.dot(toEye).clamp(0.002, 1)
    const nvT = tiltedNormal.dot(toEye).clamp(0.002, 1)
    const fu1 = float(1).sub(nvU), fu2 = fu1.mul(fu1)
    const ft1 = float(1).sub(nvT), ft2 = ft1.mul(ft1)
    const frU = float(0.04).add(fu2.mul(fu2).mul(fu1).mul(0.96))
    const frT = float(0.04).add(ft2.mul(ft2).mul(ft1).mul(0.96))
    return frU.div(max(frT, float(0.04))).clamp(1, 1.85)
  })()
  // cameraViewMatrix is orthonormal, so the view-space normal needs no further normalization.
  material.normalNode = cameraViewMatrix.mul(vec4(tiltedNormal.mul(faceDirection), 0)).xyz
  const opticalGrazing = clearLook ? clearLook.grazing(grazingHere, upNormal, toEye) : grazingHere
  // The water's own colour by the length of water along the sight line (#731), not the depth below.
  const path = sightPath(depth, grazingHere).toVar()
  const grade = hermite(path, 1.5, 1 / 7.5).mul(LAGOON_BAND).add(hermite(path, 9, 1 / 21).mul(1 - LAGOON_BAND))
  // Water's optics (issue 442, opticalLook.ts): one switch for the crest light, the body's colour
  // with depth and the bed's colour loss. 0 with water.opticalLook off.
  const opticalOn = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (waterOpticalLook.value > 0.5 ? 1 : 0))
  // Each channel's rate from the planet's deep water colour: 1 for its strongest, more for the others.
  const bodyRatesValue = new THREE.Vector3(1, 1, 1)
  const bodyRates = uniform(bodyRatesValue).setGroup(renderGroup).onRenderUpdate(() => {
    const d = deepColour.value as THREE.Color
    absorbRates([d.r, d.g, d.b], bodyRatesScratch)
    return bodyRatesValue.set(bodyRatesScratch[0], bodyRatesScratch[1], bodyRatesScratch[2])
  })
  // The body's colour with depth, channel by channel: the strongest channel as shipped, the others
  // reaching the deep colour sooner. Deep open-ocean pixels (grade >= 1 -> 1 - grade === 0, ~85% of
  // sea pixels) skip 3 pow() calls and resolve straight to deepColour.
  const body = waterBodyColour(grade, shallowColour, deepColour, bodyRates, opticalOn)
  // Swell crests catch the light: a step toward the shallow colour, brightened. Only the swell:
  // when the chop lifted the colour too, every small cell was printed into the water's body.
  // Scaled by water.scatter: the water returns only a share of the light that falls on it (#77).
  // Lit as a paint at full strength, it covered the bed by day and glowed cyan by moonlight.
  const scatter = uniform(waterScatter.value).setGroup(renderGroup).onRenderUpdate(() => waterScatter.value)
  const surfWallLift = surfFrag.z.mul(0.28).mul(visual.min(1.5))
  const lifted = mix(body, shallowColour.mul(1.22), max(hermite(crestN, 0.2, 1.25).mul(0.25).mul(visual.min(1.5)), surfWallLift)).mul(scatter)

  // Foam: only visible from above (faceDirection > 0); underwater underside pixels skip all foam noises.
  const windCap = hermite(seaWindStrength, 0.22, 1 / 0.66)
  const capCrest = hermite(crestN, capParams.x, capParams.y)
  const mayCap = windCap.mul(capCrest).greaterThan(0.001)
  // The shore fade runs over metres of water along the sight line, not metres of depth (#731): a
  // fade on depth left every pixel within 20 m over less than water.shoreFade of water partly see
  // through, and at a grazing view the line behind it ran tens of metres down the shelf, unabsorbed.
  // Looking straight down the two are the same, so the shallows the owner liked stay clear.
  const stillShore = (lapping: THREE.Node<'float'>) => {
    const shoreDepth = depth.add(lapping.mul(0.03).mul(hermite(depth, 0, 1 / 0.12)))
    return hermite(sightPath(shoreDepth, grazingHere), 0, invShoreFade)
  }
  // Unified shoreline, foam, whitecap, and river-breaking evaluator: still/settled shoreline
  // runs once for sea, still, and settled river mouths (deduplicating 3x 3D noise and shore foam),
  // while ocean spill/caps and river breaking sit behind their own uniform mode guards.
  const shoreFoamState = Fn(() => {
    const outClear = float(1).toVar()
    const outFoam = float(0).toVar()
    const outRiverFade = float(1).toVar()
    const isSea = uIsSea
    const isSeaF = waterModeU.x
    const isRiverF = waterModeU.y
    const needStill = uIsRiver.not().or(settle.greaterThan(0.001))
    If(needStill, () => {
      const breakup = float(0.5).toVar()
      const lap = float(0).toVar()
      const mayCapHere = mayCap.toVar()
      If(faceDirection.greaterThan(0), () => {
        const shallowLimit = shoreFade.add(0.1).max(mix(float(0.1), float(3.5), isSeaF))
        const needBreakup = depth.lessThan(shallowLimit).or(nearShoreBand).or(isSea.and(mayCapHere))
        If(needBreakup, () => {
          breakup.assign(waterNoise3DFn(vec3(p.x.mul(0.12).add(seaSeedOffset.x), p.z.mul(0.12).add(seaSeedOffset.y), seaDrift.mul(0.5))).mul(0.5).add(0.5))
        })
        If(depth.lessThan(shoreFade.add(0.05)).or(nearShoreBand), () => {
          lap.assign(sin(seaFoamPhase.x.add(breakup.mul(9))))
        })
      })
      const sClear = stillShore(lap)
      const sFoam = float(0).toVar()
      const half = shoreWidth.mul(0.5).toVar()
      const fromBand = abs(toShore.add(windDetail.w.mul(half.mul(0.3))).add(lap.mul(half.mul(0.5))).sub(shoreOffset)).toVar()
      If(faceDirection.greaterThan(0).and(fromBand.lessThan(half)).and(depth.greaterThan(0)), () => {
        const lace = waterNoise3DFn(vec3(p.x.mul(1.3), p.z.mul(1.3), time.mul(0.3))).mul(0.5).add(0.5)
        const broken = hermite(lace.mul(0.7).add(breakup.mul(0.4)), 0.42, 1 / 0.38)
        const profile = invHermite(fromBand, 0, invShoreHalf).toVar()
        sFoam.assign(profile.mul(profile).mul(broken).mul(shoreFoam).mul(mix(float(0.8), float(1), isSeaF)))
      })
      If(isSea, () => {
        const d = depth.toVar()
        If(faceDirection.greaterThan(0).and(d.lessThan(3.5)).and(d.greaterThan(0)).and(breakup.greaterThan(0.3)), () => {
          const spill = hermite(crestN, 0.35, 2.5)
            .mul(invHermite(d, 1.2, 1 / 2.3))
            .mul(hermite(d, 0.3, 1 / 0.6))
            .mul(hermite(breakup, 0.3, 2.5))
            .mul(float(0.55).add(seaWindStrength.mul(0.35))).toVar()
          sFoam.assign(max(sFoam, spill))
          If(d.lessThan(2.6).and(breakup.greaterThan(0.35)), () => {
            const warp = waterNoise3DFn(vec3(p.x.mul(0.045).add(seaSeedOffset.x), p.z.mul(0.045).add(seaSeedOffset.y), seaDrift.mul(0.2))).mul(0.9)
            const lines = hermite(sin(d.add(warp).mul(1.7).add(seaFoamPhase.y)), 0.76, 1 / 0.22).toVar()
            If(lines.greaterThan(0.001), () => {
              const roll = lines.mul(invHermite(d, 0.5, 1 / 2.1)).mul(hermite(toShore, 0, invShoreRoll)).mul(hermite(breakup, 0.35, 2.5)).mul(float(0.35).add(seaWindStrength.mul(0.45)))
              // Sierra V4's shallow roll obeys the same shore foam control as its shore band.
              sFoam.assign(max(sFoam, glacialGravel ? roll.mul(mix(float(1), shoreFoam, glacialGravel)) : roll))
            })
          })
        })
        If(faceDirection.greaterThan(0).and(mayCapHere), () => {
          const rough = hermite(ampTotal.mul(2), 0.45, 1 / 1.55).mul(windCap)
          const steepness = slopeSq.sqrt()
          const capBreakup = hermite(breakup, capParams.z, capParams.w).toVar()
          if (!calm && leanOn) {
            // Phase 1C (#1431): elongate open-sea wind whitecaps into downwind Langmuir streaks.
            const streakN = waterNoise3DFn(windFoamStreakCoord(p.xz, vec2(seaWindDir.x, seaWindDir.y), seaSeedOffset, seaDrift.mul(0.35))).mul(0.5).add(0.5).clamp(0, 1)
            capBreakup.mulAssign(float(0.45).add(streakN.mul(0.75)))
          }
          const gustBoost = float(0.6).add(gustBandsAt(p.xz).mul(0.4))
          sFoam.assign(max(sFoam, capCrest.mul(max(rough, hermite(steepness, 0.11, 1 / 0.11).mul(windCap))).mul(capBreakup).mul(gustBoost).mul(visual.min(1.2))))
        })
        If(faceDirection.greaterThan(0).and(surfFrag.w.greaterThan(0.01)), () => {
          const laceA = waterNoise3DFn(vec3(p.x.mul(0.24).add(seaSeedOffset.x), p.z.mul(0.24).add(seaSeedOffset.y), seaDrift.mul(0.9))).mul(0.5).add(0.5)
          const laceB = waterNoise3DFn(vec3(p.x.mul(0.68).add(seaSeedOffset.x).add(17.3), p.z.mul(0.68).add(seaSeedOffset.y).add(9.1), seaDrift.mul(1.6))).mul(0.5).add(0.5)
          const lace = laceA.mul(0.62).add(laceB.mul(0.38))
          const surfFoam = smoothstep(0.30, 0.78, surfFrag.w.mul(float(0.52).add(lace.mul(0.82)))).mul(0.88)
          sFoam.assign(max(sFoam, surfFoam))
        })
      })
      outClear.assign(mix(sClear, mix(float(1), sClear, settle), isRiverF))
      outFoam.assign(mix(sFoam, sFoam.mul(settle), isRiverF))
    })
    If(uIsRiver, () => {
      const flow = riverFlow(waterNoise3DFn, riverUv, depth, edge, steep, flowSpeed, churn, riverSlope.w, settle).toVar()
      outFoam.assign(max(outFoam, flow.x))
      outRiverFade.assign(flow.y.mul(thin))
    })
    // On Sierra V4, the combined amount is a coverage fraction for the optical terms.
    // Keep full breaking whitewater on flowing rivers (settle = 0) and ease to the calm
    // lake's foam floor as the ribbon settles into its receiving lake (settle -> 1, #212).
    if (glacialGravel) {
      const foamKeep = select(uIsRiver, mix(float(1), float(calmLakeOptics.foamKeep), settle), float(calmLakeOptics.foamKeep))
      If(glacialGravel.greaterThan(0.5), () => { outFoam.assign(outFoam.clamp(0, 1).mul(foamKeep)) })
    }
    // Collisions with the shore have their own source. The calm lake's offshore
    // whitecap reduction would apply a second attenuation to even a hull wake.
    if (foamInGraph && localFoam) {
      const lace = () => waterNoise3DFn(vec3(p.x.mul(4.2), p.z.mul(4.2), time.mul(.62)))
      const streak = (!leanOn || calm) ? undefined : () => waterNoise3DFn(windFoamStreakCoord(p.xz, vec2(seaWindDir.x, seaWindDir.y), seaSeedOffset, seaDrift.mul(0.4)))
      outFoam.assign(max(outFoam, localFoam.foam(p.xz, lace, streak).mul(shoreFoam.min(1).sqrt())))
    }
    return vec3(outClear, outFoam, outRiverFade)
  })().toVar()
  const shoreClear = shoreFoamState.x
  const foam: Sum = shoreFoamState.y.mul(glacialShoreDetail())
  const riverFade: THREE.Node<'float'> = shoreFoamState.z
  // A running stream, 0 at sea, in a lake and where a river has settled into one.
  const running: THREE.Node<'float'> = waterModeU.y.mul(settle.oneMinus())
  // Follow a row of constant downstream distance across the ribbon.
  // A waterfall can be vertical along the current and level across it.
  const rolled = calm ? Fn(() => {
    const across = dFdx(p).mul(dFdy(riverUv.y)).sub(dFdy(p).mul(dFdx(riverUv.y)))
    const tilt = across.y.abs().mul(inverseSqrt(across.dot(across).max(1e-20)))
    const side = smoothstep(0.436, 0.8, tilt)
    const facing = lakeNormal.dot(toEye)
    const up = lakeNormal.y.mul(facing).mul(2).sub(toEye.y)
    const mirror = smoothstep(0, 0.2, facing).mul(smoothstep(-0.12, 0.2, up))
    // At grazing angles the valley trace persists over the top of the
    // shoulder, even where the lip has rolled back towards horizontal.
    const shoulder = smoothstep(0.02, 0.08, tilt.max(steep))
    const grazing = smoothstep(0.045, 0.105, toEye.y).oneMinus()
    return running.mul(side.mul(mirror.oneMinus()).max(shoulder.mul(grazing)))
  })().toVar() : null
  const negInvClarity1 = uniform(-CLARITY_TENTH / Math.max(1e-4, waterClarity.value))
    .setGroup(renderGroup)
    .onRenderUpdate(() => -CLARITY_TENTH / Math.max(1e-4, waterClarity.value))
  const extinction = clearLook ? negInvClarity1.mul((calm ?? clearLook).extinction) : negInvClarity1
  const foamOpacity = foam.mul(0.9)
  const surfaceOpacity = Fn(() => {
    // Plain blending reads along the straight screen ray. Its bed estimate uses the local
    // water depth and ray angle. The sea can also curve away and leave that ray in air.
    const bedDistance = depth.max(0).div(abs(grazingHere).max(0.012)).toVar()
    If(uIsSea, () => {
      const base = callWaterOpacity(float(0), foamOpacity, bedDistance, negInvClarity1, grazingHere)
      const meetsBed = sightLineMeetsBed(surfaceY, depth, base, grazingHere, bedAt)
      bedDistance.assign(mix(float(-12).div(negInvClarity1).max(bedDistance), bedDistance, meetsBed))
    })
    const distance = directWaterDistance(p, toCam.negate().mul(invDist), bedDistance)
    const alpha = callWaterOpacity(float(0), foamOpacity, distance, extinction, opticalGrazing)
    return max(alpha.mul(shoreClear), foamOpacity).mul(riverFade)
  })()
  const aboveBody = Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return waterBodyLiftedF16({
        path, opticalOn,
        shallowCol: shallowColour, deepCol: deepColour, bodyRates,
        crestN, visual, scatter, foam,
      })
    }
    return mix(lifted, color(FOAM), foam.mul(0.9))
  })() as N
  const lakeBody = calm ? calm.body(aboveBody, depth, foam) : aboveBody
  const above = calm && glacialGravel ? calm.gravel(lakeBody, p.xz, depth, path, toEye, dist, foam, glacialGravel)
    : clearLook ? clearLook.gravel(lakeBody, p.xz, depth, path, toEye, dist, foam) : aboveBody

  // Seen from below (#785, underside.ts): the waves' normal plus the underside's own capillary and
  // wind ripples, Snell's window from the critical angle with exact Fresnel, the refracted sky inside
  // it and the water below mirrored outside. Ripples are worked out once, for underside pixels only,
  // and also bend the captured sky seen through the window (refractThrough below).
  const undersideRipple = Fn(() => {
    const out = vec3(0).toVar()
    If(faceDirection.lessThan(0), () => {
      out.assign(undersideRippleSlope(p, seaNoiseTime, { x: sx, z: sz }, rippleStrength, chopStrength, footprint))
    })
    return out
  })().toVar()
  const underside = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(faceDirection.lessThan(0), () => {
      const usx = sx.add(undersideRipple.x), usz = sz.add(undersideRipple.y)
      const underNormal = vec3(usx.negate(), 1, usz.negate()).mul(inverseSqrt(usx.mul(usx).add(usz.mul(usz)).add(1)))
      out.assign(undersideShade({
        lookUp: toCam.negate().mul(invDist), normal: underNormal,
        critCos: underTirCos, minEdge: underMinEdge, pixelCos: footprint.mul(invDist).add(undersideRipple.z),
        sunDir, sunCol: sunLightCol, ...undersideLighting(shallowColour, deepColour, !!(calm || clearLook)),
      }))
    })
    return out
  })().toVar()
  const below = underside.rgb
  const window = underside.w
  // Guard above-water albedo behind faceDirection > 0 so underwater underside pixels skip lagoon/foam color math.
  // The land's and cloud deck's shadows on the water (terrainShade.ts, cloudShadow.ts): omitted at compile
  // time when off (one-way latch in prepareQuality rebuilds cleanly if enabled later).
  let landInGraph = Number(landShadow.value) > 0
  let cloudsInGraph = Number(weatherCloudShadows.value) > 0
  let refractInGraph = midPassCopyAllowed()
  function prepareQuality(): void {
    const wantLand = !landInGraph && Number(landShadow.value) > 0
    const wantClouds = !cloudsInGraph && Number(weatherCloudShadows.value) > 0
    const wantRefract = !refractInGraph && midPassCopyAllowed()
    const wantFoam = !!localFoam && qualityLevel.value >= 3
    if (wantLand || wantClouds || wantRefract || foamInGraph !== wantFoam) {
      foamInGraph = wantFoam
      if (wantLand) landInGraph = true
      if (wantClouds) cloudsInGraph = true
      if (wantRefract) refractInGraph = true
      material.needsUpdate = true
    }
  }
  // The builder cache retains the mode and wave bindings from the first material it builds.
  // The apron and inland meshes can have identical layouts, so include the surface mode in
  // their builder keys. Otherwise the river can render with the apron’s sea mode and waves.
  material.customProgramCacheKey = () => `water:${variant}:${cloudsInGraph ? 1 : 0}:${landInGraph ? 1 : 0}:${refractInGraph ? 1 : 0}${clearLook ? ':alpine-lake' : ''}${calmLake ? ':calm' : ''}${still ? ':still' : ''}${foamInGraph ? ':shore' : ''}`
  const landLit = Fn((_: unknown[], _builder: unknown) => {
    if (!landInGraph) return float(1)
    const out = float(1).toVar()
    If(landShadowNow.greaterThan(0.001).and(faceDirection.greaterThan(0)), () => { out.assign(landSunlight(p)) })
    return out
  })().toVar()
  const waterCloudLit = Fn((_: unknown[], _builder: unknown) => {
    if (!cloudsInGraph) return float(1)
    const out = float(1).toVar()
    If(faceDirection.greaterThan(0), () => { out.assign(cloudShade()) })
    return out
  })().toVar()
  material.colorNode = Fn(() => {
    // Anchor shared wave/foam/grazing/lighting/lens-medium vars at top-level flow before any
    // faceDirection branch so colorNode, opacityNode, normalNode, roughnessNode, emissiveNode,
    // water fog, and refractThrough reuse ONE evaluation instead of re-emitting them in every If().
    const anchor = near
      .add(contactSpan)
      .add(toShore)
      .add(fpGone)
      .add(invFpSpan)
      .add(farBreak)
      .add(farNoise.x)
      .add(pushLo)
      .add(pushMid)
      .add(swellKeep)
      .add(chopKeep)
      .add(upNormal.x)
      .add(slopeAaCov.x)
      .add(waveCov.x)
      .add(tiltedNormal.x)
      .add(surfFrag.x)
      .add(surfFrag.z)
      .add(surfFrag.w)
      .add(lost)
      .add(crestN)
      .add(foam)
      .add(shoreClear)
      .add(rx)
      .add(grazingHere)
      .add(path)
      .add(landLit)
      .add(waterCloudLit)
      .add(underside.w)
      .add(seaUnderAtLensVar)
      .mul(0)
    const out = vec3(anchor, anchor, anchor).toVar()
    // The water takes no cast shadows, so the sun's light on its body cannot be shaded on its
    // own. A cloud's shadow takes WATER_BODY_SUN of its shade off the body's colour instead: the
    // share of the body's light that is the sun's by day (weather/cloudShadow.ts).
    If(faceDirection.greaterThan(0), () => { out.assign(vec3(above).mul(landLit.oneMinus().mul(LAND_SHADE_SEA - 1).add(1)).mul(float(1).sub(float(1).sub(waterCloudLit).mul(WATER_BODY_SUN)))) })
    return out
  })()
  // Legacy sun-path glow: compiled only when `?waterLean=0` selects pre-LEAN fallback.
  // When LEAN is active (default), sun specular is unified inside WaterLightingModel.direct()
  // with zero double-counting and zero 3D Simplex noise calls (`gWave1`, `gWave2`).
  const sunPathGlow = leanOn ? vec3(0) : Fn((_: unknown[], builder: N) => {
    const out = vec3(0).toVar()
    // sunDir is already unit-length on CPU; also skip underwater back-face pixels completely.
    If(faceDirection.greaterThan(0).and(sunDir.y.greaterThan(0.001)).and(sunPathStrength.greaterThan(0.001)).and(glitter.greaterThan(0.001)), () => {
      const viewDir = toCam.mul(invDist).toVar()
      const hRaw = sunDir.add(viewDir).add(vec3(0, 1e-4, 0)).toVar()
      const vhX = viewDir.x.add(1e-4).toVar(), vhZ = viewDir.z.add(1e-5).toVar()
      // Exact squared-norm test: |H.z * viewHoriz.x - H.x * viewHoriz.y| < crossWidth
      // iff |hRaw.z * vhX - hRaw.x * vhZ|^2 < crossWidth^2 * |hRaw|^2 * |vh|^2.
      // Skips both normalize() inverseSqrts on >90% of daytime ocean pixels outside the glitter column.
      const crossNum = abs(hRaw.z.mul(vhX).sub(hRaw.x.mul(vhZ))).toVar()
      const hRawSq = max(hRaw.dot(hRaw), float(1e-12)).toVar()
      const vhSq = max(vhX.mul(vhX).add(vhZ.mul(vhZ)), float(1e-12)).toVar()
      const crossWidth = float(0.045).add(foam.mul(0.03)).toVar()
      If(crossNum.mul(crossNum).lessThan(crossWidth.mul(crossWidth).mul(hRawSq).mul(vhSq)), () => {
        const invH = inverseSqrt(hRawSq).toVar()
        const gWave1 = waterNoise3DFn(vec3(p.x.mul(0.45).add(time.mul(0.55)), p.z.mul(0.45).sub(time.mul(0.4)), time.mul(0.25))).toVar()
        const gWave2 = waterNoise3DFn(vec3(p.x.mul(1.9).sub(time.mul(0.7)), p.z.mul(1.9).add(time.mul(0.6)), time.mul(0.35))).toVar()
        const depthMask = mix(riverFade, shoreClear, waterModeU.x)
        if (useShaderF16(builder)) {
          enableF16(builder)
          out.assign(waterSunPathCoreF16({
            hRaw, invH, vhSq, crossNum, crossWidth, upNormal, dist, gWave1, gWave2,
            grazingHere, foam, depthMask, glitter, sunPathStrength, sunPathParams,
            sunLightCol, dayAt: daylightAt(positionWorld, float(1)), landLit, waterCloudLit,
          }))
        } else {
          const H = hRaw.mul(invH).toVar()
          const facetNormal = vec3(upNormal).toVar()
          If(dist.lessThan(950), () => {
            const glintFade = float(1).toVar()
            If(dist.greaterThan(220), () => { glintFade.assign(invHermite(dist, 220, 1 / 730)) })
            facetNormal.assign(normalize(upNormal.add(vec3(gWave1.mul(0.08).add(gWave2.mul(0.05)).mul(glintFade), 0, gWave2.mul(0.08).sub(gWave1.mul(0.05)).mul(glintFade)))))
          })
          const hDotN = max(H.dot(facetNormal), float(0)).toVar()
          If(hDotN.greaterThan(0.001), () => {
            const crossLobe = float(1).sub(smoothstep(0, 1, crossNum.mul(invH).mul(inverseSqrt(vhSq)).div(crossWidth)))
            const alongLobe = hDotN.pow(sunPathParams.y)
            const sparkleNoise = gWave1.add(gWave2).mul(0.25).add(0.5).clamp(0, 1).toVar()
            const sp2 = sparkleNoise.mul(sparkleNoise).toVar()
            const sparkle = sp2.mul(sp2).mul(sp2).mul(2.8).add(0.32)
            const grazingAbove = abs(grazingHere).min(1)
            const fr1 = float(1).sub(grazingAbove).toVar()
            const fr2 = fr1.mul(fr1).toVar()
            const fresnelAbove = fr2.mul(fr2).mul(fr1).mul(0.98).add(0.02)
            const foamMask = float(1).sub(foam.mul(0.85)).max(0)
            const sunPathScalar = crossLobe.mul(alongLobe).mul(sparkle).mul(fresnelAbove).mul(foamMask).mul(depthMask).mul(glitter).mul(sunPathStrength).mul(sunPathParams.x)
            out.assign(sunLightCol.mul(sunPathScalar.mul(sunPathParams.z).min(3.5).mul(sunPathParams.w)).mul(daylightAt(positionWorld, float(1))).mul(landLit.mul(landLit)).mul(waterCloudLit))
          })
        }
      })
    })
    return out
  })()
  // Light through a crest (issue 442, opticalLook.ts): the sun's light in the water's shallow colour,
  // where the view looks across the waves toward a low sun. Nothing with water.opticalLook off, at
  // night, down-sun, or on water that is not a crest: one uniform and three tests skip it.
  const sunLowShare = uniform(0).setGroup(renderGroup).onRenderUpdate(() => sssSunShare(sunDir.value.y))
  const crestLight = Fn((_: unknown[], builder: N) => {
    const out = vec3(0).toVar()
    const effSunLow = max(sunLowShare, surfFrag.z.mul(0.42)).toVar()
    If(opticalOn.greaterThan(0.5).and(effSunLow.greaterThan(0.001)).and(faceDirection.greaterThan(0)).and(crestN.greaterThan(SSS_CREST[0])), () => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        out.assign(waterCrestLightF16({
          toCam, invDist, sunDir, upNormal, crestN, sunLowShare: effSunLow,
          shallowCol: shallowColour, sunLightCol, dayAt: daylightAt(positionWorld, float(1)),
          landLit, waterCloudLit, foam,
        }))
      } else {
        const viewDir = toCam.mul(invDist)
        const against = viewDir.dot(sunDir.add(upNormal.mul(SSS_NORMAL_BEND)).normalize().negate()).max(0).toVar()
        If(against.greaterThan(0.2), () => {
          const a2 = against.mul(against).toVar()
          const thin = hermite(crestN, SSS_CREST[0], 1 / (SSS_CREST[1] - SSS_CREST[0]))
          out.assign((shallowColour as Sum).mul(sunLightCol as Sum).mul(a2.mul(a2).mul(thin).mul(effSunLow).mul(SSS_GAIN)).mul(daylightAt(positionWorld, float(1))).mul(landLit).mul(waterCloudLit).mul(float(1).sub(foam.mul(0.85)).max(0)))
        })
      }
    })
    return out
  })()
  // The sun's (or the night key's) glint and crest light are drawn as emission but are reflected
  // light: deep in a cave the water cannot see the sky they come from (#715). 1 outside a cave.
  const glint = calm ? sunPathGlow.mul(calm.glint(depth, lakeGust)) : clearLook ? sunPathGlow.mul(clearLook.glint) : sunPathGlow
  // Light scattered inside aerated water persists on the shaded side of the ravine.
  const sprayLight = aerationLight(foam, current, liquidDaylightNode)
  const contactLight = (gap: THREE.Node<'float'>) => {
    // A narrow bright reflection just inside the wet edge with a wider
    // shoulder on its water side. Keep both resolved on a grazing sight line.
    const reflected = vec3(0).toVar()
    If(gap.greaterThan(0).and(gap.lessThan(.20)).and(contactSpan.lessThan(.20)), () => {
      // Local wavelets bend the lip and break the bright line into glints.
      // Evaluate the extra noise only within reach of the contact band.
      const wave = waterNoise3DFn(vec3(p.xz.mul(5.2), time.mul(.82))).toVar()
      const width = contactSpan.clamp(.018, .046).mul(wave.mul(.27).add(1))
      const d = gap.div(width).toVar()
      const lip = smoothstep(.08, .85, d).mul(smoothstep(.85, 1.85, d).oneMinus())
      const shoulder = smoothstep(.3, 1, d).mul(smoothstep(1, 3.4, d).oneMinus())
      const fade = smoothstep(.06, .20, contactSpan).oneMinus()
      const sparkle = upNormal.dot(toEye).abs().oneMinus().clamp(0, 1)
      const day: THREE.Node<'float'> = daylightAt(p, float(1))
      const glints = smoothstep(-.35, .42, wave).mul(.98).add(.25)
      const band = lip.mul(glints).add(shoulder.mul(.14))
      const gain = band.mul(fade).mul(meniscus).mul(waterModeU.y.oneMinus()).mul(sparkle.mul(.86).add(.57))
      reflected.assign(sunLightCol.mul(gain).mul(landLit).mul(waterCloudLit).mul(day))
    })
    return reflected
  }
  const bankLight = Fn(() => {
    const light = vec3(0).toVar()
    If(meniscus.greaterThan(0).and(waterSceneCopy.lessThan(.5)), () => {
      light.assign(contactLight(toShore))
    })
    return light
  })()
  const aboveLight = glint.add(crestLight).add(sprayLight).add(bankLight)
  // Phase 1A (#1431): unified analytical LEAN directional-sun specular injected into
  // WaterLightingModel.direct() so directional sun specular is never double-counted with GGX.
  const leanSunSpec = Fn(() => {
    const out = vec3(0).toVar()
    If(faceDirection.greaterThan(0).and(sunDir.y.greaterThan(0.001)), () => {
      const glitterSoft = float(1).sub(glitter).mul(0.035)
      const foamVar = foam.mul(foam).mul(0.12)
      // A pitching sheet scatters the sun across many more directions
      // than a level pool. Spread the reflection and soften its peak.
      const tumble = smoothstep(0.03, 0.32, current)
      const extraFloor = float(LEAN_SOLAR_VARIANCE).add(glitterSoft).add(foamVar).add(tumble.mul(0.03)).toConst()
      const finalCov = waveCov.add(vec3(extraFloor, extraFloor, 0)).toVar()
      if (glacialGravel) {
        If(glacialGravel.greaterThan(0.5), () => {
          const rCeil = calmLakeOptics.roughnessCeiling(lakeGust).toConst()
          const aCeil = rCeil.mul(rCeil)
          const maxTrace = max(aCeil.mul(aCeil).mul(2), float(0.0002))
          const tr = max(finalCov.x.add(finalCov.y), float(1e-6))
          finalCov.mulAssign(min(float(1), maxTrace.div(tr)))
        })
      }
      const depthMask = mix(riverFade, shoreClear, waterModeU.x)
      const foamMask = float(1).sub(float(foam).mul(0.85)).max(0)
      const sunGain = mix(float(0.25), float(1), sunPathStrength.clamp(0, 1)).mul(max(sunPathStrength, float(1)))
      const lakeMod = float(calm ? calm.glint(depth, lakeGust) : clearLook ? clearLook.glint : 1)
      const mask = foamMask.mul(depthMask).mul(sunGain).mul(lakeMod).mul(float(landLit).mul(float(landLit))).mul(float(waterCloudLit))
      const glintNormal = calm ? lakeNormal : surfaceNormal
      const glintSlope = vec2(glintNormal.x.negate(), glintNormal.z.negate()).div(max(glintNormal.y, float(0.05)))
      out.assign(leanSunSpecular({
        viewDir: toEye, sunDir, slope: glintSlope, cov: finalCov,
        sunCol: sunLightCol, mask, sunMax: sunPathParams.z, invSunMax: sunPathParams.w,
      }).mul(caveSkyAccess(positionWorld)).mul(mix(1, 0.045, tumble)))
    })
    return out
  })()
  const lightingOptions: WaterLightingOptions = leanOn
    ? { leanSunSpec, fresnelComp: calm ? undefined : fresnelComp }
    : {}
  useWaterLighting(material, lightingOptions)
  if (calm && glacialGravel) {
    const cosine = lakeNormal.dot(toEye).clamp(0, 1).toVar()
    const ray = lakeNormal.mul(cosine.mul(2)).sub(toEye).toVar()
    const land = calm.landscape(p, ray, xz => {
      const packed = bedMap.sample(xz.mul(bedFrame.x).add(bedFrame.y.add(0.5))).level(float(0)).rg
      return packed.add(vec2(bedFrame.z, 0))
    }, sunDir, sunLightCol, false, glacialGravel, grazingHere.sub(toEye.y), ray.y,
      running.mul(resolved(0.55).oneMinus().mul(0.1).add(0.03)))
    // Replace the masked sky reflection with the light returned by the valley.
    // The reflected component is independent of the water column's extinction.
    const strength = uniform(waterReflection.value).setGroup(renderGroup).onRenderUpdate(() => waterReflection.value)
    const fresnel = calm.fresnel(cosine, depth, float(1))
    const gain = strength.mul(fresnel).mul(float(1).sub(foamOpacity)).mul(daylightAt(p, float(1)))
    // Even falling water rolls sideways. Keep the sky glints on that sheet,
    // but a mirror tipped over the bank cannot reflect the opposite shore.
    const landReflection = land.rgb.mul(gain).mul(caveSkyAccess(positionWorld)).mul(rolled!.oneMinus())
    // Mask the reflected sky in the lighting model. Using material AO here also
    // darkens indirect diffuse across the lake wherever the terrain trace hits.
    material.setupLightingModel = () => new class extends WaterLightingModel {
      constructor() { super(lightingOptions) }
      override indirect(builder: THREE.NodeBuilder): void {
        super.indirect(builder)
        const { indirectSpecular } = (builder.context as { reflectedLight: { indirectSpecular: N } }).reflectedLight
        If(faceDirection.greaterThan(0), () => {
          indirectSpecular.assign(indirectSpecular.mul(land.w.mul(calmLakeOptics.skyGlare)).add(landReflection))
        })
      }
    }()
  }
  // What the surface mirrors, kept apart from the water's body for the composite below.
  const mirrored = property('vec3', 'waterMirrored') as N
  // Screen-space reflections (ssr.ts, #762): where the reflected ray, bent by the ripples, passes
  // behind something drawn above the water, the water mirrors that pixel of the frame copy
  // instead of the sky (or a calm lake's traced shore). Compiled only beside the refraction
  // copies (desktop WebGPU from Medium; phones draw mobileSea.ts), switched by water.ssr.
  {
    const ssrOn = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (Number(waterSsr.value) > 0.5 ? 1 : 0))
    const ssrStrength = uniform(waterReflection.value).setGroup(renderGroup).onRenderUpdate(() => waterReflection.value)
    const reflectNormal = calm ? lakeNormal : tiltedNormal
    const copies = sceneCopyNodes()
    const baseModel = material.setupLightingModel
    material.setupLightingModel = function withScreenReflections(this: unknown, builder: THREE.NodeBuilder) {
      const model = (baseModel as (this: unknown, b: THREE.NodeBuilder) => THREE.LightingModel).call(this, builder) as THREE.LightingModel & { indirect(b: THREE.NodeBuilder): void; finish(b: THREE.NodeBuilder): void }
      const inner = model.indirect.bind(model), finish = model.finish.bind(model)
      model.finish = (b: THREE.NodeBuilder) => {
        finish(b)
        // The render's lightsNode is absent from three's TS declarations (see wetSurface.ts).
        if (refractInGraph) mirrored.assign((b as unknown as { lightsNode: { totalSpecularNode: N } }).lightsNode.totalSpecularNode)
      }
      model.indirect = (b: THREE.NodeBuilder) => {
        inner(b)
        if (!refractInGraph) return
        const { indirectSpecular } = (b.context as { reflectedLight: { indirectSpecular: N } }).reflectedLight
        // Off Alpine a stream mirrors only the sky: broken water shows no single object, and each ripple
        // that found the hillside instead cut a hard dark hole in the shine.
        If(faceDirection.greaterThan(0).and(waterSceneCopy.greaterThan(0.5)).and(ssrOn.greaterThan(0.5)).and(calm ? running.greaterThan(-1) : running.lessThan(0.5)), () => {
          const cosine = reflectNormal.dot(toEye).clamp(0, 1).toVar()
          const rayWorld = reflectNormal.mul(cosine.mul(2)).sub(toEye).normalize().toVar()
          If(rayWorld.y.greaterThan(0.002), () => {
            const rayView = cameraViewMatrix.mul(vec4(rayWorld, 0)).xyz.normalize()
            const surfaceY = cameraWorldMatrix.mul(vec4(positionView, 1)).y
            const hit = traceReflection(positionView, rayView, surfaceY, copies.colour, copies.depth).toVar()
            If(hit.w.greaterThan(0.001), () => {
              const fresnel = calm
                ? calm.fresnel(cosine, depth, float(1))
                : float(0.02).add(float(1).sub(cosine).pow(5).mul(0.98))
              const gain = ssrStrength.mul(fresnel).mul(float(1).sub(foamOpacity))
              // A single dark bank hit must not cut a hole in the whole sea lobe.
              const weight = calm ? hit.w : seaReflectionWeight(hit.w, waveCov.x.add(waveCov.y).mul(waterModeU.x))
              indirectSpecular.assign(mix(indirectSpecular, hit.rgb.mul(gain), weight))
            })
          })
        })
      }
      return model
    } as typeof material.setupLightingModel
  }
  // The open sky this water sees, read once before its light is worked out and used twice.
  const skyOpen = property('float', 'waterSkyOpen') as N
  material.emissiveNode = select(faceDirection.greaterThan(0), aboveLight.mul(skyOpen), below)
  // Water deep in a cave never goes black: the rock's least light (light.caveMinimum, #1555) is the floor of its finished light. Not an
  // addition, which greyed the water by day. Nothing in the open, nor for the side seen from below.
  const finishedLight = material.setupLighting
  material.setupLighting = function caveFlooredLighting(this: THREE.NodeMaterial, builder) {
    skyOpen.assign(caveSkyAccess(positionWorld))
    const light = vec3(finishedLight.call(this, builder) as N)
    return max(light, caveMinimumRadiance.mul(mix(CAVE_MIN_EDGE, 1, grazingHere).mul(caveInside(skyOpen)).mul(max(faceDirection, 0))))
  }
  // The captured hull and sky already took the water column's extinction. Only the
  // interface contributes here; beyond the critical angle none of the captured sky transmits.
  // The underside only exists for a camera in the water; from above it would be the far sea
  // turning away past the horizon, drawn as a flat slab in front of the sky.
  // By the Intermediate Value Theorem on a single-valued wave heightfield, rays starting in
  // water only meet back-facing (faceDirection < 0) undersides first and rays starting in air
  // only meet front-facing (faceDirection > 0) tops first. Because the water sheet draws with
  // depthWrite = false, mask both faces symmetrically against the per-pixel medium so submerged
  // cameras never see distant outside wave tops through the underside while split-waterline
  // frames keep each face visible on its own side (#702).
  // In a seabed dome (#542) the camera is under the sea and above the moonpool at once: each pixel
  // of a surface is then seen from the side the camera is on, by height (step: 1 when above it).
  const inWaterSurface = mix(mediumHere(cameraInWaterNode, 1), float(1).sub(step(positionWorld.y, cameraPosition.y)), cameraInPocketNode)
  const inAirSurface = float(1).sub(inWaterSurface)
  const inUndersideSurface = undersideVisibility(inWaterSurface)
  material.opacityNode = Fn(() => {
    const out = float(0).toVar()
    If(faceDirection.greaterThan(0), () => {
      If(waterSceneCopy.lessThan(0.5), () => { out.assign(surfaceOpacity.mul(inAirSurface)) })
        .Else(() => { out.assign(inAirSurface) })
    }).Else(() => {
      const underOp = mix(float(1), underWindowOpacity, window)
      if (refractInGraph) {
        If(waterSceneCopy.lessThan(0.5), () => { out.assign(underOp.mul(inUndersideSurface)) })
          .Else(() => { out.assign(underOp) })
      } else {
        out.assign(underOp.mul(inUndersideSurface))
      }
    })
    return out
  })()
  // Glassy close up; rougher with distance, where many unresolved facets share a pixel and
  // a mirror would sparkle and alias.
  // Seen from below the surface is not a sky mirror (Snell's window above is the sky): fully
  // rough there, so the full-strength reflection capture cannot light the underside.
  // Specular anti-aliasing (Kaplanyan and Tokuyoshi's normal-variance kernel): where the normal
  // turns quickly from one pixel to the next, a sharp highlight would alias into rows even though
  // each wave is resolved (the Foreman, on the low-sun frames: "a scanline pattern"). The normal's
  // screen-space variance widens the highlight by exactly what one pixel spans, capped.
  const nx = dFdx(upNormal).toVar(), ny = dFdy(upNormal).toVar()
  material.roughnessNode = Fn((_: unknown[], builder: N) => {
    const out = float(1).toVar()
    If(faceDirection.greaterThan(0), () => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        out.assign(waterRoughnessF16({
          nx, ny, wLo, farBreak, seaWindStrength, patchiness, foam, rx, lost,
        }))
      } else {
        const kernel = nx.dot(nx).add(ny.dot(ny)).mul(SPECULAR_AA_VARIANCE * 2).min(SPECULAR_AA_MAX)
        // The widest band also moves the roughness a little: wind slicks and ruffled water, by the wind and its patchiness.
        const slick = wLo.mul(farBreak.min(1)).mul(seaWindStrength).mul(patchiness).mul(SLICK_ROUGHNESS)
        out.assign(filteredRoughness(float(0.05).add(foam.mul(0.6)).add(abs(rx).mul(0.03)).add(slick).max(0.02), lost.add(kernel)))
      }
      // The chop too fine to draw blurs what a stream mirrors.
      if (!calm) out.assign(out.max(running.mul(0.4)))
      if (glacialGravel) If(glacialGravel.greaterThan(0.5), () => { out.assign(mix(out.min(calmLakeOptics.roughnessCeiling(lakeGust)), out.max(0.22), current)) })
    })
    return out
  })()
  // Roughness alone still lets the capture light the underside as a blurred blue sky. Under
  // water the surface outside Snell's window reflects the dark water below, so occlude nearly
  // all ambient and reflected light there and leave the top exactly as it is.
  material.aoNode = select(faceDirection.greaterThan(0), float(1), float(0.1))

  configureWaterFog(material)
  // From Medium up, what lies under the surface wobbles with it (refraction.ts).
  // Colour lost with depth (issue 442, opticalLook.ts): what each channel of the bed loses beyond the
  // shipped, even attenuation. The channel the deep water is strongest in loses nothing more.
  const absorbRatesValue = new THREE.Vector3()
  const absorbRatesU = uniform(absorbRatesValue).setGroup(renderGroup).onRenderUpdate(() => {
    const d = deepColour.value as THREE.Color, most = Math.max(d.r, d.g, d.b)
    const rate = (c: number) => (most > 1e-6 ? ABSORB_SPREAD * (1 - Math.min(1, Math.max(0, c / most))) : 0)
    const k = -CLARITY_TENTH / Math.max(1e-4, waterClarity.value)
    return absorbRatesValue.set(rate(d.r) * k, rate(d.g) * k, rate(d.b) * k)
  })
  const absorbExtra = Fn(([distance]: [N]) => {
    const out = vec3(1).toVar()
    const opticalDistance = clearLook ? distance.mul((calm ?? clearLook).extinction) : distance
    If(opticalOn.greaterThan(0.5), () => { out.assign(exp(absorbRatesU.mul(opticalDistance))) })
    return out
  })
  // A fall is a thin sheet, however long the sight line down it: its lip is not deep water.
  const sheet = (distance: N): N => rolled
    ? mix(distance, distance.min(0.5), rolled)
    : distance.min(mix(float(1e4), float(0.5), current))
  // A fading reflection gives its share back to the existing receiver.
  // Keep the same absolute cosine at sea and on level water.
  const throughAngle = rolled ? abs(opticalGrazing).max(rolled) : opticalGrazing
  // What a receiver marked in part is hidden by: a share of the cover, not of the metres, because water darkens so fast
  // with its depth that half the metres hide nearly all.
  const hiding = (distance: N, marked: N | undefined, cover: (metres: N) => N): N => least && marked
    ? mix(cover(distance), cover(distance.max(sightPath(least.min(20), grazingHere))), marked)
    : cover(distance)
  refractThrough(material, { x: sx.add(undersideRipple.x), z: sz.add(undersideRipple.y) }, depth, {
    marked: least !== undefined,
    opacity: (distance, marked) => hiding(distance, marked, metres => callWaterOpacity(float(0), foamOpacity, sheet(metres), extinction, throughAngle)),
    // What `least` hides it hides evenly: the light loses its colours to the water it really came through. By the
    // taken depth a pale shelf went through a glowing violet blue before it was gone.
    absorb: distance => absorbExtra(sheet(distance)),
    coverage: max(shoreClear, foamOpacity).mul(riverFade).mul(inAirSurface),
    // Keep the bed's shore coverage over a hull just under the surface.
    // Receiver distance still drives the light transmitted through it.
    coverageAt: (distance, marked) => max(max(shoreClear, hiding(distance, marked, metres => hermite(metres, 0, invShoreFade))), foamOpacity)
      .mul(inAirSurface)
      // Let the same shallow fringe vanish over refracted rock and on the phone.
      .mul(riverFade).mul(mix(1, smoothstep(0.004, calm ? 0.07 : 0.4, distance), running)),
    // A shallow stream bends its stones by the water it has, not by the sea's three metres.
    bendOver: mix(float(REFRACT_DEPTH), float(2), running),
    sheen: (opacity, under) => {
      // Off Alpine the mirror is rough, which would spread the sun's glint into pale petals: keep it under the sky's.
      const sheen = mirrored.add(glint).min(calm ? 1.5 : 0.16).mul(opacity.oneMinus()).mul(running).toVar()
      // Reuse the actual refracted rock, bank or hull. This sum takes shared air once
      // in refractThrough, after the copied receiver's air has been removed.
      If(meniscus.greaterThan(0), () => {
        sheen.addAssign(contactLight(under).mul(caveSkyAccess(positionWorld)).mul(opacity.oneMinus()))
      })
      return sheen
    },
    // The copied receiver already carries the projected light. Only contact shade and
    // absorption belong here, otherwise the same stone is lit twice.
    bedLight: (point, bedDepth, receiver) => {
      // A sloping bank seen through the ribbon can be above the water at
      // the refracted pixel. Measure the receiver, not the spline centre.
      const stream = running.toVar()
      const submerged = p.y.sub(point.y).min(bedDepth).max(0).toVar()
      // Past the stones the ground is drawn as meadow (riverBed.ts). Under a stream it is still
      // gravel, so take the green out of whatever turf shows through, and leave rock and snow alone.
      // Grey granite silt is Alpine's; elsewhere it is olive mud, which sits in a green world.
      const silt = calm ? vec3(1.16, 0.98, 0.74) : vec3(0.93, 0.89, 0.5)
      const luma = receiver.dot(vec3(0.2126, 0.7152, 0.0722)).toVar()
      const turf = receiver.g.sub(receiver.r.max(receiver.b)).div(receiver.g.max(0.001)).mul(3.5).clamp(0, 1)
      receiver.assign(mix(receiver, silt.mul(luma), turf.mul(stream).mul(smoothstep(0.02, 0.3, submerged))))
      // The middle of the channel cools a little with depth, as river water does.
      receiver.mulAssign(mix(vec3(1), vec3(0.7, 0.84, 0.84), smoothstep(0.05, 1.3, submerged).mul(stream)))
      // Light scattered in the thin curtain over the shaded bed. Retain the
      // detail in the sampled stone, including at the foot of the fall.
      if (rolled) receiver.addAssign(vec3(0.029, 0.085, 0.061).mul(rolled).mul(liquidDaylightNode))
      const contact = mix(float(CONTACT_FLOOR), float(1), smoothstep(0.02, CONTACT_DEPTH, submerged))
      return mix(contact, float(1), stream)
    },
  }, () => refractInGraph)
  // The waterline check (drawnSurface.ts waterlineProbe): mode 2 marks the sea's fragments at
  // the near plane, the drawn edge of the water on the lens, as opaque green below bloom
  // threshold so ACES tone mapping, refraction and fog never wash it white or spread it.
  const atCut = positionView.z.negate().lessThan(cameraNear.mul(1.02))
  const probeCut = waterlineProbe.equal(2).and(atCut)
  type OutputSetup = (this: unknown, builder: unknown, output: THREE.Node) => THREE.Node
  const matOut = material as unknown as { setupOutput: OutputSetup }
  const prevOutput = matOut.setupOutput ?? Object.getPrototypeOf(material).setupOutput
  matOut.setupOutput = function probeOutput(builder, output) {
    const colour = prevOutput.call(this, builder, glacialSurface(output, faceDirection.greaterThan(0))) as THREE.Node<'vec4'>
    const out = variant === 'singing-sea' || variant === 'singing-river' ? songLight(colour, uIsSea) : colour
    // Last of all, the dry inside of the player's cockpit: those fragments are not drawn (vehicleCutout.ts).
    return cutCockpit(select(probeCut, vec4(0, 2.2, 0, 1), out), positionWorld)
  }

  let wasEmptyField = false
  const DEFAULT_WAVELENGTH = (Math.PI * 2) / 1e-4
  let lastSunX = NaN, lastSunY = NaN, lastSunZ = NaN
  let lastSunR = NaN, lastSunG = NaN, lastSunB = NaN
  const cachedKx = new Float64Array(WAVE_COUNT).fill(NaN)
  const cachedKz = new Float64Array(WAVE_COUNT).fill(NaN)
  const cachedK = new Float64Array(WAVE_COUNT)
  const cachedLen = new Float64Array(WAVE_COUNT).fill(DEFAULT_WAVELENGTH)

  return {
    material,
    ...(canopyBed || localFoam ? { setCanopy(data: CanopyWorld) {
      canopyBed?.setCanopy(data)
      localFoam?.setWorld(data)
    } } : {}),
    setColours(shallow: number, deep: number) {
      shallowColour.value.setHex(shallow)
      deepColour.value.setHex(deep)
    },
    setBed(bed: WaterBed) {
      localFoam?.setBed(bed)
      if (canopyBed) canopyBed.setBed(bed)
      else bedMap.value = bed.texture
      const w = bed.texture.image.width
      bedFrame.value.set(1 / bed.size, 0.5 / w, bed.reference, w)
    },
    setIceLine(line: number) { inlandIce.value.set(Number.isFinite(line) ? 1 : 0, Number.isFinite(line) ? line : 0) },
    setEnvironment(texture: THREE.Texture | null) {
      material.envMapIntensity = waterReflection.value
      if (material.envMap === texture) return
      // Null to a capture happens once, at load; the capture target is reused afterwards.
      material.envMap = texture
      material.needsUpdate = true
    },
    setSun(dir: THREE.Vector3, lightColor: THREE.Color) {
      if (
        dir.x === lastSunX && dir.y === lastSunY && dir.z === lastSunZ
        && lightColor.r === lastSunR && lightColor.g === lastSunG && lightColor.b === lastSunB
      ) return
      lastSunX = dir.x; lastSunY = dir.y; lastSunZ = dir.z
      lastSunR = lightColor.r; lastSunG = lightColor.g; lastSunB = lightColor.b
      sunDir.value.copy(dir).normalize()
      sunLightCol.value.copy(lightColor)
      computeSunPathParams(sunDir.value.y, sunLightCol.value, sunPathParams.value)
    },
    setWaveSource(next: WaveSource | null) { source = next; wasEmptyField = false },
    prepareQuality,
    update(l: number) {
      level.value = l
      prepareQuality()
      // Whatever field this body was given (the sea's by default), or flat.
      const field = source?.() ?? null
      if (!field) {
        if (wasEmptyField) return
        wasEmptyField = true
        surfActive.value = 0
        for (let i = 0; i < WAVE_COUNT; i++) {
          waveVecs[i].set(0, 0, 0, 0)
          waveMetaVecs[i].set(0, 0, DEFAULT_WAVELENGTH, 0)
          cachedKx[i] = 0; cachedKz[i] = 0; cachedK[i] = 0; cachedLen[i] = DEFAULT_WAVELENGTH
        }
        anySwell.value = 0
        ampTotal.value = 0
        invAmpTotal.value = 1000
        shoalDepth.value = 1
        invShoalDepth.value = 1
        shoalFloor.value = 0
        invShoalLip.value = 1000
        return
      }
      wasEmptyField = false
      let total = 0
      let shadeTotal = 0
      const comps = field.components
      for (let i = 0; i < WAVE_COUNT; i++) {
        const c = comps[i]
        if (c) {
          const kx = c.kx, kz = c.kz
          const geo = c.active !== false ? c.amplitude : 0
          let k: number, wLen: number
          if (kx === cachedKx[i] && kz === cachedKz[i]) {
            k = cachedK[i]; wLen = cachedLen[i]
          } else {
            const kSq = kx * kx + kz * kz
            k = kSq > 0 ? Math.sqrt(kSq) : 0
            wLen = k > 1e-4 ? (Math.PI * 2) / k : DEFAULT_WAVELENGTH
            cachedKx[i] = kx; cachedKz[i] = kz; cachedK[i] = k; cachedLen[i] = wLen
          }
          waveVecs[i].set(kx, kz, c.phase, geo)
          waveMetaVecs[i].set(c.amplitude, k, wLen, k > 1e-4 ? 1 / k : 0)
          total += geo
          shadeTotal += c.amplitude
        } else {
          waveVecs[i].set(0, 0, 0, 0)
          waveMetaVecs[i].set(0, 0, DEFAULT_WAVELENGTH, 0)
          cachedKx[i] = 0; cachedKz[i] = 0; cachedK[i] = 0; cachedLen[i] = DEFAULT_WAVELENGTH
        }
      }
      anySwell.value = total + shadeTotal
      ampTotal.value = total
      invAmpTotal.value = 1 / Math.max(total, 0.001)
      const sDepth = Math.max(1e-3, field.shoalDepth)
      shoalDepth.value = sDepth
      invShoalDepth.value = 1 / sDepth
      shoalFloor.value = field.shoalFloor ?? 0
      invShoalLip.value = 1 / Math.max(1e-3, field.shoalLip ?? 1e-3)
      if (mode === 'sea') {
        surfActive.value = packSurfUniformFrame(waterTime(), worldGravity.value, waterSeaFrozen.value, false, surfGeomVecs, surfDirVecs, surfPhaseVecs, surfWorld.value, waveScale())
      } else {
        surfActive.value = 0
      }
    },
  }
}

/** Metres between cross sections of a river ribbon by default: fine enough for falls. */
const RIVER_STEP = 3
/** Highest a ribbon edge may stand above the bank under it, metres. */
const RIVER_EDGE_CLEARANCE = 0.25
/**
 * How far the drawn ribbon reaches past the river's own width on each side, metres
 * (volcanics.ts builds it `r.width + 1.5` wide): a skirt that tucks into the banks.
 */
export const RIVER_SKIRT = 0.75
/** Metres either side of a point over which a river's slope is compared, for where it breaks. */
const RIVER_CHURN_RUN = 6

/**
 * A straight ribbon edge can bridge a notch even when both ends are underground.
 * The difference between water and a heightfield triangle is linear. Its maximum
 * is therefore at an endpoint or a crossing of a grid line or cell diagonal.
 * Lower both ends by the worst excess. Later segments can only lower them further.
 */
function tuckRiverEdge(
  ground: { heightAt(x: number, z: number): number },
  positions: Float32Array, a: number, b: number, cell: number, floor: number,
): void {
  const x = positions[a], z = positions[a + 2], y = positions[a + 1]
  const dx = positions[b] - x, dz = positions[b + 2] - z, dy = positions[b + 1] - y
  let excess = 0
  function crossings(start: number, delta: number): void {
    const lo = Math.min(start, start + delta), hi = Math.max(start, start + delta)
    for (let k = Math.floor(lo / cell) + 1; k * cell < hi; k++) {
      const t = (k * cell - start) / delta
      const bed = ground.heightAt(x + t * dx, z + t * dz)
      excess = Math.max(excess, y + t * dy - bed + 0.3)
    }
  }
  crossings(x, dx)
  crossings(z, dz)
  crossings(x + z, dx + dz)
  if (excess > 0) {
    positions[a + 1] = Math.max(floor, y - excess)
    positions[b + 1] = Math.max(floor, positions[b + 1] - excess)
  }
}

/**
 * On the inside of a bend tighter than the river is wide, a line of vertices at one offset from the
 * centre runs backwards and loops over itself. Every quad in the loop lies on water already drawn, and
 * transparent water drawn three times is a pale triangle with straight edges (#816).
 * Trim the loop where the line crosses itself: its vertices all move to the crossing, which is as
 * far from both arms of the bend, where physics changes from one stretch to the next.
 * Returns, for each vertex, the row whose height and pattern it takes; the row itself off a loop.
 */
function trimRiverLoops(
  path: readonly { x: number; z: number; dx: number; dz: number; fall?: FallSection }[], cols: number, reach: number,
  xs: Float64Array, zs: Float64Array,
): Int32Array {
  const n = path.length, rows = new Int32Array(n * cols)
  for (let i = 0; i < n; i++) rows.fill(i, i * cols, (i + 1) * cols)
  for (let c = 0; c < cols; c++) {
    const at = (i: number) => i * cols + c
    const backwards = (i: number) => (xs[at(i + 1)] - xs[at(i)]) * (path[i + 1].x - path[i].x)
      + (zs[at(i + 1)] - zs[at(i)]) * (path[i + 1].z - path[i].z) < -1e-9
    for (let i = 0; i < n - 1; i++) {
      // A split curtain has its own columns. A downstream bend must
      // never borrow a flight sample for the tucked edge of the pool.
      if (path[i].fall || path[i + 1].fall || !backwards(i)) continue
      let end = i + 1
      // One loop may turn at several joints: take in every backward step within its reach.
      for (let k = end, run = 0; k < n - 1 && !path[k + 1].fall && run < reach; k++) {
        run += Math.hypot(path[k + 1].x - path[k].x, path[k + 1].z - path[k].z)
        if (backwards(k)) { end = k + 1; run = 0 }
      }
      let first = i
      for (let run = 0; first > 0 && !path[first - 1].fall && run < reach; first--) run += Math.hypot(path[first].x - path[first - 1].x, path[first].z - path[first - 1].z)
      let last = end
      for (let run = 0; last < n - 1 && !path[last + 1].fall && run < reach; last++) run += Math.hypot(path[last + 1].x - path[last].x, path[last + 1].z - path[last].z)
      let trimmed = false
      // The outermost crossing of the line before the loop with the line after it. It must close round
      // this very step: a loop further on is met in its turn.
      search: for (let a = first; a <= i; a++) {
        const ax = xs[at(a)], az = zs[at(a)], ux = xs[at(a + 1)] - ax, uz = zs[at(a + 1)] - az
        for (let b = last - 1; b > i && b > a + 1; b--) {
          const bx = xs[at(b)], bz = zs[at(b)], vx = xs[at(b + 1)] - bx, vz = zs[at(b + 1)] - bz
          const cross = ux * vz - uz * vx
          if (Math.abs(cross) < 1e-12) continue
          const s = ((bx - ax) * vz - (bz - az) * vx) / cross, t = ((bx - ax) * uz - (bz - az) * ux) / cross
          if (s < 0 || s > 1 || t < 0 || t > 1) continue
          const x = ax + ux * s, z = az + uz * s
          let row = a + 1, best = Infinity
          for (let k = a + 1; k <= b; k++) {
            const d = (path[k].x - x) ** 2 + (path[k].z - z) ** 2
            if (d < best) { best = d; row = k }
          }
          for (let k = a + 1; k <= b; k++) { xs[at(k)] = x; zs[at(k)] = z; rows[at(k)] = row }
          // Go on from the crossing: the next joint of a long curve may have a loop of its own.
          i = Math.max(i, b - 1)
          trimmed = true
          break search
        }
      }
      if (trimmed) continue
      // It backs up without crossing itself, where the river widens round a joint: hold it still
      // until it runs forward again.
      const x = xs[at(i)], z = zs[at(i)], row = rows[at(i)]
      let k = i + 1
      for (; k < n && !path[k].fall && (xs[at(k)] - x) * (path[k].x - path[i].x) + (zs[at(k)] - z) * (path[k].z - path[i].z) < 0; k++) {
        xs[at(k)] = x; zs[at(k)] = z; rows[at(k)] = row
      }
      i = Math.max(i, k - 2)
    }
  }
  return rows
}

/**
 * A ribbon at the river's true surface (`points[].y`), carrying for the water material: uv
 * (across in metres, along in metres), `groundHeight` (the bed under each vertex),
 * `flowSpeed` (m/s from Manning's formula, as the physics uses) and `slope` (fall over run).
 * The river is resampled every RIVER_STEP metres so the surface follows steep drops.
 */
export function buildRiverSurface(...args: Parameters<typeof riverSurfaceSteps>): THREE.BufferGeometry {
  return drain(riverSurfaceSteps(...args))
}

/** Corners of a ribbon laid in one piece: each reads the ground under it. */
const RIBBON_PIECE = 1000

/** `buildRiverSurface`, some metres of the river at a time: a change of graphics level lays them all again in play (#1559). */
export function* riverSurfaceSteps(
  ground: { heightAt(x: number, z: number): number },
  /** `blend` and `fade` are the confluence weights (falls.ts confluenceLine): 0 and 1 if absent. */
  points: readonly {
    x: number; y: number; z: number; blend?: number; fade?: number
    /** A checked, airborne lava section between solid glass banks. */
    fall?: FallSection
  }[],
  width: number,
  speedAt: (slope: number) => number,
  /** Metres between cross sections; the columns across are about as far apart. */
  step = RIVER_STEP,
  options: {
    /**
     * Seat the liquid across its width (previewParams.ts riverSeating): no vertex stands more
     * than RIVER_DRAPE_DEPTH above the ground under it, unless on the still liquid there, whose
     * level this returns (-Infinity where there is none). Physics caps the river the same way
     * (lava.ts lavaSurfaceAt `seatGround`).
     */
    seat?: (x: number, z: number) => number
    /** Measure uv along the surface, not its plan: a pattern keeps its scale down a steep face. */
    alongSurface?: boolean
    /** Floor elevation (ocean seaLevel): no river vertex or bank skirt drops below this (#518). */
    minY?: number
    /**
     * Bank-tucked river ribbon (#569): eliminates the 1.45 m floating vertical water skirt wall.
     * Inner wet vertices sit flat at `p.y` while outer skirt vertices bury strictly inside raised
     * terrain banks (`<= g - 0.30`) or drop underground with `edge = 0` so no water projects in air.
     */
    bankTucked?: boolean
    /** Water only. Lava uses `lavaBanks` for opaque bank encapsulation (#1319). */
    waterBanks?: {
      cell: number; carvedHead: boolean
      strip?: readonly { x: number; y: number; z: number }[]
      half?: number
      /** The receiving channel is flowing water, even at the height of the mouth pool. */
      flowingMouth?: boolean
    }
    /** Lava bank seating (#1319): clamped mitres, loop trim, slope-conforming roll, and buried outer skirts. */
    lavaBanks?: { cell: number }
    /** Custom bank-tuck skirt width per side when `bankTucked` is enabled (default `1.25` m). */
    skirt?: number
    /** Optional per-point contained wet half-widths matching `points.length` (`bankTucked` mode). */
    halfWidths?: readonly { left: number; right: number }[]
  } = {},
): Generator<SliceStep, THREE.BufferGeometry> {
  const banks = options.waterBanks
  const lavaBanks = options.lavaBanks
  const fanJoints = Boolean(banks || lavaBanks)
  const bankTucked = Boolean(options.bankTucked)
  const skirtW = bankTucked ? (options.skirt ?? 1.25) : RIVER_SKIRT
  // Columns across, as offsets from the centre line: about `step` apart, one on the centre line,
  // one on each edge of the river itself (the skirt starts there) and one at each outer edge.
  const half = width / 2, inner = Math.max(0, half - skirtW)
  const offsets = [0]
  const nominal = Math.max(1, Math.round(inner / step))
  // Keep existing samples on broad reaches and retain the halfway columns on narrow ones.
  const n = banks && nominal < 5 ? 6 : nominal
  for (let k = 1; k <= n; k++) offsets.push((inner * k) / n)
  if (half > inner) offsets.push(half)
  const across = [...offsets.slice(1).reverse().map((o) => -o), ...offsets]
  const cols = across.length
  const innerFracs = bankTucked
    ? across.slice(1, cols - 1).map((o) => (inner > 1e-6 ? o / inner : 0))
    : []
  const hwSrc = bankTucked && options.halfWidths && options.halfWidths.length === points.length
    ? options.halfWidths
    : null
  // Resample along the path. Each cross-section lies square to its stretch, and at a joint along
  // the bisector of the two stretches, whatever the step: exactly as physics reads the river
  // (lava.ts riverStripAt), so the two agree across the width at every quality.
  const path: {
    x: number; y: number; z: number; slope: number; dx: number; dz: number; blend: number; fade: number
    leftHalf: number; rightHalf: number
    fall?: typeof points[number]['fall']
    /** At a joint, how much longer its bisector is than the river is wide; 0 between joints. */
    mitre: number
  }[] = []
  const unit = (i: number) => {
    const a = points[i], b = points[i + 1], ux = b.x - a.x, uz = b.z - a.z, l = Math.sqrt(ux * ux + uz * uz)
    return l > 1e-9 ? [ux / l, uz / l] : null
  }
  let before: number[] | null = null
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    const rdx = b.x - a.x, rdz = b.z - a.z
    const run = Math.sqrt(rdx * rdx + rdz * rdz)
    const slope = run > 0 ? Math.max(0, a.y - b.y) / run : 0
    const here = unit(i)
    if (!here) continue
    let jx = here[0], jz = here[1], mitre = 1
    if (before) {
      const nx = before[0] + here[0], nz = before[1] + here[1], l = Math.sqrt(nx * nx + nz * nz); if (l > 1e-6) { jx = nx / l; jz = nz / l }
      mitre = Math.min(lavaBanks ? 1.5 : 2, 2 / Math.max(l, 1e-6))
    }
    const la = hwSrc ? hwSrc[i].left : inner
    const lb = hwSrc ? hwSrc[i + 1].left : inner
    const ra = hwSrc ? hwSrc[i].right : inner
    const rb = hwSrc ? hwSrc[i + 1].right : inner
    const segs = a.fall && b.fall ? 1 : Math.max(1, Math.ceil(run / step))
    for (let k = 0; k < segs; k++) {
      const t = k / segs
      path.push({
        x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t, slope, dx: k === 0 ? jx : here[0], dz: k === 0 ? jz : here[1],
        blend: (a.blend ?? 0) + ((b.blend ?? 0) - (a.blend ?? 0)) * t, fade: (a.fade ?? 1) + ((b.fade ?? 1) - (a.fade ?? 1)) * t,
        leftHalf: la + (lb - la) * t, rightHalf: ra + (rb - ra) * t, mitre: k === 0 ? mitre : 0,
        fall: k === 0 || b.fall ? a.fall : undefined,
      })
    }
    before = here
  }
  const last = points[points.length - 1]
  const lastHw = hwSrc ? hwSrc[points.length - 1] : null
  path.push({
    x: last.x, y: last.y, z: last.z, slope: path.length ? path[path.length - 1].slope : 0,
    dx: before?.[0] ?? 1, dz: before?.[1] ?? 0, blend: last.blend ?? 0, fade: last.fade ?? 1,
    leftHalf: lastHw ? lastHw.left : inner, rightHalf: lastHw ? lastHw.right : inner, mitre: 1,
  })

  // Where the river breaks: the change of slope along it, over about RIVER_CHURN_RUN metres either
  // side. A lip (gentle into steep), the foot of a fall (steep into gentle) and a step in a
  // cascade churn; an even slope, however steep, runs smooth between them.
  const reach = Math.max(1, Math.round(RIVER_CHURN_RUN / Math.max(0.5, step)))
  const pathLen = path.length
  const slopePrefix = new Float64Array(pathLen + 1)
  for (let i = 0; i < pathLen; i++) slopePrefix[i + 1] = slopePrefix[i] + path[i].slope
  const churns = new Float32Array(pathLen)
  const invChurnSpan = 1 / 0.3
  let drop = 0, air = 0, airRun = 1
  for (let i = 0; i < pathLen; i++) {
    const a1 = i < pathLen ? i : pathLen
    const b1 = i + reach < pathLen ? i + reach : pathLen
    const n1 = b1 - a1
    const m1 = n1 > 0 ? (slopePrefix[b1] - slopePrefix[a1]) / n1 : 0
    const a0 = i - reach > 0 ? i - reach : 0
    const b0 = i < pathLen ? i : pathLen
    const n0 = b0 - a0
    const m0 = n0 > 0 ? (slopePrefix[b0] - slopePrefix[a0]) / n0 : 0
    const c = (Math.abs(m1 - m0) - 0.06) * invChurnSpan
    if (banks) {
      // Air builds up during the descent. At a convex lip the water is
      // still clear. A concave change of slope hits the bed and froths.
      const fall = i ? path[i - 1].y - path[i].y : 0
      drop = i && path[i - 1].slope > 0.26 ? drop + Math.max(0, fall) : 0
      const plunge = m0 > m1 ? Math.max(0, Math.min(1, c)) : 0
      // Below the foot the froth drifts on and thins: further from a higher fall.
      if (i) air *= Math.exp(-Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z) / airRun)
      if (drop / 6 > air) { air = Math.min(0.95, drop / 6); airRun = Math.min(5, Math.max(1.5, drop * 0.4)) }
      churns[i] = Math.max(plunge, Math.min(0.72, drop / 14), drop ? 0 : air)
    } else {
      churns[i] = c <= 0 ? 0 : c >= 1 ? 1 : c
    }
  }

  // Only the feeder and fall have a fixed resolution. The rest of the
  // river keeps the sampling density of the current quality level.
  let vertCount = 0
  for (const row of path) vertCount += row.fall?.vertices?.offsets.length ?? cols
  const positions = new Float32Array(vertCount * 3)
  const uvs = new Float32Array(vertCount * 2)
  const bed = new Float32Array(vertCount)
  const speed = new Float32Array(vertCount)
  const slopes = new Float32Array(vertCount)
  const churn = new Float32Array(vertCount)
  const edge = new Float32Array(vertCount)
  const confluence = new Float32Array(vertCount * 2)
  const triCount = 6 * (vertCount - pathLen)
  const index = vertCount > 65535 ? new Uint32Array(triCount) : new Uint16Array(triCount)
  let vi = 0, ii = 0
  const invWidth = 1 / width
  // What each cross section carries, whichever vertices take it.
  const distances = new Float64Array(pathLen), rowSlope = new Float64Array(pathLen)
  const rowSpeed = new Float64Array(pathLen), rowChurn = new Float64Array(pathLen)
  const xs = new Float64Array(pathLen * cols), zs = new Float64Array(pathLen * cols)
  /** The offset of column `ci` where the river has the half widths of `p`, negative on the left. */
  const offsetAt = (p: { leftHalf: number; rightHalf: number }, ci: number): number => {
    if (!bankTucked) return across[ci]
    if (ci === 0) return -(p.leftHalf + skirtW)
    if (ci === cols - 1) return p.rightHalf + skirtW
    const frac = innerFracs[ci - 1]
    return frac < 0 ? frac * p.leftHalf : frac * p.rightHalf
  }
  for (let i = 0; i < pathLen; i++) {
    const p = path[i]
    if (i) {
      const prev = path[i - 1], pdx = p.x - prev.x, pdy = options.alongSurface ? p.y - prev.y : 0, pdz = p.z - prev.z
      // Compress the distance coordinate, never the clock. A crest of
      // molten glass speeds up through the throat without a phase jump.
      const squeeze = ((p.fall?.spill?.squeeze ?? 0) + (prev.fall?.spill?.squeeze ?? 0)) * .5
      distances[i] = distances[i - 1] + Math.sqrt(pdx * pdx + pdy * pdy + pdz * pdz) * (1 - .2 * squeeze)
    }
    // Smooth the slope over neighbours so white water does not flicker segment to segment.
    const slope = (path[i > 0 ? i - 1 : 0].slope + p.slope * 2 + path[i + 1 < pathLen ? i + 1 : pathLen - 1].slope) * 0.25
    // Let the flow texture and foam settle over the final channel width at the pool.
    const mdx = p.x - last.x, mdz = p.z - last.z
    const mouthBlend = Math.min(1, Math.sqrt(mdx * mdx + mdz * mdz) * invWidth)
    rowSlope[i] = slope
    // A centre sample keeps bank heights from making the entire channel look like foam.
    rowSpeed[i] = speedAt(slope) * mouthBlend
    rowChurn[i] = churns[i] * mouthBlend
    const invLen = 1 / (Math.sqrt(p.dx * p.dx + p.dz * p.dz) || 1), sideX = -p.dz * invLen, sideZ = p.dx * invLen
    for (let ci = 0; ci < cols; ci++) {
      const offset = offsetAt(p, ci) * (fanJoints ? p.mitre : 1)
      xs[i * cols + ci] = p.x + sideX * offset
      zs[i * cols + ci] = p.z + sideZ * offset
    }
  }
  // Liquid fans between its joints: each column runs straight from one mitred joint to the next, as
  // physics reads the height between them (lava.ts riverStripAt), and no section reaches past a joint.
  if (fanJoints) for (let a = 0; a < pathLen - 1;) {
    let b = a + 1
    while (!path[b].mitre) b++
    for (let i = a + 1; i < b; i++) for (let ci = 0, t = (i - a) / (b - a); ci < cols; ci++) {
      xs[i * cols + ci] = xs[a * cols + ci] * (1 - t) + xs[b * cols + ci] * t
      zs[i * cols + ci] = zs[a * cols + ci] * (1 - t) + zs[b * cols + ci] * t
    }
    a = b
  }
  yield
  const from = fanJoints ? trimRiverLoops(path, cols, width, xs, zs) : null
  // A tributary's pool supplies a level but has no still surface. Blending into lake
  // shading here switched on a rectangular reflection of the bank (#1641). Keep the
  // hydraulic blend for seating, and leave the outlet of any upstream lake alone.
  let flowingFrom = pathLen
  if (banks?.flowingMouth) {
    while (flowingFrom > 0) {
      const p = path[flowingFrom - 1]
      if (p.blend <= 0 || p.fade < 1 || (flowingFrom < pathLen && p.blend > path[flowingFrom].blend)) break
      flowingFrom--
    }
  }
  const seatFn = options.seat
  const floorY = options.minY ?? -Infinity
  const rows = Math.ceil(RIBBON_PIECE / cols)
  // On coarser lava strips two short spans often describe one plane.
  // Test the whole cross section, including both skirts. Never bridge
  // a bend, a confluence or the measured sections of a glass fall.
  let lastJoin = -1
  function straightLavaSpan(i: number, first: number): boolean {
    if (i < 2 || i - 1 === lastJoin) return false
    for (let j = i - 2; j <= i; j++) {
      const p = path[j]
      if (p.fall || p.blend || p.fade !== 1) return false
    }
    // Bound the deviation in metres, even on the wider outer bank.
    const stride = cols * 3
    for (let k = first * 3 - stride; k < first * 3; k += 3) {
      const dx = positions[k] - (positions[k - stride] + positions[k + stride]) * .5
      const dz = positions[k + 2] - (positions[k + 2 - stride] + positions[k + 2 + stride]) * .5
      if (dx * dx + dz * dz > .15 * .15
        || Math.abs(positions[k + 1] - (positions[k + 1 - stride] + positions[k + 1 + stride]) * .5) > .15) return false
    }
    return true
  }
  let lip = -1
  for (let i = 0; i < pathLen; i++) {
    if (i % rows === 0) yield
    const prev = path[i > 0 ? i - 1 : 0]
    // Reserve one interval for the split. Keep both waterlines at their
    // measured positions even when the number of columns changes with LOD.
    const section = path[i].fall
    // Measure back along the surface. Five metres on the map can be
    // most of a steep hillside. Cool the shoulders before the split so
    // the molten centre narrows into the lip without moving the banks.
    let upstream = 0, inset = 0
    if (section && !section.spill && section.t < 0) {
      if (i > lip) {
        lip = i
        while (lip < pathLen - 1 && (path[lip].fall?.t ?? 0) < 0) lip++
      }
      upstream = distances[lip] - distances[i]
      const taper = Math.max(0, 1 - upstream / 9)
      inset = Math.max(0, section.half - (path[lip].fall?.half ?? section.half)) * taper * taper
    }
    const fitted = section?.vertices
    const count = fitted?.offsets.length ?? cols
    const first = vi
    // A loop can collapse several outside vertices onto one joint. Compare
    // each shoulder with the actual centre of this row, once per side.
    let leftBank = 0, rightBank = 0
    if (banks) {
      const cx = Math.fround(path[i].x), cz = Math.fround(path[i].z)
      const centre = Math.fround(riverSectionY(path[i].y, ground.heightAt(cx, cz), seatFn?.(cx, cz) ?? -Infinity,
        0, inner, 1, rowSlope[i] > 0.3 && !banks.carvedHead ? 0.45 : 0))
      const left = i * cols, right = left + cols - 1
      leftBank = riverBankWeight(ground.heightAt(Math.fround(xs[left]), Math.fround(zs[left])), centre)
      rightBank = riverBankWeight(ground.heightAt(Math.fround(xs[right]), Math.fround(zs[right])), centre)
    }
    for (let ci = 0; ci < count; ci++) {
      const grid = i * cols + ci
      const row = from && !path[i].fall ? from[grid] : i
      const p = path[row]
      const slope = rowSlope[row]
      const fall = p.fall
      const offset = fitted ? fitted.offsets[ci] : offsetAt(p, ci)
      const isSkirt = bankTucked ? ci === 0 || ci === count - 1 : Math.abs(offset) > inner + 1e-6
      const x = fitted ? fitted.xyz[3 * ci] : Math.fround(xs[grid])
      const z = fitted ? fitted.xyz[3 * ci + 2] : Math.fround(zs[grid])
      const g = ground.heightAt(x, z)
      const absOff = Math.abs(offset)
      const seatY = seatFn ? seatFn(x, z) : -Infinity
      let vy: number
      let edgeVal: number
      if (fall && fitted) {
        vy = fitted.xyz[3 * ci + 1]
        const bank = fall.spill ? (offset < 0 ? fall.spill.left : fall.spill.right) : fall.half
        edgeVal = fall.t < 0 && vy <= g ? 0 : Math.max(0, bank - absOff)
      } else if (bankTucked) {
        if (!isSkirt) {
          // Flat hydraulic water plane across the recessed channel (matching physics).
          vy = p.y
          const sideInner = offset < 0 ? p.leftHalf : p.rightHalf
          edgeVal = Math.max(skirtW, sideInner + skirtW - absOff)
        } else if (g >= p.y + 0.05) {
          // Raised containing bank: keep the water plane dead-level straight into solid terrain
          // so the GPU depth buffer slices a crisp horizontal shoreline with zero waterline dip.
          vy = p.y
          edgeVal = RIVER_SKIRT
        } else if (seatY >= p.y - 0.15) {
          // Confluence over receiving ocean, lake, or pool: lie flush and blend smoothly.
          vy = Math.min(p.y, seatY)
          edgeVal = 0
        } else {
          // Low flank or road crossing: bury beneath ground and fade alpha to 0 before edge.
          vy = Math.min(p.y, g - 0.35)
          edgeVal = 0
        }
      } else {
        // Across the river itself the water is level at its surface, as physics floats things on
        // it (lavaSurfaceAt). Only the skirt beyond, on the banks, is laid on a bank lower than the
        // water, so the edge spills over rather than floating past it.
        const held = seatFn ? Math.min(p.y, Math.max(g + RIVER_DRAPE_DEPTH, seatY)) : p.y
        // (The skirt too stays on still liquid it lies in: it does not dive to a lake's bed.)
        vy = isSkirt ? Math.min(held, Math.max(g + RIVER_EDGE_CLEARANCE, seatY)) : held
        edgeVal = half - absOff
      }
      const onLand = banks && seatY < p.y - 0.15
      if (banks) {
        // The centre follows the hydraulic line. Roll the margins into
        // the local bed instead of hoisting them onto the cliff face.
        if (isSkirt) {
          edgeVal = 0
          if (onLand) vy = Math.min(p.y, g - 0.35)
        } else {
          const side = offset < 0 ? p.leftHalf : p.rightHalf
          vy = riverSectionY(p.y, g, seatY, absOff, side, offset < 0 ? leftBank : rightBank,
            slope > 0.3 && !banks.carvedHead ? 0.45 : 0)
          // Trimming a fan at a bend can move a vertex onto another stretch.
          // Follow that stretch on exposed rows, preserving the hydraulic
          // centre, both supported banks and the extension over a still pool.
          const held = Math.min(leftBank, rightBank)
          if (banks.strip && held < 1 && absOff > 0 && ci > 1 && ci < cols - 2 && p.blend < 1) {
            const level = riverProfileAt(banks.strip, banks.half ?? inner, x, z, g)
            const target = Number.isFinite(level) ? level : Math.min(p.y, Math.max(g, seatY))
            vy += (target - vy) * (1 - held)
          }
          const depth = Math.fround(vy) - g
          if (depth <= 0) {
            edgeVal = 0
          } else if (slope > 1.2 && onLand && absOff > 0) {
            // Smoothly ramp cliffside margin feathering only on near-vertical cliff rows (slope 1.2 -> 2.0),
            // leaving ordinary rapids (slope <= 1.2) bit-for-bit untouched (#1657).
            const cliffSlope = Math.min(1, (slope - 1.2) / 0.8)
            const cliffFade = Math.min(1, depth / 0.55)
            edgeVal *= 1 - cliffSlope * (1 - cliffFade * cliffFade)
          }
        }
      }
      const onLavaLand = Boolean(lavaBanks) && seatY < p.y - 0.15
      if (lavaBanks && !fall) {
        // Conform opaque lava cross-sections to their volcanic gully (#1319): keep the core at p.y,
        // roll outer margins smoothly onto low cross-sloped flanks instead of hovering as flat shelves,
        // and bury outer skirt vertices strictly below terrain with edge = 0 for dark cooled-crust blend.
        if (isSkirt) {
          edgeVal = 0
          if (onLavaLand) vy = Math.min(p.y, g - 0.45)
        } else if (onLavaLand) {
          const side = bankTucked ? (offset < 0 ? p.leftHalf : p.rightHalf) : inner
          const u = absOff / Math.max(0.01, side)
          const rollT = Math.min(1, Math.max(0, (u - 0.32) / 0.68))
          const roll = rollT * rollT * (3 - 2 * rollT)
          const core = Math.min(p.y, g + RIVER_DRAPE_DEPTH)
          const rim = g >= p.y - 0.12 ? p.y : Math.max(g + 0.08, Math.min(core, g + 0.16))
          vy = core + (rim - core) * roll
          const depthOverGround = vy - g
          if (Math.fround(vy) <= g + 0.08) {
            edgeVal = 0
          } else {
            const depthFactor = Math.min(1, Math.max(0, (depthOverGround - 0.08) / 0.95))
            edgeVal = Math.max(0, side + skirtW * 0.4 - absOff) * depthFactor * depthFactor
          }
        }
      }
      if (banks && !bankTucked && !isSkirt && edgeVal > 0) edgeVal += 1.25 - RIVER_SKIRT
      // Never draw a river ribbon or bank skirt submerged below ocean sea level (#518).
      if (vy < floorY) vy = floorY
      const v3 = vi * 3, v2 = vi * 2
      positions[v3] = x
      positions[v3 + 1] = vy
      positions[v3 + 2] = z
      uvs[v2] = offset
      uvs[v2 + 1] = distances[row]
      if ((banks || lavaBanks) && isSkirt && (onLand || onLavaLand) && i > 0 && !fall && !prev.fall) {
        const prior = v3 - cols * 3
        if (!seatFn || seatFn(positions[prior], positions[prior + 2]) < prev.y - 0.15) {
          tuckRiverEdge(ground, positions, prior, v3, (banks ?? lavaBanks)!.cell, floorY)
        }
      }
      bed[vi] = g
      speed[vi] = rowSpeed[row]
      slopes[vi] = slope
      churn[vi] = rowChurn[row]
      edge[vi] = inset ? Math.max(0, edgeVal - inset) : edgeVal
      // Negative blend marks the fitted lava strip. Its second component
      // carries negative metres upstream, then flight time from 0 to 1.
      confluence[v2] = fall ? -Math.min(1, 2 * (1 + fall.t)) : row >= flowingFrom ? 0 : p.blend
      // Above one, the same narrowing warms the molten surface. On a water ribbon, take the
      // minimum of the loop-trimmed row and current row fade so sharp bends never leak fade into a suppressed fall.
      const waterFade = banks ? Math.min(p.fade, path[i].fade) : p.fade
      confluence[v2 + 1] = fall?.spill ? 1 + .12 * fall.spill.squeeze : upstream ? -upstream : fall ? fall.t : waterFade
      vi++
    }
    if (i) {
      const prior = prev.fall?.vertices?.offsets.length ?? cols
      const a = first - prior
      if (prev.fall && section) {
        ii = connectFallRows(index, ii, a, count, prev.fall, section)
        continue
      }
      if (prior !== count) {
        // Join unlike sample counts at the two ends of the fitted strip.
        let j = 0, k = 0
        while (j < prior - 1 || k < count - 1) {
          if (k === count - 1 || (j < prior - 1 && (j + 1) * (count - 1) <= (k + 1) * (prior - 1))) {
            index[ii++] = a + j
            index[ii++] = a + j + 1
            j++
            index[ii++] = first + k
          } else {
            index[ii++] = a + j
            index[ii++] = first + k + 1
            index[ii++] = first + k
            k++
          }
        }
        continue
      }
      let stride = cols
      if (lavaBanks && bankTucked && step >= 2.5 && straightLavaSpan(i, first)) {
        // Replace the preceding strip. Recheck the longer edges against
        // the terrain grid so the outer skirt still ends underground.
        ii -= 6 * (cols - 1)
        stride *= 2
        lastJoin = i
        for (let j = 0; j < cols; j += cols - 1) {
          const end = (first + j) * 3
          tuckRiverEdge(ground, positions, end - stride * 3, end, lavaBanks.cell, floorY)
        }
      }
      for (let j = 0; j < cols - 1; j++) {
        const aj = first - stride + j
        index[ii++] = aj
        index[ii++] = aj + 1
        index[ii++] = aj + stride
        index[ii++] = aj + 1
        index[ii++] = aj + stride + 1
        index[ii++] = aj + stride
      }
    }
  }
  const fullIndex = index.subarray(0, ii)
  // Physics keeps the full untrimmed ribbon surface for buoyancy and water FX.
  if (banks?.strip) yield* indexRiverSurface(banks.strip, positions, fullIndex)
  // For rendered water ribbons, omit triangles wholly faded out (`fade <= 1e-4`) across covered
  // waterfall plunge spans and shelf-pool cores so strictly one water surface draws (#2094).
  let drawnIndex: Uint16Array | Uint32Array = fullIndex
  if (banks) {
    const kept = vertCount > 65535 ? new Uint32Array(ii) : new Uint16Array(ii)
    let ki = 0
    for (let t = 0; t < ii; t += 3) {
      const a = fullIndex[t], b = fullIndex[t + 1], c = fullIndex[t + 2]
      if (confluence[a * 2 + 1] <= 1e-4 && confluence[b * 2 + 1] <= 1e-4 && confluence[c * 2 + 1] <= 1e-4) continue
      kept[ki++] = a
      kept[ki++] = b
      kept[ki++] = c
    }
    drawnIndex = kept.subarray(0, ki)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setAttribute('groundHeight', new THREE.BufferAttribute(bed, 1))
  geometry.setAttribute('flowSpeed', new THREE.BufferAttribute(speed, 1))
  geometry.setAttribute('slope', new THREE.BufferAttribute(slopes, 1))
  geometry.setAttribute('churn', new THREE.BufferAttribute(churn, 1))
  geometry.setAttribute('edge', new THREE.BufferAttribute(edge, 1))
  geometry.setAttribute('confluence', new THREE.BufferAttribute(confluence, 2))
  geometry.setIndex(new THREE.BufferAttribute(drawnIndex, 1))
  geometry.computeBoundingSphere()
  return geometry
}

/**
 * A disc of still water at `y` with the ground height under each vertex: rings about
 * `spacing` metres apart, each with as many vertices as keeps its arcs that long too, so waves
 * down to about four spacings can move it. Capped at MAX_STILL_VERTICES by widening the
 * spacing on a very large lake.
 *
 * `lip` (previewParams.ts riverSeating) lays the rim on the ground wherever the ground there
 * is lower than the surface: a pool on a slope has a low lip somewhere, and its disc stood out
 * over it as a shelf in the air. It spills to the ground over its last ring instead. `lip` says
 * where on the rim: everywhere but where a river crosses it (falls.ts riverCrossing), whose bed
 * is under the surface by design and whose ribbon meets the disc there at its level.
 */
export function buildStillSurface(ground: { heightAt(x: number, z: number): number }, x: number, y: number, z: number, radius: number, spacing = 3, lip?: (x: number, z: number) => boolean, calm = false, minY = -Infinity, outletTrim?: StillOutletTrim): THREE.BufferGeometry {
  // Vertex count is about pi r^2 / s^2.
  const s = Math.max(spacing, Math.sqrt((Math.PI * radius * radius) / MAX_STILL_VERTICES))
  const rings = Math.max(2, Math.ceil(radius / s))
  const positions: number[] = [x, y, z]
  const uvs: number[] = [x, z]
  const bed: number[] = [ground.heightAt(x, z)]
  const fades: number[] = [outletTrim ? outletTrim.evaluate(x, z).fade : 1]
  const beyond: boolean[] = [false]
  const clampXs: number[] = [x]
  const clampZs: number[] = [z]
  const index: number[] = []
  let previous = [0]
  let vertCount = 1
  for (let r = 1; r <= rings; r++) {
    const rr = (radius * r) / rings
    const n = Math.max(8, Math.ceil((Math.PI * 2 * rr) / s))
    const ring: number[] = new Array(n)
    const stepA = (Math.PI * 2) / n
    const isOuter = r === rings && !!lip
    for (let i = 0; i < n; i++) {
      const a = i * stepA
      const px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr
      const g = ground.heightAt(px, pz)
      const lowered = isOuter && lip!(px, pz)
      const vy = lowered ? Math.max(minY, Math.min(y, g + RIVER_EDGE_CLEARANCE)) : y
      ring[i] = vertCount++
      positions.push(px, vy, pz)
      uvs.push(px, pz)
      bed.push(g)
      if (outletTrim) {
        const res = outletTrim.evaluate(px, pz)
        let f = res.fade
        if (lowered && g < y - 0.15) f *= Math.max(0, 1 - (y - 0.15 - g) / 0.6)
        fades.push(f)
        beyond.push(res.beyond)
        clampXs.push(res.clampX)
        clampZs.push(res.clampZ)
      } else {
        fades.push(1)
        beyond.push(false)
        clampXs.push(px)
        clampZs.push(pz)
      }
    }
    // Stitch to the ring inside by walking both round together.
    let i = 0, j = 0
    const m = previous.length
    const invN = 1 / n, invM = 1 / m
    const halfInvN = 0.5 * invN, halfInvM = 0.5 * invM
    while (i < n || j < m) {
      const ri = ring[i % n], pj = previous[j % m]
      if (j >= m || (i < n && i * invN + halfInvN <= j * invM + halfInvM)) { index.push(pj, ring[(i + 1) % n], ri); i++ }
      else { index.push(pj, previous[(j + 1) % m], ri); j++ }
    }
    previous = ring
  }
  let finalIndex = index
  if (outletTrim) {
    const kept: number[] = []
    const used = new Uint8Array(vertCount)
    for (let t = 0; t < index.length; t += 3) {
      const a = index[t], b = index[t + 1], c = index[t + 2]
      if (fades[a] <= 1e-4 && fades[b] <= 1e-4 && fades[c] <= 1e-4) continue
      if (beyond[a] && beyond[b] && beyond[c]) continue
      kept.push(a, b, c)
      used[a] = used[b] = used[c] = 1
    }
    // Pull any surviving straddling boundary vertex cleanly back onto the spill crest (s = 0)
    // so zero rendered still-disc geometry protrudes into mid-air over an outgoing drop (#2094).
    for (let vi = 0; vi < vertCount; vi++) {
      if (!beyond[vi] || !used[vi]) continue
      const cx = clampXs[vi], cz = clampZs[vi]
      positions[vi * 3] = cx
      positions[vi * 3 + 1] = y
      positions[vi * 3 + 2] = cz
      uvs[vi * 2] = cx
      uvs[vi * 2 + 1] = cz
      bed[vi] = ground.heightAt(cx, cz)
      fades[vi] = 0
    }
    finalIndex = kept
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setAttribute('groundHeight', new THREE.Float32BufferAttribute(bed, 1))
  // Settled inland attributes so still lakes and pools share the river water and lava pipelines.
  const confluence = new Float32Array(vertCount * 2)
  for (let i = 0; i < vertCount; i++) {
    confluence[i * 2] = 1
    confluence[i * 2 + 1] = fades[i]
  }
  const edge = new Float32Array(vertCount)
  edge.fill(1e4)
  geometry.setAttribute('confluence', new THREE.BufferAttribute(confluence, 2))
  geometry.setAttribute('flowSpeed', new THREE.BufferAttribute(new Float32Array(vertCount), 1))
  geometry.setAttribute('slope', new THREE.BufferAttribute(new Float32Array(vertCount), 1))
  const churn = new Float32Array(vertCount)
  if (calm) {
    churn.fill(-1)
    // A sheltered pool overlaps the stream. The outer ring can cross a
    // sloping bed before contact, so carry its radial clearance to the shader.
    for (let i = 0; i < vertCount; i++) {
      edge[i] = Math.max(0, radius - Math.hypot(uvs[2 * i] - x, uvs[2 * i + 1] - z))
    }
  }
  geometry.setAttribute('churn', new THREE.BufferAttribute(churn, 1))
  geometry.setAttribute('edge', new THREE.BufferAttribute(edge, 1))
  geometry.setIndex(finalIndex)
  geometry.computeBoundingSphere()
  return geometry
}

/** Most vertices one lake or pool may have. */
export const MAX_STILL_VERTICES = 40000

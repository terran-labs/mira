/**
 * The cloud volume with strata and sunlit scattering (issue #327, preview `post.cloudLook`).
 *
 * Three layers in the rendered world's space, each a shell round the planet (a slab or plane on
 * a flat world):
 *
 *   low deck   marched: heaped cumulus with rounded tops and flat bases, flat stratus or
 *              anvil-topped cloud by planet (cloudLook.ts CLOUD_STRATA)
 *   mid layer  one sample where the sight line crosses its shell: rippled rows or lens bands
 *   cirrus     one sample on a higher shell: wind-drawn streaks and fibres
 *
 * Light: a dual-lobe Henyey-Greenstein phase with a tight silver-lining lobe, Beer's law with
 * a deep share for light scattered many times and the powder term, the zenith sky on tops and
 * the horizon's glow and the lit ground on bases, and per layer the sunlight that layer still
 * sees (a layer keeps the sun after the ground has lost it; cloudLook.ts layerSunlight).
 *
 * The march starts each pixel at one of nine offsets, laid out so that every 3x3 block of
 * pixels holds all nine. `filterCloudVolume` averages exactly such a block, depth aware, at the
 * volume's own low resolution, so every pixel gets the same nine offsets; a second, lighter
 * pass takes out what is left where cloud changes from pixel to pixel. No pattern remains.
 *
 * Look 2 (issue #384) draws the low deck from baked noise instead of a hashed lattice: a 3D
 * Perlin-Worley shape and a finer detail volume (cloudAtlas.ts) placed by the world's weather
 * map (src/world/weather/weatherMap.ts: cover, kind, moisture and the land's lift), and lights
 * it with octaves of multiply scattered light and a fill that keeps bases luminous
 * (cloudLook.ts). Look 1 is the lattice deck as it was, kept for comparing the two.
 *
 * No textures are downloaded. Everything adjustable is on the registry (params.ts).
 */
import { Vector2, Vector3, Vector4 } from 'three/webgpu'
import {
  Fn, If, Loop, Break, abs, acos, clamp, dot, exp, float, floor, fract, getViewPosition,
  int, inverseSqrt, length, max, min, mix, pow, renderGroup, rtt,
  screenCoordinate, screenSize, select, sin, smoothstep, sqrt, texture, texture3D, time, uniform, uv, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { shellDetail, thinShellIntersection } from './cloudHighLayers'
import { cloudMarchJitter } from './cloudTemporal'
import { cloudDeckRayLimit, cloudLimbVisibility, cloudOrbitBlend, cloudOpacityNode, cloudVisibilityNode, thinLayerAboveNode, thinLayerNearNode } from './cloudOrbit'
import { curveFactor } from '../../world/curve'
import { SKY_HAZE_TOP, hazeDirectionalColour, hazeTinted, skyHazeAmount, skyHazeDepth } from '../../world/weather/haze'
import { drawnSunHeight, placeLight, terminatorOn } from '../../world/sky/terminatorNodes'
import { nightClouds } from '../../world/weather/params'
import { neutralWeatherTexture } from '../../world/weather/weatherMap'
import type { CloudInputs } from '../../world/Environment'
import type { SunSource } from './PostChain'
import { cloudAtlas } from './cloudAtlas'
import { enableF16, fastPeriodicNoise3, useShaderF16 } from '../../core/shaderF16'
import {
  BASE_DIP, BASE_LIFT, CIRRUS_FAR, CIRRUS_FLOOR, CIRRUS_NEAR, MID_FLOOR, MID_LEE, SHEET_FLATTEN, SHELF_FROM, SHELF_SPAN, TOWER_RISE, TOWER_STRETCH, WEATHER_WARP, WIND_LEAN, columnExtremes, deckSlab, warpTiles,
} from './cloudColumns'
import {
  ATLAS_CELLS_PER_TILE, COVER_FILL, COVER_MOST, DEEP_REACH, DEEP_SHARE, KIND_TOP, LIFT_COVER, MOIST_TOP, MS_ATTENUATION, MS_ECCENTRICITY, PHASE_BACK, PHASE_BACK_SHARE, PHASE_CAP, PHASE_FORWARD, PHASE_SILVER, SIERRA_CLOUD_FILL, SIERRA_FILAMENTS, SILVER_CAP, SUN_LIFT, nightAmbientShare, deckThickness, layerLightShares, layerSunlight, octaveShare, strataAltitudes, strataFor, cloudNightScattering, cloudPalette, cloudStarlightFill, cloudZenith, fullNightMoonShare, sunriseGlowGain, type CloudPalette,
} from './cloudLook'
import {
  postCloudBase, postCloudBaseSpread, postCloudBillow, postCloudBreakup, postCloudCirrus, postCloudCirrusHeight, postCloudDepth, postCloudDetail, postCloudDetailFootprint, postCloudFill, postCloudMid, postCloudUpsample,
  postCloudFogBridge, postCloudFromGround, postCloudFromSpace, postCloudLayerApproach, postCloudLimbRing, postCloudMidHeight, postCloudMultiScatter, postCloudOutflow, postCloudPowder, postCloudSilver, postCloudSunriseGlow, postCloudSunset, postCloudWeather, postClouds,
} from './params'

type N = any

/** A thin layer's sheet is gone within this many metres of the lens and whole beyond the fade past it. */
export const HIGH_LAYER_NEAR = 18, HIGH_LAYER_FADE = 75
/** How much of a thin layer shows where its sheet is `distance` metres along the sight line: 0 near the lens, 1 beyond the fade. No sheet (a negative distance) shows nothing. */
export function highLayerSeen(distance: number): number {
  const t = Math.min(1, Math.max(0, (distance - HIGH_LAYER_NEAR) / HIGH_LAYER_FADE))
  return Number.isFinite(distance) ? t * t * (3 - 2 * t) : 0
}

const hermite = (x: N, lo: N, invSpan: N): N => {
  if (typeof lo === 'number' && typeof invSpan === 'number' && invSpan > 0) return smoothstep(lo, lo + 1 / invSpan, x)
  const shifted = lo === 0 ? x : x.sub(lo)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}
const invHermite = (x: N, lo: N, invSpan: N): N => float(1).sub(hermite(x, lo, invSpan))

/**
 * A ray clipped short by terrain or the camera need not spend the entire
 * step budget. A long ray must still reach the far edge within that budget.
 */
export function cloudMarchStride(length: N, thickness: N, inverseBudget: N): N {
  return min(1, max(1, thickness.div(length.max(1e-5))).mul(inverseBudget))
}

export function cloudMarchFraction(u: N, gather: N): N {
  return u.mul(float(1).sub(gather).add(gather.mul(u)))
}

/** Most a thin layer (mid or cirrus) hides of what is behind it: the sun shows through as a veiled disc. */
export const THIN_LAYER_CAP = 0.45
/**
 * Where a thin layer (mid or cirrus) lets go on the planet's far side, as the angle round the
 * planet from the point under the camera: whole to 100 degrees, gone by 126 (issue 556). Past
 * about 90 degrees tilePlace's map is stretched by angle / sin(angle), and at 180 it is a point.
 */
export const FAR_SIDE_COS_FROM = Math.cos(100 * Math.PI / 180), FAR_SIDE_COS_TO = Math.cos(126 * Math.PI / 180)

/** A folded octave averages lower than a plain one; this much is added back so coverage holds. */
const FOLD_LIFT = 0.05

/** Extinction per metre of full-density cloud: along the sight line, and toward the sun (less, so cores keep some light). */
const EXTINCTION = 0.04, SUN_EXTINCTION = 0.025

/** Detail tiles to a shape tile: wisps of 40 m and finer. */
const DETAIL_TILES = 4
/** Cover a tower's spreading top adds. The rest of look 2's cover numbers are in cloudLook.ts, shared with the shadows. */
const ANVIL_COVER = 0.3
/** How far a thick body's base falls into shade: light scattered many times thins on its way down. */
const BASE_SHADE = 0.65
/** How far the cell noise cuts creases into the shape, and what the kind's profile takes off toward its top. */
const CREASE_CUT = 0.6, PROFILE_CUT = 0.45
/** Light a base takes from the sunlit cloud above it, as a share of the sun; and its ground bounce. */
const BASE_BLEED = 0.03, GROUND_BOUNCE = 0.09
/**
 * Look 2's balance of sun to sky. Look 1 lights a cloud mostly by its fill, which is even, so a
 * cloud has little modelling. Here the sun does the work: the lit side is as bright as before,
 * the side turned from the sun falls to about half of it and takes the sky's colour.
 */
const SUN_GAIN = 2.2, FILL_GAIN = 0.45
/** How much more a shadow tap darkens than in look 1: the bodies are rounder and shade themselves. */
const SHADOW_GAIN = 2.5

/**
 * Hardware f16 Look 2 cloud multi-scattering direct-light + base-shade step for WebGPU devices
 * with `shader-f16`. Runs exp(), 2x sqrt(), powder sugar, and 3-octave vec3 lighting in native
 * f16 (2x ALU throughput, half register pressure) and returns vec4(directLight, ambientScale).
 */
const cloudAtlasColumnF16 = wgslFn(`
fn cloudAtlasColumnF16(
  weather : vec4<f32>, hIn : f32, usualKind : f32, weatherAmount : f32, spread : f32,
  coverBase : f32, coverScale : f32, liftScale : f32, anvilScale : f32, moistScale : f32, blurHalf : f32
) -> vec4<f32> {
  let wv = vec4<f16>(weather);
  let h = f16(hIn);
  let kind = mix(f16(usualKind), wv.g, f16(weatherAmount));
  let k2 = kind * 2.0h;
  let cumulusShare = clamp(k2, 0.0h, 1.0h);
  let tower = clamp(k2 - 1.0h, 0.0h, 1.0h);
  let sheet = 1.0h - cumulusShare;
  let top0 = min(1.0h, mix(f16(${KIND_TOP.sheet}), f16(${KIND_TOP.cumulus}), cumulusShare)
    + tower * f16(${KIND_TOP.tower - KIND_TOP.cumulus})
    + wv.b * f16(moistScale));
  let sp = f16(spread);
  let shift = sp * ((cumulusShare - tower) * (1.0h - wv.b) * f16(${BASE_LIFT}) - sheet * (wv.b * 0.6h + 0.4h) * f16(${BASE_DIP}));
  let rise = sp * tower * f16(${TOWER_RISE});
  let hb = h - shift;
  let top = top0 + rise;
  if (hb <= 0.0h || hb >= top) { return vec4<f32>(-1.0, hIn, 0.0, f32(kind)); }
  let w = hb / top;
  let t0 = clamp(hb * 12.5h, 0.0h, 1.0h);
  let t1 = clamp((w - 0.35h) * ${(1 / 0.65).toFixed(6)}h, 0.0h, 1.0h);
  let profile = (t0 * t0 * (3.0h - t0 * 2.0h)) * (1.0h - t1 * t1 * (3.0h - t1 * 2.0h));
  let ts = clamp((hb - rise - f16(${SHELF_FROM})) * ${(1 / SHELF_SPAN).toFixed(6)}h, 0.0h, 1.0h);
  let shelf = ts * ts * (3.0h - ts * 2.0h);
  let local = clamp(f16(coverBase) + wv.r * f16(coverScale) + wv.a * f16(liftScale) + shelf * kind * f16(anvilScale), 0.0h, f16(${COVER_MOST}));
  if (profile * local <= 0.004h) { return vec4<f32>(-1.0, f32(w), f32(hb), f32(kind)); }
  let need = 1.0h - local * f16(${COVER_FILL}) + (1.0h - profile) * f16(${PROFILE_CUT}) - f16(blurHalf);
  if (need >= f16(${1 + CREASE_CUT * 0.5})) { return vec4<f32>(-1.0, f32(w), f32(hb), f32(kind)); }
  return vec4<f32>(f32(need), f32(w), f32(hb), f32(kind));
}
`)

const cloudAtlasShapeF16 = wgslFn(`
fn cloudAtlasShapeF16(shape : vec4<f32>, needIn : f32, wIn : f32, blur15 : f32) -> f32 {
  let sh = vec4<f16>(shape);
  let need = f16(needIn);
  if (sh.r + f16(${CREASE_CUT * 0.5}) <= need) { return 0.0; }
  let cells3 = dot(sh.gba, vec3<f16>(0.625h, 0.25h, 0.125h));
  let body = sh.r - (1.0h - cells3) * f16(${CREASE_CUT}) + f16(${CREASE_CUT * 0.5});
  if (body <= need) { return 0.0; }
  let edge = f16(wIn) * 0.03h + 0.025h + f16(blur15);
  let t = clamp((body - need) / max(edge, 1e-4h), 0.0h, 1.0h);
  return f32(t * t * (3.0h - t * 2.0h));
}
`)

const cloudAtlasDetailF16 = wgslFn(`
fn cloudAtlasDetailF16(wisps : vec3<f32>, denseIn : f32, hbIn : f32, detailWeightIn : f32) -> f32 {
  let fine = dot(vec3<f16>(wisps), vec3<f16>(0.625h, 0.25h, 0.125h));
  let eaten = mix(fine, 1.0h - fine, clamp(f16(hbIn) * 4.0h, 0.0h, 1.0h)) * f16(detailWeightIn);
  let d = f16(denseIn);
  return f32(clamp((d - eaten * (1.0h - d)) / (1.0h - eaten * 0.6h), 0.0h, 1.0h));
}
`)

const cloudAtlasDirectF16 = wgslFn(`
fn cloudAtlasDirectF16(
  tauIn: f32, rhoIn: f32, lowerIn: f32, powderIn: f32, backlitIn: f32,
  singleIn: vec3<f32>, oct1In: vec3<f32>, oct2In: vec3<f32>, floorIn: vec3<f32>, bleedIn: vec3<f32>
) -> vec4<f32> {
  let tau = f16(min(max(tauIn, 0.0), 64.0));
  let bk = f16(clamp(backlitIn, 0.0, 1.0));
  var e0: f16 = 1.0h;
  var e1: f16 = 1.0h;
  var e2: f16 = 1.0h;
  var e0Fwd: f16 = 1.0h;
  if (tau > 0.0001h) {
    e0 = exp(-tau);
    e1 = ${MS_ATTENUATION === 0.5 ? 'sqrt(e0)' : `exp(tau * f16(${-MS_ATTENUATION}))`};
    e2 = ${MS_ATTENUATION === 0.5 ? 'sqrt(e1)' : `exp(tau * f16(${-MS_ATTENUATION * MS_ATTENUATION}))`};
    e0Fwd = e0;
    if (bk > 0.001h) {
      e0Fwd = e0 * exp(-tau * bk * 2.6h);
    }
  }
  let s0 = vec3<f16>(min(singleIn, vec3<f32>(60000.0)));
  let s1 = vec3<f16>(min(oct1In, vec3<f32>(60000.0)));
  let s2 = vec3<f16>(min(oct2In, vec3<f32>(60000.0)));
  let sf = vec3<f16>(min(floorIn, vec3<f32>(60000.0)));
  let bl = vec3<f16>(min(bleedIn, vec3<f32>(60000.0)));
  var many = s1 * e1 + s2 * e2 + sf * max(e0, e2 * f16(${DEEP_SHARE}));
  let powShare = f16(powderIn);
  if (powShare > 0.001h) {
    let sugar = 1.0h - exp((tau + f16(rhoIn) * 0.5h) * -2.0h);
    many = many * (1.0h + (sugar * 1.7h - 1.0h) * powShare);
  }
  if (bk > 0.001h) {
    let ct = clamp((tau - 0.25h) * ${(1 / 1.05).toFixed(6)}h, 0.0h, 1.0h);
    let coreOcc = ct * ct * (3.0h - ct * 2.0h) * bk;
    many = many * (1.0h - coreOcc * 0.78h);
  }
  let low = f16(lowerIn);
  let shaded = low * (1.0h - e1);
  many = many * (1.0h - shaded * f16(${BASE_SHADE}));
  let ambScale = 1.0h - shaded * f16(${BASE_SHADE * 0.6});
  let direct = s0 * e0Fwd + many + bl * (low * (1.0h - e2));
  return vec4<f32>(vec3<f32>(direct), f32(ambScale));
}
`)

function cloudAtlasDirectNode(
  tau: N, rho: N, lower: N, powderShare: N, hasPowder: N, backlit: N,
  lowSunSingle: N, lowSunOctave1: N, lowSunOctave2: N, lowSunFloor: N, bleed: N,
): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return cloudAtlasDirectF16({
        tauIn: tau, rhoIn: rho, lowerIn: lower, powderIn: powderShare, backlitIn: backlit,
        singleIn: lowSunSingle, oct1In: lowSunOctave1, oct2In: lowSunOctave2, floorIn: lowSunFloor, bleedIn: bleed,
      })
    }
    // Octaves: each reaches MS_ATTENUATION (a half) times as deep as the one before,
    // so exp(-tau/2) and exp(-tau/4) are square roots of the first.
    const e0 = float(1).toVar(), e1 = float(1).toVar(), e2 = float(1).toVar(), e0Fwd = float(1).toVar()
    If(tau.greaterThan(0.0001), () => {
      const e = exp(tau.negate()).toVar()
      const half = (MS_ATTENUATION === 0.5 ? sqrt(e) : exp(tau.mul(-MS_ATTENUATION))).toVar()
      e0.assign(e); e1.assign(half)
      e2.assign(MS_ATTENUATION === 0.5 ? sqrt(half) : exp(tau.mul(-MS_ATTENUATION * MS_ATTENUATION)))
      e0Fwd.assign(select(backlit.greaterThan(0.001), e.mul(exp(tau.mul(backlit).mul(-2.6))), e))
    })
    // Light that has scattered often: the later octaves and the even floor. The
    // powder term darkens it on thin sunward edges, as in look 1.
    const many = lowSunOctave1.mul(e1).add(lowSunOctave2.mul(e2)).add(lowSunFloor.mul(max(e0, e2.mul(DEEP_SHARE)))).toVar()
    If(hasPowder, () => {
      const sugar = float(1).sub(exp(tau.add(rho.mul(0.5)).mul(-2)))
      many.mulAssign(float(1).add(sugar.mul(1.7).sub(1).mul(powderShare)))
    })
    // Backlit thick cumulus cores block direct forward/silver scatter and diffuse multi-scatter (#699),
    // keeping thin rims bright with silver linings and leaving side/front-lit clouds untouched.
    If(backlit.greaterThan(0.001), () => {
      const coreOcc = smoothstep(0.25, 1.3, tau).mul(backlit)
      many.mulAssign(float(1).sub(coreOcc.mul(0.78)))
    })
    // Under a thick body the base is shaded: less of the scattered light and of the sky's.
    const shaded = lower.mul(float(1).sub(e1)).toVar()
    many.mulAssign(float(1).sub(shaded.mul(BASE_SHADE)))
    const ambScale = float(1).sub(shaded.mul(BASE_SHADE * 0.6))
    // And what the lit body above sends down into its own base.
    const direct = lowSunSingle.mul(e0Fwd).add(many).add(bleed.mul(lower).mul(float(1).sub(e2)))
    return vec4(direct, ambScale)
  })()
}

// A quarter resolution texel can land exactly between two scene pixels.
// Interpolated UVs and reconstructed taps then round in opposite directions,
// letting a sky sample through on rock. Start from the same integer cloud
// texel in all three passes and read the center of its chosen depth pixel.
export function cloudDepthUV(at: N, size: N, depth: N, smoothing: N): N {
  if (!smoothing) return at
  const full = vec2(depth.size())
  const pixel = floor(floor(at.mul(size)).add(0.5).mul(full).div(size))
  return select(smoothing.greaterThan(0), pixel.add(0.5).div(full), at)
}

/**
 * Depth-aware 3x3 average of the cloud volume at its own resolution (premultiplied rgba).
 * The march's nine start offsets tile every 3x3 block, so this average gives each pixel all
 * nine and removes the pattern a single offset leaves. A neighbour is taken unless what stands
 * behind it is far nearer or farther than at the centre, so cloud behind a ridge does not bleed
 * onto it. The test is loose on purpose: sea or ground seen at a grazing angle changes distance
 * quickly from row to row, and refusing those rows would leave the pattern in. The
 * full-resolution reconstruction (clouds.ts sampleCompositeCloud) keeps the strict test at
 * silhouettes.
 *
 * `kernel` 'box' is that average. 'cross' is a second, lighter pass over its result (the centre
 * twice, its four neighbours once): where cloud changes from pixel to pixel the nine offsets do
 * not cancel exactly, and what is left alternates from one pixel to the next, which this removes.
 */
export function filterCloudVolume(volume: N, depth: N, projInv: N, scale: number, kernel: 'box' | 'cross' = 'box', reduced = false): N {
  const smoothing = reduced ? uniform(0).onRenderUpdate(() => postCloudUpsample.value) : null
  const target = rtt(Fn(() => {
    const p = uv()
    const texel = vec2(1).div(vec2(volume.size())).toVar()
    const centerOwn = kernel === 'cross' ? 2 : 1
    const totalWeight = kernel === 'cross' ? 6 : 9
    const centerCloud = volume.sample(p).level(float(0)).toVar()
    const uLo = p.x.sub(texel.x).toVar(), uHi = p.x.add(texel.x).toVar()
    const vLo = p.y.sub(texel.y).toVar(), vHi = p.y.add(texel.y).toVar()
    const xs = [uLo, p.x, uHi] as const
    const ys = [vLo, p.y, vHi] as const
    const neighbours: { tap: N; cloud: N }[] = []
    let peak: N = max(centerCloud.a, max(centerCloud.r, max(centerCloud.g, centerCloud.b)))
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      if (!x && !y) continue
      if (kernel === 'cross' && x && y) continue
      const tap = vec2(xs[x + 1], ys[y + 1])
      const cloud = volume.sample(tap).level(float(0)).toVar()
      neighbours.push({ tap, cloud })
      peak = max(peak, max(cloud.a, max(cloud.r, max(cloud.g, cloud.b))))
    }
    const out = vec4(0).toVar()
    // Empty ground/terrain and clear-sky blocks (~75-85% of screen) skip all depth reads,
    // getViewPosition mat4 multiplies, lengths, and bilateral smoothsteps.
    If(peak.greaterThan(0.0001), () => {
      const read = (at: N) => depth.sample(cloudDepthUV(at, vec2(volume.size()), depth, smoothing)).level(float(0)).r
      const d0 = read(p).toVar()
      const tds: N[] = []
      let minTd: N = d0
      for (const n of neighbours) {
        const td = read(n.tap).toVar()
        tds.push(td)
        minTd = min(minTd, td)
      }
      const sky0 = d0.greaterThanEqual(0.99995).toVar()
      // Open-sky cloud interior: every bilateral weight is 1, so skip all getViewPosition math.
      If(sky0.and(minTd.greaterThanEqual(0.99995)), () => {
        let total = centerCloud.mul(centerOwn)
        for (const n of neighbours) total = total.add(n.cloud)
        out.assign(total.mul(1 / totalWeight))
      }).Else(() => {
        const v0 = getViewPosition(p, d0, projInv).toVar()
        const v0Sq = max(dot(v0, v0), 1).toVar()
        const invDistance = inverseSqrt(v0Sq).toVar()
        const distance = v0Sq.mul(invDistance).toVar()
        const sum = centerCloud.mul(centerOwn).toVar(), weights = float(centerOwn).toVar()
        for (let i = 0; i < neighbours.length; i++) {
          const { tap, cloud } = neighbours[i], td = tds[i]
          const weight = float(0).toVar()
          const tapSky = td.greaterThanEqual(0.99995).toVar()
          If(sky0.and(tapSky), () => { weight.assign(1) }).ElseIf(sky0.not().and(tapSky.not()), () => {
            const tapDistance = getViewPosition(tap, td, projInv).length()
            weight.assign(invHermite(abs(tapDistance.sub(distance)).mul(invDistance), 0.3, 2.5))
          })
          sum.addAssign(cloud.mul(weight)); weights.addAssign(weight)
        }
        out.assign(sum.mul(float(1).div(weights)))
      })
    })
    return out
  })(), null, null, { depthBuffer: false }).setResolutionScale(scale)
  target.renderTarget!.texture.name = kernel === 'cross' ? 'Cloud radiance and opacity, smoothed' : 'Cloud radiance and opacity, filtered'
  return target
}

export interface CloudSharedView {
  readonly dist: N
  readonly invDist: N
  readonly ray: N
  ensureDepth?(): void
  sampleDepth?(at: N): N
  ensureView(): void
  ensureRay(): void
}

export function cloudVolumeStrata(
  depth: N,
  camera: { projInv: N; camWorld: N; camPos: N },
  source: SunSource & { clouds: CloudInputs },
  options: { scale: number; steps: number; lightTaps: number; look?: number; skipHighLayers?: boolean; temporalJitter?: boolean; reduced?: boolean; adaptive?: boolean },
  inlineDeck?: N,
  sharedView?: CloudSharedView,
  surfaceView?: N,
): N {
  const marchSteps = options.steps
  // Uniform step count and temporal jitter selector let full and shed cloud passes share one
  // compiled 67 KB pipeline instead of compiling a duplicate pass during covered warm-up.
  const marchStepsU = uniform(marchSteps, 'int').setGroup(renderGroup)
  const invMarchStepsU = uniform(1 / marchSteps).setGroup(renderGroup)
  const temporalJitterU = uniform(options.temporalJitter ? 1 : 0).setGroup(renderGroup)
  const weatherNode: N = texture(neutralWeatherTexture())
  /** Look 2: the low deck from baked noise and the weather map, lit by scattering octaves. */
  const atlasLook = (options.look ?? 1) >= 2
  const live = (read: () => number): N => uniform(0).setGroup(renderGroup).onRenderUpdate(read)

  // Everything a frame's light and layout need, worked out once a render and read by the
  // uniforms below.
  const s = {
    id: -1 as number | undefined, strata: strataFor(2, 1), thickness: 0, invThickness: 1, base: 0, altitude: { mid: 0, cirrus: 0 },
    dir: [new Vector3(0, 1, 0), new Vector3(0, 1, 0), new Vector3(0, 1, 0)], sun: [new Vector3(), new Vector3(), new Vector3()],
    zenith: new Vector3(), horizon: new Vector3(), horizonShade: new Vector3(), under: new Vector3(), albedo: new Vector3(1, 1, 1), starlight: new Vector3(), cells: 1, invCells: 1,
    skyZenith: new Vector3(),
    planetCover: 0, cover: 0, density: 0, deckDensity: 0, threshold: 0.85, frequency: 1, invTileSize: 1, speed: 0, invR: 0, radius: 1e6,
    ambient: 1, moon: 1, night: 0, glacialDaylight: 0, glacialSheets: 0, drift: new Vector2(), wave3: 0, wave4: 0, lightStep: 0, lightK: 0, glow: 1,
    roundness: 0.3, anvil: 0, midAmount: 0, cirrusAmount: 0, lastCells: -1,
    cirrusPatch: 2, invCirrusPatch: 0.5, warpCells: 2, invWarpCells: 0.5,
    cirrusLong: 3, invCirrusLong: 1 / 3, cirrusAcross: 6, invCirrusAcross: 1 / 6,
    midPatch: 2, invMidPatch: 0.5, midAcross: 4, invMidAcross: 0.25,
    midLong: 2, invMidLong: 0.5, midLumps: 3, invMidLumps: 1 / 3,
    lensLong: 3, invLensLong: 1 / 3, lensAcross: 5, invLensAcross: 0.2,
    tileScale: 1 / 1000, driftScale: 0, usualKind: 0.5, under2: new Vector3(),
    driftTile: new Vector2(), atlasCoverBase: 0, atlasCoverScale: 0, atlasLiftScale: 0, atlasAnvilScale: 0, atlasMoistScale: 0,
    midShell: new Vector4(0, 1e-6, 1, 1), cirrusShell: new Vector4(0, 1e-6, 1, 1),
    // Issue 438, stage 2. The slab the march covers, in shares of the deck from its base (0 and 1 with no spread).
    slabLow: 0, slabHigh: 1, spread: 0, breakup: 0, warp: 0, coupling: 0,
  }
  const lifts = [SUN_LIFT.low, SUN_LIFT.mid, SUN_LIFT.cirrus]
  const extremes = { version: -1, revision: -1, spread: NaN, kind: NaN, weather: NaN, slab: [0, 1] as [number, number] }
  const shares = { sun: 0, moon: 0 }
  const rgb: [number, number, number] = [0, 0, 0], sunVec: [number, number, number] = [0, 1, 0]
  const palette: CloudPalette = { lit: [1, 1, 1], shade: [1, 1, 1], shadeRatio: [1, 1, 1] }
  const refresh = (frame?: { renderId?: number }): typeof s => {
    const id = frame?.renderId
    if (id !== undefined && id === s.id) return s
    s.id = id
    const clouds = source.clouds, sky = clouds.sky
    s.strata = strataFor(clouds.look ?? 2, clouds.atmosphere)
    s.base = postCloudBase.value * (0.5 + clouds.elevation)
    s.thickness = deckThickness(postCloudDepth.value, s.strata, postCloudBillow.value)
    s.invThickness = 1 / Math.max(1e-6, s.thickness)
    strataAltitudes(s.base + s.thickness, postCloudMidHeight.value, postCloudCirrusHeight.value, s.altitude)
    s.invTileSize = 1 / Math.max(1, clouds.worldSize)
    s.cells = Math.max(1, Math.round(clouds.worldSize * clouds.scale * (1 / 0.024)))
    if (s.cells !== s.lastCells) {
      s.lastCells = s.cells
      s.invCells = 1 / s.cells
      const wave = (Math.PI * 2) * s.invCells
      s.wave3 = wave * 3
      s.wave4 = wave * 4
      s.cirrusPatch = Math.max(2, Math.round(s.cells * 0.2)); s.invCirrusPatch = 1 / s.cirrusPatch
      s.warpCells = Math.max(2, Math.round(s.cells * 0.3)); s.invWarpCells = 1 / s.warpCells
      s.cirrusLong = Math.max(3, Math.round(s.cells * 0.5)); s.invCirrusLong = 1 / s.cirrusLong
      s.cirrusAcross = Math.max(6, Math.round(s.cells * 2.2)); s.invCirrusAcross = 1 / s.cirrusAcross
      s.midPatch = s.cirrusPatch; s.invMidPatch = s.invCirrusPatch
      s.midAcross = Math.max(4, Math.round(s.cells * 1.6)); s.invMidAcross = 1 / s.midAcross
      s.midLong = Math.max(2, Math.round(s.cells * 0.35)); s.invMidLong = 1 / s.midLong
      s.midLumps = Math.max(3, Math.round(s.cells * 0.8)); s.invMidLumps = 1 / s.midLumps
      s.lensLong = Math.max(3, Math.round(s.cells * 0.45)); s.invLensLong = 1 / s.lensLong
      s.lensAcross = Math.max(5, Math.round(s.cells * 1.2)); s.invLensAcross = 1 / s.lensAcross
    }
    if (atlasLook) {
      // Whole shape tiles across the world; the wind's drift, kept in lattice cells, in tiles.
      const tiles = Math.max(1, Math.round(s.cells / ATLAS_CELLS_PER_TILE))
      s.tileScale = tiles * s.invTileSize
      s.driftScale = tiles * s.invCells
      s.usualKind = Math.min(1, Math.max(0, 0.1 + 0.42 * Math.min(1, s.strata.billow) + 0.4 * s.strata.anvil))
      // Columns of differing height, and the noise moved so its tiles do not line up (cloudColumns.ts).
      s.spread = Math.max(0, Math.min(1, postCloudBaseSpread.value))
      s.breakup = Math.max(0, Math.min(1, postCloudBreakup.value))
      const slab = deckSlab(s.spread)
      s.slabLow = slab[0]; s.slabHigh = slab[1]
      // Stage 3 (post.cloudFogBridge): the march covers only the heights this world's weather reaches.
      // Worked out again only when the map, the spread or the deck's own kind changes.
      const held = clouds.weatherMap
      if (postCloudFogBridge.value > 0 && held) {
        const wAmt = Math.max(0, Math.min(1, postCloudWeather.value))
        if (extremes.version !== held.version || extremes.revision !== held.revision || extremes.spread !== s.spread || extremes.kind !== s.usualKind || extremes.weather !== wAmt) {
          extremes.version = held.version; extremes.revision = held.revision; extremes.spread = s.spread; extremes.kind = s.usualKind; extremes.weather = wAmt
          columnExtremes(held.map.data, s.spread, s.usualKind, wAmt, MOIST_TOP * wAmt, extremes.slab)
        }
        s.slabLow = extremes.slab[0]; s.slabHigh = extremes.slab[1]
      }
      s.warp = warpTiles(tiles, s.breakup)
    }
    // The thin layers read the map too (their share by place), in either look.
    weatherNode.value = clouds.weatherMap?.texture ?? neutralWeatherTexture()
    s.coupling = clouds.weatherMap ? Math.max(0, Math.min(1, postCloudOutflow.value)) * Math.max(0, Math.min(1, postCloudWeather.value)) : 0
    const postCloudVal = postClouds.value
    const atmoCap = Math.min(1, clouds.atmosphere)
    const cloudCap = Math.min(1, postCloudVal)
    s.planetCover = clouds.coverage
    s.cover = Math.min(1, clouds.coverage * s.strata.cumulus)
    // Cap atmosphere on low-deck density (matching midAmount/cirrusAmount) so dense-atmosphere worlds
    // like Mire (1.65) do not render solid opaque putty over dark terrain (#509).
    s.density = clouds.density * atmoCap * postCloudVal
    s.threshold = 0.85 - s.cover * 0.65
    s.frequency = s.cells * s.invTileSize
    s.speed = clouds.speed
    s.roundness = 0.3 * Math.min(1.5, s.strata.billow * postCloudBillow.value)
    s.anvil = 0.1 * s.strata.anvil
    s.midAmount = options.skipHighLayers ? 0 : s.strata.mid * postCloudMid.value * Math.min(1, clouds.coverage * (1 / 0.35)) * atmoCap * cloudCap
    s.cirrusAmount = options.skipHighLayers ? 0 : s.strata.cirrus * postCloudCirrus.value * (0.55 + 0.45 * Math.min(1, clouds.coverage * 2.5)) * atmoCap * cloudCap
    const cf = curveFactor()
    s.invR = cf
    s.radius = 1 / Math.max(cf, 1e-6)
    const midAlt = s.altitude.mid, cirrusAlt = s.altitude.cirrus
    s.midShell.set(midAlt, 1 / Math.max(1e-6, s.radius + midAlt), 1 / Math.max(1e-4, midAlt * 0.3), 1 / Math.max(1e-4, midAlt * 0.5))
    s.cirrusShell.set(cirrusAlt, 1 / Math.max(1e-6, s.radius + cirrusAlt), 1 / Math.max(1e-4, cirrusAlt * 0.3), 1 / Math.max(1e-4, cirrusAlt * 0.5))
    s.drift.set(clouds.offset.x * 1000, clouds.offset.y * 1000)
    if (atlasLook) {
      const wAmt = Math.max(0, Math.min(1, postCloudWeather.value))
      s.driftTile.set(s.drift.x * s.driftScale, s.drift.y * s.driftScale)
      s.atlasCoverBase = s.cover * (1 - 0.9 * wAmt)
      s.atlasCoverScale = s.cover * 1.8 * wAmt
      s.atlasLiftScale = wAmt * LIFT_COVER * Math.min(1, s.planetCover)
      s.atlasAnvilScale = s.strata.anvil * ANVIL_COVER
      s.atlasMoistScale = wAmt * MOIST_TOP
    }
    const sunDirection = source.sunDirection, moonDirection = source.lightDirection ?? sunDirection
    const lamp = source.sunColor, horizon = source.horizonColor
    cloudNightScattering(sunDirection.y, nightClouds.value, s)
    s.glacialDaylight = atmoCap > 0 ? sky?.glacialDaylight ?? 0 : 0
    s.glacialSheets = atmoCap > 0 ? sky?.glacialSheets ?? 0 : 0
    // The low deck alone casts ground shadows. Let the same deck disappear in clear daylight
    // in both the reduced march and the unsplit march, leaving the optically thin upper sheets.
    s.deckDensity = s.density * (1 - s.glacialSheets)
    const lensShare = 1 - s.glacialDaylight * (1 - SIERRA_CLOUD_FILL.midLayerShare)
    const fairDensity = Math.min(1, clouds.density / 0.16)
    s.midAmount *= lensShare + (0.92 * fairDensity - lensShare) * s.glacialSheets
    s.cirrusAmount *= 1 + (1.22 * fairDensity - 1) * s.glacialSheets
    sunVec[0] = sunDirection.x; sunVec[1] = sunDirection.y; sunVec[2] = sunDirection.z
    // The owner's sunrise glow (post.cloudSunriseGlow, issue 646): 1 unless the sun is low, set below by the deck's share of sunlight.
    s.glow = 1
    const warm = sky?.sunPathTint
    for (let i = 0; i < 3; i++) {
      layerLightShares(sunDirection.y, lifts[i], shares)
      // Only the sun's share is the sunrise: under the moon, a night deck is unchanged.
      if (i === 0) s.glow = 1 + (sunriseGlowGain(postCloudSunriseGlow.value, sunDirection.y) - 1) * (sky ? Math.max(0, Math.min(1, shares.sun)) : 0)
      if (sky && shares.sun > 0) {
        layerSunlight(sunVec, lifts[i], sky.params, postCloudSunset.value, sky.twilight, rgb)
        const k = sky.intensity * shares.sun
        const wk = warm ? 0.55 * shares.sun : 0
        s.dir[i].copy(sunDirection)
        s.sun[i].set(
          rgb[0] * k * (warm ? 1 + (warm[0] - 1) * wk : 1),
          rgb[1] * k * (warm ? 1 + (warm[1] - 1) * wk : 1),
          rgb[2] * k * (warm ? 1 + (warm[2] - 1) * wk : 1),
        )
      } else {
        // A source without a sky supplies its own direct light through dusk.
        const k = sky ? shares.moon * s.moon : s.moon
        s.dir[i].copy(moonDirection); s.sun[i].set((lamp?.r ?? 0) * k, (lamp?.g ?? 0) * k, (lamp?.b ?? 0) * k)
      }
    }
    s.lightStep = (s.thickness * 0.25) / Math.max(Math.abs(s.dir[0].y), 0.35)
    s.lightK = s.lightStep * SUN_EXTINCTION
    s.horizon.set(
      (horizon?.r ?? 0) * (warm ? 1 + (warm[0] - 1) * 0.55 : 1),
      (horizon?.g ?? 0) * (warm ? 1 + (warm[1] - 1) * 0.55 : 1),
      (horizon?.b ?? 0) * (warm ? 1 + (warm[2] - 1) * 0.55 : 1),
    )
    if (sky) {
      // Tops take the zenith, and a trace of an aurora when one is out.
      s.zenith.fromArray(cloudZenith(sky, rgb))
      // Bases take the horizon's glow, half of it from under the sun, and the sunlit ground.
      // When sky.atmoSunPath > 0, warm the low-sun underside bounce so cloud bases glow amber-pink (#649).
      const ground = Math.max(0, sunDirection.y) * 0.035, low = s.sun[0]
      const ur = warm ? 1 + (warm[0] - 1) * 0.85 : 1
      const ug = warm ? 1 + (warm[1] - 1) * 0.85 : 1
      const ub = warm ? 1 + (warm[2] - 1) * 0.85 : 1
      s.under.set(
        (0.5 * s.horizon.x + 0.5 * Math.min(sky.toward[0], 40) * ur) + low.x * ground,
        (0.5 * s.horizon.y + 0.5 * Math.min(sky.toward[1], 40) * ug) + low.y * ground * 0.92,
        (0.5 * s.horizon.z + 0.5 * Math.min(sky.toward[2], 40) * ub) + low.z * ground * 0.8,
      )
    } else { s.zenith.copy(s.horizon); s.under.copy(s.horizon) }
    s.skyZenith.copy(s.zenith)
    if (atlasLook) {
      // Look 2's bases: the same glow, with the sunlit ground's light counted in full.
      const more = sky ? Math.max(0, sunDirection.y) * (GROUND_BOUNCE - 0.035) : 0, low = s.sun[0]
      s.under2.set(s.under.x + low.x * more, s.under.y + low.y * more * 0.92, s.under.z + low.z * more * 0.8)
    }
    // Two-tone biome-accented cloud palette (#677): direct sunlight/moonlight takes `palette.lit`
    // via `albedo`, while ambient sky/underside fill takes `palette.shade` via `shadeRatio * albedo`.
    // `s.horizon` stays un-tinted so distant horizon-haze fallback matches true sky radiance, while
    // `s.horizonShade` carries the biome shadow tint into cloud ambient lighting.
    cloudPalette(s.strata, s.night, palette, s.glacialDaylight)
    s.albedo.set(palette.lit[0], palette.lit[1], palette.lit[2])
    const sr0 = palette.shadeRatio[0], sr1 = palette.shadeRatio[1], sr2 = palette.shadeRatio[2]
    s.zenith.set(s.zenith.x * sr0, s.zenith.y * sr1, s.zenith.z * sr2)
    s.horizonShade.set(s.horizon.x * sr0, s.horizon.y * sr1, s.horizon.z * sr2)
    s.under.set(s.under.x * sr0, s.under.y * sr1, s.under.z * sr2)
    if (atlasLook) s.under2.set(s.under2.x * sr0, s.under2.y * sr1, s.under2.z * sr2)
    // Indirect starlight on dark-side clouds (#614): unit placeNight=1 fill, gated per-ray by each cloud's
    // local night share so sunlit clouds and #649 sunrise warmth stay bit-for-bit untouched.
    cloudStarlightFill(1, nightClouds.value * atmoCap, 1 - s.night, rgb)
    s.starlight.set(rgb[0], rgb[1], rgb[2])
    return s
  }
  type Frame = { renderId?: number }
  const frameNumber = (read: (state: typeof s) => number): N => uniform(0).setGroup(renderGroup).onRenderUpdate((frame: Frame) => read(refresh(frame)))
  const frameVec = (read: (state: typeof s) => Vector3): N => uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector3 }) => { self.value.copy(read(refresh(frame))) })

  const planetCover = frameNumber(f => f.planetCover)
  const cover = frameNumber(f => f.cover)
  const density = frameNumber(f => f.density)
  const deckDensity = frameNumber(f => f.deckDensity)
  const base = frameNumber(f => f.base)
  const thickness = frameNumber(f => f.thickness)
  const invThickness = frameNumber(f => f.invThickness)
  // The slab the march covers: the deck, and with post.cloudBaseSpread the room under it for sheets and over it for towers.
  const slabLow = frameNumber(f => f.slabLow), slabHigh = frameNumber(f => f.slabHigh)
  const deckLow = frameNumber(f => f.base + f.slabLow * f.thickness)
  const deckSpan = frameNumber(f => (f.slabHigh - f.slabLow) * f.thickness)
  const spread = frameNumber(f => f.spread), breakup = frameNumber(f => f.breakup), warp = frameNumber(f => f.warp)
  const coupling = frameNumber(f => f.coupling)
  const threshold = frameNumber(f => f.threshold)
  const lightStepUniform = frameNumber(f => f.lightStep)
  const lightKUniform = frameNumber(f => f.lightK)
  const night = frameNumber(f => f.night)
  const glacialDaylight = frameNumber(f => f.glacialDaylight)
  const glacialSheets = frameNumber(f => f.glacialSheets)
  const fullNightMoon = live(() => fullNightMoonShare(nightClouds.value))
  const roundness = frameNumber(f => f.roundness)
  const anvil = frameNumber(f => f.anvil)
  // The shells thin with the planet's coverage, cirrus less than the mid layer.
  const midAmount = frameNumber(f => f.midAmount)
  const cirrusAmount = frameNumber(f => f.cirrusAmount)
  const lens = frameNumber(f => f.strata.lens * (1 - f.glacialSheets))
  const midShell: N = uniform(new Vector4()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector4 }) => { self.value.copy(refresh(frame).midShell) })
  const cirrusShell: N = uniform(new Vector4()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector4 }) => { self.value.copy(refresh(frame).cirrusShell) })
  const midAltitude = midShell.x
  const cirrusAltitude = cirrusShell.x
  const lowDir = frameVec(f => f.dir[0]), lowSun = frameVec(f => f.sun[0])
  const midDir = frameVec(f => f.dir[1]), midSun = frameVec(f => f.sun[1])
  const cirrusDir = frameVec(f => f.dir[2]), cirrusSun = frameVec(f => f.sun[2])
  const zenith = frameVec(f => f.zenith), horizon = frameVec(f => f.horizon), horizonShade = frameVec(f => f.horizonShade), under = frameVec(f => f.under)
  const skyZenith = frameVec(f => f.skyZenith)
  const albedo = frameVec(f => f.albedo)
  const starlight = frameVec(f => f.starlight)
  const silver = live(() => postCloudSilver.value)
  const sunriseGlow = frameNumber(f => f.glow)
  // Issue 646: the thin layers' approach fade, and the owner's visibility from the ground and from space.
  const invLayerApproach = live(() => 1 / Math.max(1, postCloudLayerApproach.value))
  const fromGround = live(() => Math.max(0, postCloudFromGround.value))
  const fromSpace = live(() => Math.max(0, postCloudFromSpace.value))
  const limbRing = live(() => Math.max(0, Math.min(1, postCloudLimbRing.value)))
  const powder = live(() => Math.max(0, Math.min(1, postCloudPowder.value)))
  const fill = frameNumber(f => postCloudFill.value * f.ambient)
  const fillBase = live(() => postCloudFill.value), nightShare = live(() => nightAmbientShare(nightClouds.value))

  // Fit whole lattice cells to the wrapping tile. At scale .0002 a cell is about 120 m;
  // each octave repeats at the tile boundary, including while wind moves the field.
  const invTileSize = frameNumber(f => f.invTileSize)
  const cells = frameNumber(f => f.cells)
  const invCells = frameNumber(f => f.invCells)
  // Whole cells across the tile for each shell pattern, cached in refresh() when cells changes.
  const cirrusPatch = frameNumber(f => f.cirrusPatch), invCirrusPatch = frameNumber(f => f.invCirrusPatch)
  const warpCells = frameNumber(f => f.warpCells), invWarpCells = frameNumber(f => f.invWarpCells)
  const cirrusLong = frameNumber(f => f.cirrusLong), invCirrusLong = frameNumber(f => f.invCirrusLong)
  const cirrusAcross = frameNumber(f => f.cirrusAcross), invCirrusAcross = frameNumber(f => f.invCirrusAcross)
  const midPatch = frameNumber(f => f.midPatch), invMidPatch = frameNumber(f => f.invMidPatch)
  const midAcross = frameNumber(f => f.midAcross), invMidAcross = frameNumber(f => f.invMidAcross)
  const midLong = frameNumber(f => f.midLong), invMidLong = frameNumber(f => f.invMidLong)
  const midLumps = frameNumber(f => f.midLumps), invMidLumps = frameNumber(f => f.invMidLumps)
  const lensLong = frameNumber(f => f.lensLong), invLensLong = frameNumber(f => f.invLensLong)
  const lensAcross = frameNumber(f => f.lensAcross), invLensAcross = frameNumber(f => f.invLensAcross)
  const frequency = frameNumber(f => f.frequency)
  const speed = frameNumber(f => f.speed)
  const invR = frameNumber(f => f.invR)
  const drift = uniform(new Vector2()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector2 }) => {
    self.value.copy(refresh(frame).drift)
  })
  const radius = frameNumber(f => f.radius)
  const centre: N = vec3(camera.camPos.x, radius.negate(), camera.camPos.z)

  // Lattice corner hash on cell numbers already wrapped to the tile; factor per-axis fract() and XY sums across 8 corners.
  const cornerHash = (cXY: N, sXY: N, py: N, px19: N, pz: N, pz19: N) => {
    const d = cXY.add(py.mul(pz19)).add(pz.mul(px19)).toVar()
    return fract(sXY.add(d.mul(2)).mul(pz.add(d)))
  }
  /** Value noise that repeats every `period.x` cells along x and `period.y` along z. */
  const noiseFp32 = Fn(([point, period, invPeriod]: [N, N, N]) => {
    const cell = floor(vec3(point)).toVar(), f = fract(vec3(point)).toVar()
    const t = f.mul(f).mul(float(3).sub(f.mul(2))).toVar()
    const per = vec2(period)
    const invPer = vec2(invPeriod)
    const xz0: N = cell.xz.sub(floor(cell.xz.mul(invPer)).mul(per)).toVar()
    const xz1Next: N = xz0.add(1).toVar()
    const xz1: N = select(xz1Next.greaterThanEqual(per), vec2(0, 0), xz1Next).toVar()
    const y0 = cell.y, y1 = cell.y.add(1)
    const pxz0: N = fract(xz0.mul(vec2(0.1031, 0.13787))).toVar()
    const pxz1: N = fract(xz1.mul(vec2(0.1031, 0.13787))).toVar()
    const px0 = pxz0.x, px1 = pxz1.x, pz0 = pxz0.y, pz1 = pxz1.y
    const py0 = fract(y0.mul(0.11369)).toVar(), py1 = fract(y1.mul(0.11369)).toVar()
    const pxz0_19: N = pxz0.add(19.19).toVar(), pxz1_19: N = pxz1.add(19.19).toVar()
    const px0_19 = pxz0_19.x, px1_19 = pxz1_19.x, pz0_19 = pxz0_19.y, pz1_19 = pxz1_19.y
    const py0_19 = py0.add(19.19).toVar(), py1_19 = py1.add(19.19).toVar()
    const c00 = px0.mul(py0_19).toVar(), s00 = px0.add(py0).toVar()
    const c10 = px1.mul(py0_19).toVar(), s10 = px1.add(py0).toVar()
    const c01 = px0.mul(py1_19).toVar(), s01 = px0.add(py1).toVar()
    const c11 = px1.mul(py1_19).toVar(), s11 = px1.add(py1).toVar()
    const low = mix(
      mix(cornerHash(c00, s00, py0, px0_19, pz0, pz0_19), cornerHash(c10, s10, py0, px1_19, pz0, pz0_19), t.x),
      mix(cornerHash(c01, s01, py1, px0_19, pz0, pz0_19), cornerHash(c11, s11, py1, px1_19, pz0, pz0_19), t.x),
      t.y,
    )
    const high = mix(
      mix(cornerHash(c00, s00, py0, px0_19, pz1, pz1_19), cornerHash(c10, s10, py0, px1_19, pz1, pz1_19), t.x),
      mix(cornerHash(c01, s01, py1, px0_19, pz1, pz1_19), cornerHash(c11, s11, py1, px1_19, pz1, pz1_19), t.x),
      t.y,
    )
    return mix(low, high, t.z)
  }, { point: 'vec3', period: 'vec2', invPeriod: 'vec2', return: 'float' })
  const noise = (point: N, period: N, invPeriod: N) => fastPeriodicNoise3(point, vec2(period), vec2(invPeriod), noiseFp32 as N)

  const billowed = (n: N): N => abs(n.mul(2).sub(1))
  const evolve: N = time.mul(speed).mul(300)
  const square: N = vec2(cells, cells)
  const invSquare: N = vec2(invCells, invCells)
  const square2: N = square.mul(2), invSquare2: N = invSquare.mul(0.5)
  const square4: N = square.mul(4), invSquare4: N = invSquare.mul(0.25)
  /** Three and four waves to the tile, in radians per lattice cell (precomputed per frame). */
  const wave3 = frameNumber(f => f.wave3)
  const wave4 = frameNumber(f => f.wave4)

  /**
   * The low deck's density at a point, and its height in the deck (0 base, 1 top), as a vec2.
   * A column reaches higher the further its base noise clears the coverage threshold, so the
   * middle of a cloud stands tall and its rim stays low: rounded tops over a flat base.
   * `blur` widens the cloud's edge for a march whose steps are long (a grazing sight line through
   * a kilometre of deck): detail finer than a step can only alias, so it is smoothed away.
   */
  const makeSampleDensityLattice = (coarse: boolean) => Fn(([point, blur]: N[]) => {
    const radial = point.sub(centre).toVar()
    const invDist = float(1).toVar()
    const xz2 = float(0).toVar()
    const altitude = float(point.y).toVar()
    If(invR.greaterThan(0), () => {
      const rXZ2 = radial.x.mul(radial.x).add(radial.z.mul(radial.z)).toVar()
      xz2.assign(rXZ2)
      const d2 = rXZ2.add(radial.y.mul(radial.y)).max(1e-8).toVar()
      const invD = inverseSqrt(d2).toVar()
      invDist.assign(invD)
      altitude.assign(d2.mul(invD).sub(radius))
    })
    const h: N = altitude.sub(base).mul(invThickness).toVar()
    const result = float(0).toVar()
    If(h.greaterThan(0).and(h.lessThan(1)), () => {
      // Higher needs more: domes. An anvil lets the top spread again.
      // Check against the strict mathematical upper bound (0.75 coarse, 1.0 + FOLD_LIFT full) before
      // running spherical acos, inverseSqrt, meander sines, and 8-corner 3D lattice hashes.
      const baseNeed: N = threshold.add(h.mul(h).sub(0.2).mul(roundness)).sub(hermite(h, 0.55, 1 / 0.35).mul(anvil))
      const need: N = (coarse ? baseNeed : baseNeed.sub(blur.mul(0.5))).toVar()
      If(need.lessThan(coarse ? 0.75 : 1.0 + FOLD_LIFT), () => {
        // Defer spherical arc-length acos + sqrt until the sample is inside the cloud layer and clearable.
        const horizontal = point.xz.toVar()
        If(invR.greaterThan(0), () => {
          const angle = acos(clamp(radial.y.mul(invDist), -1, 1))
          horizontal.assign(camera.camPos.xz.add(radial.xz.mul(inverseSqrt(xz2.max(1e-8))).mul(angle).mul(radius)))
        })
        // Value noise lies on a square grid, and heaped cloud drawn straight from it lines up in
        // rows and blocks. Each axis is pushed by a wave along the other, a whole number of waves
        // to the tile so the field still wraps: the grid's straight lines become meanders.
        const gx = horizontal.x.mul(frequency).add(drift.x).toVar(), gz = horizontal.y.mul(frequency).add(drift.y).toVar()
        // Gentle: a stronger push shears heaped cloud into streaks.
        const p: N = vec3(gx.add(sin(gz.mul(wave3)).mul(0.14)), h.mul(1.6), gz.add(sin(gx.mul(wave4)).mul(0.14))).toVar()
        const oct1: N = noise(p, square, invSquare).mul(0.5).toVar()
        if (coarse) {
          // Light-march shadow taps only need low-frequency base density (3x fewer hashes);
          // defer vertical envelope curves until the coarse field clears the threshold.
          const approx = oct1.add(0.25).toVar()
          If(approx.greaterThan(need), () => {
            const envelope = hermite(h, 0, 1 / 0.07).mul(invHermite(h, 0.88, 1 / 0.12)).mul(deckDensity)
            result.assign(hermite(approx, need, 10).mul(envelope))
          })
        } else {
          // Exact early-out: octaves 2 + 3 and the lift sum to at most 0.6, so empty air skips both octaves.
          If(oct1.add(0.5 + FOLD_LIFT).greaterThan(need), () => {
            const ev = evolve.toVar()
            // Folded about its middle, an octave is round bulges with creases between: heaped cloud.
            const oct12 = oct1.add(billowed(noise(p.mul(2).add(vec3(11.1, ev, 4.7)), square2, invSquare2)).mul(0.3)).toVar()
            // Exact early-out: octave 3 and the lift contribute at most 0.3.
            If(oct12.add(0.2 + FOLD_LIFT).greaterThan(need), () => {
              const field = oct12.add(FOLD_LIFT).add(billowed(noise(p.mul(4).add(vec3(ev, 7.3, 19.1)), square4, invSquare4)).mul(0.2)).toVar()
              If(field.greaterThan(need), () => {
                const envelope = hermite(h, 0, 1 / 0.07).mul(invHermite(h, 0.88, 1 / 0.12)).mul(deckDensity)
                // Edges soften with height into wisps; tops are denser than bases.
                result.assign(smoothstep(need, need.add(h.mul(0.1).add(0.06)).add(blur.mul(1.5)), field).mul(envelope).mul(h.mul(0.6).add(0.7)))
              })
            })
          })
        }
      })
    })
    return vec2(result, h)
  })

  // Look 2 ---------------------------------------------------------------------------------
  const tileScale = frameNumber(f => f.tileScale)
  const driftTile: N = uniform(new Vector2()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector2 }) => { self.value.copy(refresh(frame).driftTile) })
  const usualKind = frameNumber(f => f.usualKind)
  const atlasCoverBase = frameNumber(f => f.atlasCoverBase)
  const atlasCoverScale = frameNumber(f => f.atlasCoverScale)
  const atlasLiftScale = frameNumber(f => f.atlasLiftScale)
  const atlasAnvilScale = frameNumber(f => f.atlasAnvilScale)
  const atlasMoistScale = frameNumber(f => f.atlasMoistScale)
  const under2 = frameVec(f => f.under2)
  const detailAmount = live(() => Math.max(0, Math.min(1, postCloudDetail.value)))
  const footprint = live(() => options.reduced ? postCloudDetailFootprint.value : 0)
  const smoothing = options.reduced ? live(() => postCloudUpsample.value) : null
  const weatherAmount = live(() => Math.max(0, Math.min(1, postCloudWeather.value)))
  const octave = live(() => octaveShare(postCloudMultiScatter.value))
  const evShape = evolve.mul(0.004)
  const evDetail = evolve.mul(0.02)
  const OCTAVE_WEIGHTS = vec3(0.625, 0.25, 0.125)
  // Baked on the first look 2 graph, behind the entry cover or the settings veil; never in look 1.
  const atlas = atlasLook ? cloudAtlas() : null
  const shapeNode: N = atlas ? texture3D(atlas.shape) : null
  const detailNode: N = atlas ? texture3D(atlas.detail) : null

  /**
   * Look 2's low deck: density and height in the deck, as sampleDensityLattice returns them.
   * The weather map says how much cloud stands here, of what kind and how tall; the shape noise
   * is cut by that, and the detail noise eats the edge that is left. A shadow tap (`coarse`)
   * stops at the shape: one weather read and one shape read.
   */
  const makeSampleDensityAtlas = (coarse: boolean) => Fn(([point, blur]: N[], builder: N) => {
    const radial = point.sub(centre).toVar()
    const invDist = float(1).toVar()
    const xz2 = float(0).toVar()
    const altitude = float(point.y).toVar()
    If(invR.greaterThan(0), () => {
      const rXZ2 = radial.x.mul(radial.x).add(radial.z.mul(radial.z)).toVar()
      xz2.assign(rXZ2)
      const d2 = rXZ2.add(radial.y.mul(radial.y)).max(1e-8).toVar()
      const invD = inverseSqrt(d2).toVar()
      invDist.assign(invD)
      altitude.assign(d2.mul(invD).sub(radius))
    })
    const lift: N = altitude.sub(base).toVar()
    const h: N = lift.mul(invThickness).toVar()
    const result = float(0).toVar()
    // Height within this cloud, 0 its base and 1 its own top: what its light is graded by.
    const within = float(h).toVar()
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    If(h.greaterThan(slabLow).and(h.lessThan(slabHigh)), () => {
      const horizontal = point.xz.toVar()
      If(invR.greaterThan(0), () => {
        // Exact small-angle series for angle / sin(angle) = 1 + s^2/6 + 3*s^4/40 (< 1e-6 error
        // for s^2 < 0.0625, i.e. angle < 0.25 rad: 100% of low-deck cloud march steps and shadow taps),
        // eliminating acos() and a second inverseSqrt() per cloud density/shadow sample.
        const s2 = xz2.mul(invDist).mul(invDist).toVar()
        If(s2.lessThan(0.0625), () => {
          const factor = invDist.mul(float(1).add(s2.mul(float(1 / 6).add(s2.mul(0.075))))).mul(radius)
          horizontal.assign(camera.camPos.xz.add(radial.xz.mul(factor)))
        }).Else(() => {
          const angle = acos(clamp(radial.y.mul(invDist), -1, 1))
          horizontal.assign(camera.camPos.xz.add(radial.xz.mul(inverseSqrt(xz2.max(1e-8))).mul(angle).mul(radius)))
        })
      })
      // The map is fixed to the ground, centred on the origin as the terrain is.
      const place01 = horizontal.mul(invTileSize).toVar()
      const weather = weatherNode.sample(place01.add(0.5)).level(float(0)).toVar()
      const sampleAfterColumn = (need: N, w: N, hb: N, kind: N, sheet: N, tower: N) => {
        const moved = vec2(0, 0).toVar()
        If(warp.greaterThan(0.0001), () => {
          const turn = place01.yx.mul(Math.PI * 2).add(vec2(1.7, 0.4))
          moved.addAssign(vec2(sin(turn.x), sin(turn.y)).mul(warp))
        })
        If(breakup.greaterThan(0.0001), () => {
          moved.addAssign(vec2(kind.sub(0.5), weather.b.sub(0.5)).mul(WEATHER_WARP).add(vec2(WIND_LEAN[0], WIND_LEAN[1]).mul(hb)).mul(breakup))
        })
        const placeXZ = horizontal.mul(tileScale).add(driftTile).add(moved)
        // A sheet's noise is flatter than a head's and a tower's taller: each kind has its own proportions.
        const upward = float(1).add(breakup.mul(sheet.mul(SHEET_FLATTEN).sub(tower.mul(TOWER_STRETCH))))
        const place = vec3(placeXZ.x, lift.mul(tileScale).mul(upward).add(evShape), placeXZ.y).toVar()
        const shape = shapeNode.sample(place).level(float(0)).toVar()
        if (useF16) {
          const dense = (cloudAtlasShapeF16({
            shape, needIn: need, wIn: w, blur15: coarse ? float(0) : blur.mul(1.5),
          }) as N).toVar()
          If(dense.greaterThan(0), () => {
            if (coarse) {
              result.assign(dense.mul(deckDensity))
            } else {
              const detailWeight = detailAmount.mul(float(1).sub(clamp(blur.mul(5), 0, 1))).toVar()
              const kept = dense.toVar()
              If(detailWeight.greaterThan(0.001), () => {
                const wisps = detailNode.sample(place.mul(DETAIL_TILES).add(vec3(0, evDetail, 0))).level(float(0)).rgb
                kept.assign(cloudAtlasDetailF16({ wisps, denseIn: dense, hbIn: hb, detailWeightIn: detailWeight }))
              })
              result.assign(kept.mul(deckDensity).mul(hb.min(1).mul(0.6).add(0.7)))
            }
          })
        } else {
          If(shape.r.add(CREASE_CUT * 0.5).greaterThan(need), () => {
            const cells3 = dot(shape.gba, OCTAVE_WEIGHTS)
            // The base shape with creases cut into it by the cell noise.
            const body = shape.r.sub(float(1).sub(cells3).mul(CREASE_CUT)).add(CREASE_CUT * 0.5).toVar()
            If(body.greaterThan(need), () => {
              const edge = coarse ? w.mul(0.03).add(0.025) : w.mul(0.03).add(0.025).add(blur.mul(1.5))
              const dense = smoothstep(need, need.add(edge), body).toVar()
              if (coarse) {
                result.assign(dense.mul(deckDensity))
              } else {
                const detailWeight = detailAmount.mul(float(1).sub(clamp(blur.mul(5), 0, 1))).toVar()
                const kept = dense.toVar()
                If(detailWeight.greaterThan(0.001), () => {
                  const wisps = detailNode.sample(place.mul(DETAIL_TILES).add(vec3(0, evDetail, 0))).level(float(0))
                  const fine = dot(wisps.rgb, OCTAVE_WEIGHTS)
                  // Curls at the base, round billows above: the detail turns over with height.
                  const eaten = mix(fine, float(1).sub(fine), clamp(hb.mul(4), 0, 1)).mul(detailWeight).toVar()
                  // Eats most where the cloud is thin (its edge) and leaves the core whole.
                  kept.assign(clamp(dense.sub(eaten.mul(float(1).sub(dense))).div(float(1).sub(eaten.mul(0.6))), 0, 1))
                })
                result.assign(kept.mul(deckDensity).mul(hb.min(1).mul(0.6).add(0.7)))
              }
            })
          })
        }
      }
      if (useF16) {
        const col = (cloudAtlasColumnF16({
          weather, hIn: h, usualKind, weatherAmount, spread,
          coverBase: atlasCoverBase, coverScale: atlasCoverScale,
          liftScale: atlasLiftScale, anvilScale: atlasAnvilScale, moistScale: atlasMoistScale,
          blurHalf: coarse ? float(0) : blur.mul(0.5),
        }) as N).toVar()
        within.assign(col.y)
        If(col.x.greaterThanEqual(0), () => {
          const kind = col.w
          const k2 = kind.mul(2)
          const sheet = float(1).sub(clamp(k2, 0, 1))
          const tower = clamp(k2.sub(1), 0, 1)
          sampleAfterColumn(col.x, col.y, col.z, kind, sheet, tower)
        })
      } else {
        const kind = mix(usualKind, weather.g, weatherAmount).toVar()
        const k2 = kind.mul(2).toVar()
        const cumulusShare = clamp(k2, 0, 1).toVar(), tower = clamp(k2.sub(1), 0, 1).toVar()
        const sheet = float(1).sub(cumulusShare)
        const top0 = min(1, mix(float(KIND_TOP.sheet), float(KIND_TOP.cumulus), cumulusShare)
          .add(tower.mul(KIND_TOP.tower - KIND_TOP.cumulus))
          .add(weather.b.mul(atlasMoistScale))).toVar()
        // This column's own base and top (cloudColumns.ts columnSpan): a sheet dips into moist air, cumulus
        // floats higher where it is dry, a tower rises over the deck. All 0 with post.cloudBaseSpread at 0.
        const shift = spread.mul(cumulusShare.sub(tower).mul(float(1).sub(weather.b)).mul(BASE_LIFT).sub(sheet.mul(weather.b.mul(0.6).add(0.4)).mul(BASE_DIP))).toVar()
        const rise = spread.mul(tower).mul(TOWER_RISE).toVar()
        const hb = h.sub(shift).toVar()
        const top = top0.add(rise).toVar()
        // Steps under this column's base or above its top have no cloud: skip the profile, cover and 3D shape sample.
        If(hb.greaterThan(0).and(hb.lessThan(top)), () => {
          const w = hb.div(top).toVar()
          within.assign(w)
          // Heaped cloud rounds off toward its top; a flat sheet keeps its body: roundness is the planet's.
          const profile = hermite(hb, 0, 12.5).mul(invHermite(w, 0.35, 1 / 0.65)).toVar()
          const local = clamp(
            atlasCoverBase.add(weather.r.mul(atlasCoverScale))
              .add(weather.a.mul(atlasLiftScale))
              // A tower's shelf spreads near its own top, which rides up with the tower.
              .add(hermite(hb.sub(rise), SHELF_FROM, 1 / SHELF_SPAN).mul(kind).mul(atlasAnvilScale)),
            0, COVER_MOST).toVar()
          If(profile.mul(local).greaterThan(0.004), () => {
            // Higher in its profile a column needs more: heads round off, and a tower's is the tallest.
            const baseNeed = float(1).sub(local.mul(COVER_FILL)).add(float(1).sub(profile).mul(PROFILE_CUT))
            const need = (coarse ? baseNeed : baseNeed.sub(blur.mul(0.5))).toVar()
            // Exact upper bound: rgba8unorm shape.r <= 1.0, so shape.r + CREASE_CUT * 0.5 <= 1.3.
            If(need.lessThan(1 + CREASE_CUT * 0.5), () => {
              sampleAfterColumn(need, w, hb, kind, sheet, tower)
            })
          })
        })
      }
    })
    return vec2(result, within)
  })
  const sampleDensityFull = atlasLook ? makeSampleDensityAtlas(false) : makeSampleDensityLattice(false)
  const sampleDensityCoarse = atlasLook ? makeSampleDensityAtlas(true) : makeSampleDensityLattice(true)

  // Since centre = (camPos.x, -radius, camPos.z), origin - centre = (0, origin.y + radius, 0),
  // so b = (origin.y + radius) * direction.y and relSq = (origin.y + radius)^2 are shared across all shells.
  const sphereHitsFrom = Fn(([b, relSq, rad]: [N, N, N]) => {
    const disc = b.mul(b).sub(relSq.sub(rad.mul(rad))).toVar()
    const hits = vec2(1, -1).toVar()
    If(disc.greaterThanEqual(0), () => {
      const nb = b.negate().toVar()
      const root = sqrt(max(disc, 0)).toVar()
      hits.assign(vec2(nb.sub(root), nb.add(root)))
    })
    return hits
  }, { b: 'float', relSq: 'float', rad: 'float', return: 'vec2' })

  const origin = camera.camPos
  // The owner's cloud visibility for the camera's height (issue 646): from the ground, from space, smooth between.
  const seenFrom = cloudVisibilityNode(fromGround, fromSpace, origin.y, cirrusAltitude)

  const shellHitFrom = thinShellIntersection(origin, invR, radius, sphereHitsFrom)

  /** How far inside the planet's disc a sight line passes: 0 at its edge and outside, rising inward. */
  const planetShareFrom = Fn(([direction, relSq, b]: N[]) => {
    // The discriminant of the sight line against the planet, as a share of the squared distance to its centre.
    return b.mul(b).sub(relSq.sub(radius.mul(radius))).div(relSq).mul(select(direction.y.lessThan(0), float(1), float(0)))
  })

  /** A point's place on the wrapping tile, as fractions of it, following the planet's curve. */
  const tilePlace = Fn(([point]: N[]) => {
    const horizontal = vec2(point.x, point.z).toVar()
    If(invR.greaterThan(0), () => {
      const radial = point.sub(centre).toVar()
      const rXZ2 = radial.x.mul(radial.x).add(radial.z.mul(radial.z)).toVar()
      const invD = inverseSqrt(rXZ2.add(radial.y.mul(radial.y)).max(1e-8)).toVar()
      const s2 = rXZ2.mul(invD).mul(invD).toVar()
      If(s2.lessThan(0.0625), () => {
        const factor = invD.mul(float(1).add(s2.mul(float(1 / 6).add(s2.mul(0.075))))).mul(radius)
        horizontal.assign(camera.camPos.xz.add(radial.xz.mul(factor)))
      }).Else(() => {
        const angle = acos(clamp(radial.y.mul(invD), -1, 1))
        horizontal.assign(camera.camPos.xz.add(radial.xz.mul(inverseSqrt(rXZ2.max(1e-8))).mul(angle).mul(radius)))
      })
    })
    return horizontal.mul(invTileSize)
  })
  const layerNoise = (g: N, nx: N, nz: N, invNx: N, invNz: N, y: N | number): N =>
    noise(vec3(g.x.mul(nx), y, g.y.mul(nz)), vec2(nx, nz), vec2(invNx, invNz))

  const filaments = SIERRA_FILAMENTS
  const filamentDepth = (patch: N, strand: N, fine: N, strength: number): N => {
    const envelope = smoothstep(filaments.envelopeFrom, filaments.envelopeTo, patch)
    // Draw a ribbon around a contour of the stretched noise. Fine noise moves the
    // contour and textures its core. It never cuts the broad envelope into cells.
    const centre = fine.sub(0.5).mul(filaments.fineBend).add(filaments.centre)
    const span = abs(strand.sub(centre)).toVar()
    const veil = float(1).sub(smoothstep(0.02, filaments.veilWidth, span))
    const thread = float(1).sub(smoothstep(0, filaments.threadWidth, span))
    return veil.mul(0.52).add(thread.mul(fine.mul(0.35).add(0.13))).mul(envelope).mul(strength)
  }

  /** Cirrus: long streaks drawn out along x, bent by a slow warp, with finer fibres in them. Optical depth. */
  const cirrusField = Fn(([g]: N[]) => {
    const out = float(0).toVar()
    const ev = evolve.toVar()
    const patch = layerNoise(g, cirrusPatch, cirrusPatch, invCirrusPatch, invCirrusPatch, ev.mul(0.05).add(3.1)).toVar()
    const patchScale = patch.mul(1.4).add(0.25).toVar()
    const hasFilaments = glacialSheets.greaterThan(0.001).and(patch.greaterThan(filaments.envelopeFrom)).toVar()
    const hasCloud = glacialSheets.lessThan(0.999).and(patchScale.greaterThan(0.5)).toVar()
    If(hasCloud.or(hasFilaments), () => {
      const warp = layerNoise(g, warpCells, warpCells, invWarpCells, invWarpCells, 7.7).sub(0.5)
      const bent = vec2(g.x, g.y.add(warp.mul(1.3).mul(invCirrusAcross))).toVar()
      const streak = layerNoise(bent, cirrusLong, cirrusAcross, invCirrusLong, invCirrusAcross, ev.mul(0.1).add(1.3)).toVar()
      const hasBody = hasCloud.and(streak.mul(0.62).add(0.38).mul(patchScale).greaterThan(0.5))
      If(hasBody.or(hasFilaments), () => {
        const fibre = layerNoise(bent, cirrusLong.mul(3), cirrusAcross.mul(3), invCirrusLong.mul(1 / 3), invCirrusAcross.mul(1 / 3), 5.9).toVar()
        If(hasBody, () => {
          const d = hermite(streak.mul(0.62).add(fibre.mul(0.38)).mul(patchScale), 0.5, 1 / 0.42).toVar()
          out.assign(d.mul(d).mul(0.5).add(d.mul(0.08)))
        })
        If(glacialSheets.greaterThan(0.001), () => {
          out.assign(mix(out, filamentDepth(patch, streak, fibre, filaments.cirrusDepth), glacialSheets))
        })
      })
    })
    return out
  })

  /** The mid layer: rows rippled across x in patches, or smooth lens-shaped bands. Optical depth. */
  const midField = Fn(([g]: N[]) => {
    const out = float(0).toVar()
    const ev = evolve.toVar()
    const patch = layerNoise(g, midPatch, midPatch, invMidPatch, invMidPatch, ev.mul(0.05).add(11.3)).toVar()
    const ripScale = patch.mul(1.2).add(0.4).toVar()
    const hasFilaments = glacialSheets.greaterThan(0.001).and(patch.greaterThan(filaments.envelopeFrom)).toVar()
    const hasLens = lens.greaterThan(0.001).toVar()
    const hasRip = glacialSheets.lessThan(0.999).and(float(1).sub(lens).greaterThan(0.001)).and(ripScale.greaterThan(0.58)).toVar()
    If(hasLens.or(hasRip).or(hasFilaments), () => {
      const warp = layerNoise(g, warpCells, warpCells, invWarpCells, invWarpCells, 9.1).sub(0.5).toVar()
      const bent = vec2(g.x.add(warp.mul(invMidAcross)), g.y)
      const rows = layerNoise(bent, midAcross, midLong, invMidAcross, invMidLong, 2.7).toVar()
      const rippled = float(0).toVar()
      If(hasRip.and(rows.mul(0.55).add(0.45).mul(ripScale).greaterThan(0.58)), () => {
        const lumps = layerNoise(g, midLumps, midLumps, invMidLumps, invMidLumps, ev.mul(0.1).add(6.1))
        rippled.assign(hermite(rows.mul(0.55).add(lumps.mul(0.45)).mul(ripScale), 0.58, 1 / 0.28))
      })
      const lensShape = float(0).toVar()
      const fairShape = float(0).toVar()
      If(hasLens.or(hasFilaments), () => {
        const swept = vec2(g.x, g.y.add(warp.mul(invLensAcross).mul(glacialSheets)))
        const strand = layerNoise(swept, lensLong, lensAcross, invLensLong, invLensAcross, 4.4).toVar()
        If(hasLens, () => {
          lensShape.assign(hermite(strand.mul(patch.mul(0.5).add(0.75)), 0.62, 1 / 0.18).mul(rows.mul(0.2).add(0.8)))
        })
        If(hasFilaments, () => { fairShape.assign(filamentDepth(patch, strand, rows, filaments.midDepth)) })
      })
      out.assign(mix(mix(rippled, lensShape, lens), fairShape, glacialSheets))
    })
    return out
  })

  const hgNode = (cos: N, g: number): N => {
    const d = max(1e-4, float(1 + g * g).sub(cos.mul(2 * g)))
    const invSqrtD = inverseSqrt(d).toVar()
    return float(1 - g * g).mul(invSqrtD).mul(invSqrtD).mul(invSqrtD)
  }
  /** Light a cloud sends toward the eye per unit of sunlight: both lobes, an even floor, the silver lobe. */
  const directScale = (cos: N): N => {
    const phase = min(PHASE_CAP, hgNode(cos, PHASE_FORWARD).mul(1 - PHASE_BACK_SHARE).add(hgNode(cos, PHASE_BACK).mul(PHASE_BACK_SHARE)))
    return phase.mul(0.09).add(0.05).add(min(SILVER_CAP, hgNode(cos, PHASE_SILVER)).mul(silver).mul(0.004))
  }

  // Work in premultiplied radiance, once per layer. Preserve its transmittance and lit detail.
  const glacialFill = (light: N, alpha: N, haze: N, sunlight: N, localNight: N, direction: N, frontShare: N, layer: 'deck' | 'mid' | 'cirrus'): N => {
    const sky = mix(haze, skyZenith, smoothstep(0.08, 0.8, direction.y)).mul(frontShare).toVar()
    // Fine cirrus fibres take cream light early. The mid sheet stays closer to the sky.
    const look = SIERRA_CLOUD_FILL
    const body = layer === 'cirrus' ? smoothstep(look.cirrusBodyFrom, look.cirrusBodyTo, alpha)
      : layer === 'mid' ? smoothstep(look.midBodyFrom, look.midBodyTo, alpha)
        : smoothstep(look.bodyFrom, look.bodyTo, alpha)
    const blend = glacialDaylight.mul(float(1).sub(localNight))
      .mul(mix(SIERRA_CLOUD_FILL.edgeShare, SIERRA_CLOUD_FILL.bodyShare, body))
    const skyLight = dot(sky, vec3(0.2126, 0.7152, 0.0722))
    const cream = vec3(...SIERRA_CLOUD_FILL.cream).mul(skyLight).add(sunlight.mul(frontShare.mul(SIERRA_CLOUD_FILL.sunlight)))
    const filled = mix(light, max(light, mix(sky, cream, body).mul(alpha)), blend)
    if (layer === 'deck') return filled
    const white = vec3(...look.cream).mul(max(sky.r, max(sky.g, sky.b)).mul(look.sheetWhiteScale))
      .add(sunlight.mul(frontShare.mul(look.sunlight)))
    const scattered = mix(sky, white, smoothstep(look.sheetWhiteFrom, look.sheetWhiteTo, alpha)).mul(alpha)
    return mix(filled, max(filled, scattered), glacialSheets.mul(float(1).sub(localNight)))
  }

  /** One thin layer where the sight line crosses its shell: premultiplied colour and opacity. */
  const shellLayer = (field: N, shell: N, amount: N, lightDir: N, sunlight: N, driftSpeed: number) => Fn(([direction, t, seen, relSq, b, hazeColour, hazeMix]: N[]) => {
    const altitude = shell.x, invShellRadius = shell.y, invHazeSpan = shell.w
    const out = vec4(0).toVar()
    const point = origin.add(direction.mul(t))
    const placed = tilePlace(point).toVar()
    const g = placed.add(drift.mul(invCells.mul(driftSpeed))).toVar()
    // The layer's share at this place (cloudColumns.ts, post.cloudOutflow): lens cloud stands in the lee
    // of ground that lifts the air and on a storm's flank; cirrus streams downwind off a storm's top.
    // The wind blows along x, as the streaks are drawn. Off, and with no map, the layer is even.
    const share = float(1).toVar()
    If(coupling.greaterThan(0.001), () => {
      const at = placed.add(0.5)
      const read = (upwind: number): N => weatherNode.sample(at.sub(vec2(upwind, 0))).level(float(0))
      const storm = (w: N): N => clamp(w.g.mul(2).sub(1), 0, 1)
      if (field === cirrusField) {
        const near = read(CIRRUS_NEAR).toVar(), far = read(CIRRUS_FAR).toVar()
        const from = (w: N): N => w.r.mul(max(storm(w), w.b.mul(0.6)))
        share.assign(mix(float(1), clamp(max(from(near), from(far).mul(0.8)).mul(2.2).add(CIRRUS_FLOOR), 0, 1), coupling))
      } else {
        const w = read(MID_LEE).toVar()
        share.assign(mix(float(1), clamp(max(w.a, w.r.mul(storm(w))).mul(1.7).add(MID_FLOOR), 0, 1), coupling))
      }
    })
    const envelope = field(g).mul(amount).mul(share)
    const tau = envelope.toVar()
    if (inlineDeck) {
      If(glacialSheets.lessThan(0.999), () => {
        tau.mulAssign(mix(shellDetail(g, field === cirrusField, lens), float(1), glacialSheets))
      })
    }
    If(tau.greaterThan(0.002), () => {
      // A grazing sight line crosses more of a thin layer, and at the shell's own limb the
      // layer is edge on: it thins out there rather than ending in a hard arc.
      // Algebraic identity on the shell sphere (|point - centre| = radius + altitude):
      // dot(direction, (point - centre) / |point - centre|) = (b + t) / (radius + altitude).
      const across = select(invR.greaterThan(0), abs(b.add(t)).mul(invShellRadius), abs(direction.y)).toVar()
      // Seen from above, a thin layer shows over the planet and fades out beyond its
      // edge: a veil against black space reads as a grey smudge.
      // The change from under (everywhere) to over (only over the planet) runs across the approach
      // fade below, where the layer is not drawn, so it never shows as a step (issue 646).
      const overPlanet = float(1).toVar()
      If(invR.greaterThan(0), () => {
        const above = thinLayerAboveNode(origin.y, altitude, invLayerApproach).toVar()
        If(above.greaterThan(0), () => {
          overPlanet.assign(mix(float(1), hermite(planetShareFrom(direction, relSq, b), 0, 1 / 0.06), above))
        })
      })
      // Seen from under the shell of a small planet, a sight line past the planet's edge meets the
      // layer on the far side. tilePlace lays the shell on the tile round the camera by angle, and
      // that map gathers to a point at the camera's antipode, where the streaks wrapped into
      // concentric rings over the jet's sunrise climb (issue 556). The layer lets go there: from
      // FAR_SIDE_FROM to FAR_SIDE_TO of the way round. From above, the far side is behind the planet.
      If(invR.greaterThan(0), () => {
        const radial = point.sub(centre)
        const cosRound = radial.y.mul(inverseSqrt(dot(radial, radial).max(1e-8)))
        overPlanet.mulAssign(hermite(cosRound, FAR_SIDE_COS_TO, 1 / (FAR_SIDE_COS_FROM - FAR_SIDE_COS_TO)))
      })
      const alpha = float(1).sub(exp(tau.div(across.max(0.3)).negate())).mul(seen).mul(hermite(across, 0.04, 1 / 0.18)).mul(overPlanet).min(THIN_LAYER_CAP)
        // Flying near the layer it fades smoothly, the same climbing and descending (issue 646), and the owner's visibility scales it.
        .mul(thinLayerNearNode(origin.y, altitude, invLayerApproach)).toVar()
      // The owner's visibility (issue 646): below 1 fades, above 1 thickens the layer, never brightens it past its own light.
      alpha.assign(cloudOpacityNode(alpha, seenFrom))
      // Skip Henyey-Greenstein scattering, 2x exp(), ambient, and haze mix on zero-alpha limb/space pixels.
      If(alpha.greaterThan(0.0005), () => {
        // The light of the layer's own place (sky.orbitalTerminator); off, the camera's as it was.
        const sunHere = float(0).toVar()
        If(terminatorOn, () => { sunHere.assign(drawnSunHeight(point.sub(centre).normalize())) })
        const here = placeLight(sunHere, sunlight, lightDir, fullNightMoon)
        const lightHere = here.sunlight.toVar()
        const direct = vec3(0).toVar()
        If(max(lightHere.r, max(lightHere.g, lightHere.b)).greaterThan(0.001), () => {
          const cos = dot(direction, here.toward).toVar()
          // Lit from behind, thick parts are dark and thin ones glow; lit from the front, thick parts are bright.
          const shade = mix(exp(tau.mul(-1.3)), float(1).sub(exp(tau.mul(-2))).mul(0.3).add(0.7), cos.mul(-0.5).add(0.5))
          direct.assign(lightHere.mul(shade).mul(directScale(cos)).mul(sunriseGlow))
        })
        const shellNight = select(terminatorOn, here.night, night)
        const ambient = zenith.mul(0.17).add(horizonShade.mul(0.1)).add(under.mul(0.07)).mul(fill).mul(here.ambient).add(starlight.mul(shellNight).mul(0.75))
        // The horizon's haze lies under the layer: none of it is in the way from above.
        const colour: N = mix(direct.add(ambient).mul(albedo), hazeColour, hazeMix.mul(invHermite(origin.y, altitude.mul(0.5), invHazeSpan)))
        out.assign(vec4(colour.mul(alpha), alpha))
        If(glacialDaylight.greaterThan(0.001), () => {
          const layer = field === cirrusField ? 'cirrus' : 'mid'
          out.assign(vec4(glacialFill(out.rgb, alpha, hazeColour, lightHere, shellNight, direction, float(1), layer), alpha))
        })
      })
    })
    return out
  })
  const midLayer = shellLayer(midField, midShell, midAmount, midDir, midSun, 1.25)
  const cirrusLayer = shellLayer(cirrusField, cirrusShell, cirrusAmount, cirrusDir, cirrusSun, 1.7)

  /**
   * Where in its first step a pixel's march starts: one of nine evenly spaced offsets, laid out
   * so that every 3x3 block of pixels holds each of the nine once. filterCloudVolume averages
   * exactly such a block, so every pixel ends up with the same nine offsets and none of the
   * pattern is left, which a random or interleaved-gradient offset cannot promise.
   */
  const marchOffset = (): N => {
    const cell = floor(screenCoordinate.xy).toVar()
    const third = (v: N): N => { const u = v.toVar(); return u.sub(floor(u.mul(1 / 3)).mul(3)) }
    const x = third(cell.x).toVar(), y = third(cell.y).toVar()
    return third(x.add(y)).mul(3).add(third(x.add(y.mul(2)))).add(0.5).mul(1 / 9)
  }

  // Shadow taps toward the light: where along the way, and how much of it each stands for.
  // Three taps gather toward the cloud: the near ones resolve the edge the eye sees, the far one the body
  // behind it. Each stands for the stretch up to half way to its neighbours (issue 433).
  const taps: readonly (readonly [number, number])[] = options.lightTaps >= 3 ? [[0.25, 0.575], [0.9, 0.975], [2.2, 1.45]] : [[0.6, 1.2], [2.1, 1.8]]

  const buildVolume = () => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(planetCover.greaterThan(0.001).and(density.greaterThan(0.001)), () => {
      if (inlineDeck) {
        If(inlineDeck.a.greaterThan(0), () => { out.assign(inlineDeck) })
        const hasHigh = midAmount.greaterThan(0.001).or(cirrusAmount.greaterThan(0.001))
        const minHighAlt = min(midAltitude, cirrusAltitude).toVar()
        // Camera below both shells and low deck already opaque (transmission <= 0.02): neither
        // shell can appear in front or behind, so skip depth/view/ray/sphere/haze work completely.
        const deckOpaqueBelow = inlineDeck.a.greaterThanEqual(0.98).and(origin.y.lessThanEqual(minHighAlt))
        If(hasHigh.and(deckOpaqueBelow.not()), () => {
          let viewLen: N
          let fallbackDir: N = null
          if (sharedView) {
            sharedView.ensureView()
            viewLen = sharedView.dist
          } else {
            const p = uv()
            const view = getViewPosition(p, depth.sample(p).level(float(0)).r, camera.projInv).toVar()
            const viewLenSq = dot(view, view).max(1e-10).toVar()
            const invViewLen = inverseSqrt(viewLenSq).toVar()
            viewLen = viewLenSq.mul(invViewLen)
            fallbackDir = view.mul(invViewLen).toVar()
          }
          const stop0 = min(viewLen, 10000).toVar()
          // Exact triangle-inequality upper bound: along any flat or curved ray of length stop <= stop0,
          // altitude <= origin.y + stop0. Foreground terrain/ocean/vehicles (~65-75% of screen) skip
          // camWorld*vec4, planet sphereHitsFrom, both shellHitFrom calls, and skyHazeDepth.
          If(origin.y.add(stop0).greaterThan(minHighAlt), () => {
            let direction: N
            if (sharedView) {
              sharedView.ensureRay()
              direction = sharedView.ray
            } else {
              direction = camera.camWorld.mul(vec4(fallbackDir, 0)).xyz.toVar()
            }
            const stop = stop0.toVar()
            const relSq = float(1).toVar(), b = float(0).toVar()
            If(invR.greaterThan(0), () => {
              const relY = origin.y.add(radius).toVar()
              const rSq = relY.mul(relY).toVar()
              const bVal = relY.mul(direction.y).toVar()
              relSq.assign(rSq); b.assign(bVal)
              If(direction.y.lessThan(0), () => {
                const planet = sphereHitsFrom(bVal, rSq, radius).toVar()
                If(planet.y.greaterThanEqual(planet.x).and(planet.x.greaterThan(0)), () => { stop.assign(min(stop0, planet.x)) })
              })
            })
            const maxReachY = origin.y.add(stop).toVar()
            const midSeen = float(0).toVar(), cirrusSeen = float(0).toVar()
            const tMid = float(-1).toVar()
            If(midAmount.greaterThan(0.001).and(maxReachY.greaterThan(midAltitude)), () => {
              tMid.assign(shellHitFrom(direction, midAltitude, relSq, b))
              midSeen.assign(hermite(tMid, HIGH_LAYER_NEAR, 1 / HIGH_LAYER_FADE))
            })
            const tCirrus = float(-1).toVar()
            If(cirrusAmount.greaterThan(0.001).and(maxReachY.greaterThan(cirrusAltitude)), () => {
              tCirrus.assign(shellHitFrom(direction, cirrusAltitude, relSq, b))
              cirrusSeen.assign(hermite(tCirrus, HIGH_LAYER_NEAR, 1 / HIGH_LAYER_FADE))
            })
            const midHits = tMid.greaterThan(0).and(tMid.lessThan(stop)).toVar()
            const cirrusHits = tCirrus.greaterThan(0).and(tCirrus.lessThan(stop)).toVar()
            // Only compute sky haze and composite stages when at least one thin shell intersects the ray.
            If(midHits.or(cirrusHits), () => {
              const air = source.clouds.haze
              const band = invHermite(direction.y, SKY_HAZE_TOP * 0.35, 1 / (SKY_HAZE_TOP * 0.65)).toVar()
              const hasHaze = air ? band.greaterThan(0.001).and(air.strength.greaterThan(0)) : band.greaterThan(0.001)
              const hazeColour = vec3(horizon).toVar()
              const farHaze = float(0).toVar()
              if (air) {
                If(hasHaze, () => {
                  const col = skyHazeDepth(direction, air).mul(air.strength).toVar()
                  hazeColour.assign(hazeTinted(hazeDirectionalColour(direction, air), air.tint, air.tintAmount, air.tintNorm))
                  farHaze.assign(skyHazeAmount(col, float(1)).mul(band))
                })
              }
              const transmission = float(1).toVar(), radiance = vec3(0).toVar()
              const behind = (layer: N) => {
                const l = layer.toVar()
                radiance.addAssign(l.rgb.mul(transmission))
                transmission.mulAssign(float(1).sub(l.a))
              }
              Loop({ start: 0, end: 3, type: 'int', condition: '<', name: 'stage' } as never, ({ stage }: N) => {
                If(stage.equal(1), () => {
                  behind(vec4(inlineDeck.rgb.mul(cloudOpacityNode(inlineDeck.a, seenFrom).div(inlineDeck.a.max(1e-5))), cloudOpacityNode(inlineDeck.a, seenFrom)))
                }).Else(() => {
                  const isFront = stage.equal(0).toVar()
                  If(isFront.or(transmission.greaterThan(0.02)), () => {
                    Loop({ start: 0, end: 2, type: 'int', condition: '<', name: 'si' } as never, ({ si }: N) => {
                      const wantMid = isFront.and(si.equal(1)).or(isFront.not().and(si.equal(0)))
                      If(wantMid, () => {
                        const side = isFront.and(origin.y.greaterThan(midAltitude)).or(isFront.not().and(origin.y.lessThanEqual(midAltitude)))
                        If(midHits.and(side), () => { behind(midLayer(direction, tMid, midSeen, relSq, b, hazeColour, farHaze)) })
                      }).Else(() => {
                        const side = isFront.and(origin.y.greaterThan(cirrusAltitude)).or(isFront.not().and(origin.y.lessThanEqual(cirrusAltitude)))
                        If(cirrusHits.and(side), () => { behind(cirrusLayer(direction, tCirrus, cirrusSeen, relSq, b, hazeColour, farHaze)) })
                      })
                    })
                  })
                })
              })
              out.assign(vec4(radiance, float(1).sub(transmission)))
            })
          })
        })
        return
      }
      const view = surfaceView ?? getViewPosition(uv(),
        depth.sample(cloudDepthUV(uv(), screenSize, depth, smoothing)).level(float(0)).r, camera.projInv).toVar()
      const viewLenSq = dot(view, view).max(1e-10).toVar()
      const invViewLen = inverseSqrt(viewLenSq).toVar()
      const viewLen = viewLenSq.mul(invViewLen)
      // camera.camWorld is an orthonormal rigid transform, so rotating a unit vector preserves unit length.
      const direction = camera.camWorld.mul(vec4(view.mul(invViewLen), 0)).xyz.toVar()
      const stop0 = min(viewLen, 10000).toVar()
      const stop = stop0.toVar()
      const deckTop = deckLow.add(deckSpan).toVar()
      const orbitBlend = cloudOrbitBlend(origin.y, deckTop, invR).toVar()
      const deckStop = cloudDeckRayLimit(viewLen, origin.y, deckTop, invR).toVar()
      const deckVisibility = float(seenFrom).toVar()
      const relSq = float(1).toVar(), b = float(0).toVar()
      If(invR.greaterThan(0), () => {
        const relY = origin.y.add(radius).toVar()
        const rSq = relY.mul(relY).toVar()
        const bVal = relY.mul(direction.y).toVar()
        relSq.assign(rSq); b.assign(bVal)
        // Compute planet body occlusion once (only downward rays can hit the planet) and reuse across shells.
        If(direction.y.lessThan(0), () => {
          const planet = sphereHitsFrom(bVal, rSq, radius).toVar()
          If(planet.y.greaterThanEqual(planet.x).and(planet.x.greaterThan(0)), () => {
            stop.assign(min(stop0, planet.x))
            deckStop.assign(min(deckStop, planet.x))
          })
          If(orbitBlend.greaterThan(0), () => {
            deckVisibility.mulAssign(cloudLimbVisibility(orbitBlend, relY.mul(invR), length(direction.xz), limbRing))
          })
        })
      })
      const start = float(0).toVar(), end = float(0).toVar()
      // Exact triangle-inequality altitude upper bound: along any flat or curved-planet ray of
      // length `stop`, altitude <= origin.y + stop. Foreground terrain/vehicle/ocean pixels (~65-70%
      // of screen) with origin.y + stop <= layer altitude skip sphereHitsFrom and shellHitFrom.
      const maxReachY = origin.y.add(stop).toVar()
      // A stretch of clear air inside the march's range that the steps skip: where it starts, how long it is.
      const gapStart = float(1e9).toVar(), gap = float(0).toVar()
      if (!inlineDeck) If(cover.greaterThan(0.001).and(deckDensity.greaterThan(0.001)).and(deckVisibility.greaterThan(0)).and(origin.y.add(deckStop).greaterThan(deckLow)), () => {
        If(invR.greaterThan(0), () => {
          const outer = sphereHitsFrom(b, relSq, radius.add(deckTop)).toVar()
          const s0 = max(0, outer.x).toVar()
          const e0 = min(deckStop, outer.y).toVar()
          start.assign(s0); end.assign(e0)
          // Starting below the layer: skip the empty distance to its inner boundary.
          If(origin.y.lessThan(deckLow), () => {
            start.assign(max(s0, sphereHitsFrom(b, relSq, radius.add(deckLow)).y))
          })
          // From above the deck's base a sight line that dips under the deck crosses clear air
          // there. No step is spent on it: the march ends at the base, or, where the line comes
          // up through the deck again beyond the planet's curve, skips to that far crossing.
          If(origin.y.greaterThanEqual(deckLow), () => {
            const inner = sphereHitsFrom(b, relSq, radius.add(deckLow)).toVar()
            If(inner.y.greaterThanEqual(inner.x).and(inner.x.greaterThan(s0)).and(inner.x.lessThan(e0)), () => {
              If(e0.greaterThan(inner.y), () => { gapStart.assign(inner.x); gap.assign(inner.y.sub(inner.x)) })
                .Else(() => { end.assign(inner.x) })
            })
          })
        }).Else(() => {
          If(abs(direction.y).greaterThan(1e-5), () => {
            const invDirY = float(1).div(direction.y).toVar()
            const a = deckLow.sub(origin.y).mul(invDirY).toVar()
            const bHit = deckLow.add(deckSpan).sub(origin.y).mul(invDirY).toVar()
            start.assign(max(0, min(a, bHit))); end.assign(min(deckStop, max(a, bHit)))
          }).Else(() => {
            If(origin.y.greaterThanEqual(deckLow).and(origin.y.lessThanEqual(deckLow.add(deckSpan))), () => { end.assign(deckStop) })
          })
        })
      })

      // Check thin-shell intersections up front so foreground terrain/sea/vehicle pixels that
      // never reach any cloud layer skip skyHazeDepth, hazeDirectionalColour, and hazeTinted.
      // A thin layer fades by how near its sheet is along the sight line, not by the camera's height. It was
      // cut out whole as the camera climbed toward it and brought back whole once above, so climbing through
      // the mid layer or the cirrus the layer vanished from the entire sky and popped back (issue 433's
      // follow-up, with issue 438). Now only the part of the sheet within reach of the lens thins away.
      const omitHighLayers = Boolean(options.skipHighLayers) && !inlineDeck
      const midSeen = omitHighLayers ? float(0) : float(0).toVar()
      const cirrusSeen = omitHighLayers ? float(0) : float(0).toVar()
      const tMid = omitHighLayers ? float(-1) : float(-1).toVar()
      const tCirrus = omitHighLayers ? float(-1) : float(-1).toVar()
      if (!omitHighLayers) {
        If(midAmount.greaterThan(0.001).and(maxReachY.greaterThan(midAltitude)), () => {
          tMid.assign(shellHitFrom(direction, midAltitude, relSq, b))
          midSeen.assign(hermite(tMid, HIGH_LAYER_NEAR, 1 / HIGH_LAYER_FADE))
        })
        If(cirrusAmount.greaterThan(0.001).and(maxReachY.greaterThan(cirrusAltitude)), () => {
          tCirrus.assign(shellHitFrom(direction, cirrusAltitude, relSq, b))
          cirrusSeen.assign(hermite(tCirrus, HIGH_LAYER_NEAR, 1 / HIGH_LAYER_FADE))
        })
      }
      const deckHits = inlineDeck ? inlineDeck.a.greaterThan(0) : end.greaterThan(start).toVar()
      const midHits = omitHighLayers ? null : tMid.greaterThan(0).and(tMid.lessThan(stop)).toVar()
      const cirrusHits = omitHighLayers ? null : tCirrus.greaterThan(0).and(tCirrus.lessThan(stop)).toVar()

      If(omitHighLayers ? deckHits : deckHits.or(midHits!).or(cirrusHits!), () => {
        // The horizon's haze, which every layer fades into as the sky does.
        const air = source.clouds.haze
        const band = invHermite(direction.y, SKY_HAZE_TOP * 0.35, 1 / (SKY_HAZE_TOP * 0.65)).toVar()
        const hasHaze = air ? band.greaterThan(0.001).and(air.strength.greaterThan(0)) : band.greaterThan(0.001)
        const hazeColour = vec3(horizon).toVar()
        const column = float(0).toVar()
        const farHaze = float(0).toVar()
        if (air) {
          If(hasHaze, () => {
            const col = skyHazeDepth(direction, air).mul(air.strength).toVar()
            hazeColour.assign(hazeTinted(hazeDirectionalColour(direction, air), air.tint, air.tintAmount, air.tintNorm))
            column.assign(col)
            farHaze.assign(skyHazeAmount(col, float(1)).mul(band))
          })
        }

        // Layers between the eye and the deck, nearest first: from above the cirrus, both shells.
        const transmission = float(1).toVar(), radiance = vec3(0).toVar()
        const behind = (layer: N) => {
          const l = layer.toVar()
          radiance.addAssign(l.rgb.mul(transmission))
          transmission.mulAssign(float(1).sub(l.a))
        }
        const runDeck = () => {
        if (inlineDeck) behind(vec4(inlineDeck.rgb.mul(cloudOpacityNode(inlineDeck.a, seenFrom).div(inlineDeck.a.max(1e-5))), cloudOpacityNode(inlineDeck.a, seenFrom)))
        else If(deckHits, () => {
          const frontRadiance = radiance.toVar()
          const frontTransmission = transmission.toVar()
          const marchLen = end.sub(start).sub(gap).toVar()
          const stride = options.adaptive ? cloudMarchStride(marchLen, thickness, invMarchStepsU).toVar() : invMarchStepsU
          const step = marchLen.mul(stride).toVar()
          const jitter = select(temporalJitterU.greaterThan(0.5), cloudMarchJitter(), marchOffset())
          // The light of the place the ray enters the deck (sky.orbitalTerminator); off, the camera's as it was.
          const sunDeck = float(0).toVar()
          // At the middle of the sight line's stretch through the deck, not where it enters: from the night
          // side looking at the lit limb the entry is tens of degrees back toward the camera's own night, and
          // the cloud over the glowing horizon was lit as night (issue 434). Lifted as the low deck's light is.
          If(terminatorOn, () => { sunDeck.assign(drawnSunHeight(origin.add(direction.mul(start.add(end).mul(0.5))).sub(centre).normalize()).add(SUN_LIFT.low)) })
          const deck = placeLight(sunDeck, lowSun, lowDir, fullNightMoon)
          // Look 2 strengthens sunlight for its multiple scattering octaves. Moonlight
          // already has its cloud scattering share and needs no daytime boost.
          const deckSun = atlasLook
            ? deck.sunlight.mul(mix(float(1), float(1 / SUN_GAIN), select(terminatorOn, deck.night, night))).toVar()
            : deck.sunlight.toVar()
          const deckDir = deck.toward.toVar()
          const cos = dot(direction, deckDir).toVar()
          const backlit = smoothstep(0.45, 0.94, cos).toVar()
          // Light scattered once keeps its direction: the forward lobe and the silver lining
          // reach the eye only through thin cloud (Beer's law alone). Light scattered many times
          // has lost its direction and comes out of deep cloud too: the backward lobe and the
          // even floor take the deep share and the powder term.
          // Toward the sun the powder term would dull the silver lining: take it looking away.
          const powderShare = powder.mul(invHermite(cos, -0.3, 1)).toVar()
          // A low sun's light crosses the deck at a slant: the shadow samples reach further.
          // The step is cached per frame for the camera's own light; a place far round the planet has its own slant.
          // (Capped: a grazing light behind the cloud reached so far that every backlit cloud went black.)
          const lightStep = select(terminatorOn, min(thickness.mul(0.25).div(abs(deckDir.y).max(0.35)), thickness.mul(0.45)), lightStepUniform).toVar()
          const lightVec = deckDir.mul(lightStep).toVar()
          const lightTapVecs = taps.map(([at, share]) => [lightVec.mul(at).toVar(), share] as const)
          const lightK = select(terminatorOn, lightStep.mul(SUN_EXTINCTION), lightKUniform).toVar()
          const lightKMarch = atlasLook ? lightK.mul(SHADOW_GAIN).toVar() : lightK
          // The night's share of the sky's light is the place's own night, not the camera's: a cloud over
          // the lit limb takes the day's share while the camera stands in the dark (issue 434).
          const deckNight = select(terminatorOn, deck.night, night).toVar()
          const ambientBoost = fillBase.mul(mix(float(1), nightShare, deckNight)).mul(deck.ambient).toVar()
          const starTerm = starlight.mul(deckNight).toVar()
          const zenithTerm = zenith.mul(atlasLook ? 0.18 * FILL_GAIN : 0.18).mul(ambientBoost).toVar()
          const horizonTerm = horizonShade.mul(atlasLook ? 0.1 * FILL_GAIN : 0.1).mul(ambientBoost).toVar()
          const underTerm: N = !atlasLook ? under.mul(0.14).mul(ambientBoost).toVar() : null
          const lowSunForward: N = !atlasLook
            ? deckSun.mul(sunriseGlow).mul(min(PHASE_CAP, hgNode(cos, PHASE_FORWARD).mul(1 - PHASE_BACK_SHARE)).mul(0.09).add(min(SILVER_CAP, hgNode(cos, PHASE_SILVER)).mul(silver).mul(0.004))).toVar()
            : null
          const lowSunDiffuse: N = !atlasLook
            ? deckSun.mul(hgNode(cos, PHASE_BACK).mul(PHASE_BACK_SHARE * 0.09).add(0.05)).toVar()
            : null
          // Look 2: the later octaves' phases, each lobe MS_ECCENTRICITY times as narrow as the
          // one before and so more even; their shares are a uniform (post.cloudMultiScatter).
          const octavePhaseNode = (spread: number): N => min(PHASE_CAP, hgNode(cos, PHASE_FORWARD * spread).mul(1 - PHASE_BACK_SHARE).add(hgNode(cos, PHASE_BACK * spread).mul(PHASE_BACK_SHARE))).mul(0.09 * SUN_GAIN)
          const lowSunOctave1: N = atlasLook ? deckSun.mul(sunriseGlow).mul(octavePhaseNode(MS_ECCENTRICITY)).mul(octave).toVar() : null
          const lowSunOctave2: N = atlasLook ? deckSun.mul(sunriseGlow).mul(octavePhaseNode(MS_ECCENTRICITY * MS_ECCENTRICITY)).mul(octave).mul(octave).toVar() : null
          const lowSunFloor: N = atlasLook ? deckSun.mul(0.03 * SUN_GAIN).toVar() : null
          const lowSunSingle: N = atlasLook ? deckSun.mul(sunriseGlow).mul(min(PHASE_CAP, hgNode(cos, PHASE_FORWARD).mul(1 - PHASE_BACK_SHARE).add(hgNode(cos, PHASE_BACK).mul(PHASE_BACK_SHARE))).mul(0.09 * SUN_GAIN).add(min(SILVER_CAP, hgNode(cos, PHASE_SILVER)).mul(silver).mul(0.004))).toVar() : null
          const underTerm2: N = atlasLook ? under2.mul(0.2).mul(ambientBoost).toVar() : null
          const bleed: N = atlasLook ? deckSun.mul(BASE_BLEED * SUN_GAIN).toVar() : null
          const hasPowder = powderShare.greaterThan(0.001).toVar()
          const invEnd = float(1).div(end.max(1)).toVar()
          // Steps longer than the cloud's finest detail (about 30 m) soften its edge to match.
          const stepBlur = clamp(step.sub(30).mul(1 / 400), 0, 0.2).toVar()
          // Height of one march pixel at unit distance. screenSize follows the
          // actual cloud target, including resizes and fractional render scales.
          const pixelAngle = camera.projInv.element(1).y.mul(2).div(screenSize.y).toVar()
          // The horizon's haze lies under the deck: none of it is in the way from above.
          const underDeck = invHermite(origin.y, base, invThickness)
          const deckHazeWeight = band.mul(underDeck).toVar()
          const hasDeckHaze = (air ? deckHazeWeight.greaterThan(0.001).and(air.strength.greaterThan(0)) : deckHazeWeight.greaterThan(0.001)).toVar()
          const hasLowSun = max(deckSun.r, max(deckSun.g, deckSun.b)).greaterThan(0.001).toVar()
          // Steps gather toward the camera when the deck starts close to it (inside a cloud, or about to be):
          // the first are a third as long, so the cloud round the lens is a volume and not a few coarse slabs
          // (issue 433). Adaptive rays also refine entry into a distant deck.
          const nearGather = hermite(start, 0, 1 / 150).oneMinus().mul(0.55)
          const gather = (options.adaptive ? max(nearGather, 0.25) : nearGather).toVar()
          const stepIndex = float(0).toVar()
          const along = start.toVar()
          Loop({ start: 0, end: marchStepsU, type: 'int', condition: '<', name: 'marchStep' } as never, () => {
            // What is left to see through is under a fiftieth: nothing behind shows.
            If(transmission.lessThan(0.02), () => { Break() })
            let stepHere: N
            if (options.adaptive) {
              const lo = stepIndex.mul(stride).toVar()
              If(lo.greaterThanEqual(1), () => { Break() })
              const hi = min(1, lo.add(stride)).toVar()
              const a = cloudMarchFraction(lo, gather).toVar()
              const b = cloudMarchFraction(hi, gather).toVar()
              // Jitter the sample inside each interval. Extinction uses its
              // exact width, including the last partial interval.
              along.assign(start.add(marchLen.mul(mix(a, b, jitter))))
              stepHere = marchLen.mul(b.sub(a)).toVar()
            } else {
              const u = stepIndex.add(jitter).mul(invMarchStepsU).toVar()
              along.assign(start.add(marchLen.mul(u.mul(float(1).sub(gather)).add(gather.mul(u).mul(u)))))
              stepHere = marchLen.mul(float(1).sub(gather).add(gather.mul(u).mul(2))).mul(invMarchStepsU).toVar()
            }
            stepIndex.addAssign(1)
            const distance = along.add(select(along.greaterThan(gapStart), gap, float(0))).toVar()
            const point = origin.add(direction.mul(distance)).toVar()
            // Fade erosion as the pixel grows across the fine wisps. The larger
            // of the two widths wins so grazing rays aren't softened twice.
            const across = clamp(distance.mul(pixelAngle).sub(4).mul(1 / 60), 0, 0.2).mul(footprint)
            const sample = sampleDensityFull(point, max(stepBlur, across)).toVar()
            const rho = sample.x
            If(rho.greaterThan(0.001), () => {
              const h = sample.y
              // Tops open to the zenith, bases to the horizon's glow and the ground.
              const lower = float(1).sub(h).toVar()
              // Look 2: a base under thin cloud is open to the ground's light and the horizon's;
              // under a thick body it takes less, so undersides are shaded but never flat.
              // Indirect starlight (#614) lifts dark-side cloud tops gently over bases (zero when sunlit).
              const starAdd = starTerm.mul(h.mul(0.55).add(0.45))
              const ambient = atlasLook
                ? zenithTerm.mul(h.mul(0.75).add(0.25)).add(horizonTerm.mul(h.mul(0.3).add(0.7))).add(underTerm2.mul(lower.mul(lower)).mul(float(1).sub(rho.min(1).mul(0.3)))).add(starAdd).toVar()
                : zenithTerm.mul(h.mul(0.7).add(0.3)).add(horizonTerm).add(underTerm.mul(lower.mul(lower))).add(starAdd)
              const directLight = vec3(0).toVar()
              // Skip shadow-march taps and beer/powder exp() when deck light is zero (dusk handover / dark night).
              If(hasLowSun, () => {
                // Evaluate coarse shadow-march taps through one Loop body so sampleDensityCoarse
                // is emitted once in WGSL instead of 2x-4x unrolled copies.
                const gathered = float(0).toVar()
                if (lightTapVecs.length >= 3) {
                  // Deep in the cloud, where little of this step reaches the eye, the far tap is left out;
                  // in the thinnest wisp one tap stands for all three. Each time the rest is scaled to the whole.
                  const [[v0, s0], [v1, s1], [v2, s2]] = lightTapVecs
                  const thin = rho.lessThan(0.015).toVar()
                  const deep = transmission.lessThanEqual(0.25).toVar()
                  const tapCount = select(thin, int(1), select(deep, int(2), int(3))).toVar()
                  Loop({ start: 0, end: tapCount, type: 'int', condition: '<', name: 'ti' } as never, ({ ti }: N) => {
                    const off = select(thin, v1, select(ti.equal(0), v0, select(ti.equal(1), v1, v2)))
                    const share = select(thin, float(s0 + s1 + s2), select(ti.equal(0), float(s0), select(ti.equal(1), float(s1), float(s2))))
                    gathered.addAssign(sampleDensityCoarse(point.add(off), float(0)).x.mul(share))
                  })
                  If(thin.not().and(deep), () => { gathered.mulAssign((s0 + s1 + s2) / (s0 + s1)) })
                } else if (lightTapVecs.length === 2) {
                  // Mirror the 3-tap early-out on 2-tap mobile/high profiles: thin wisps and deep
                  // opaque cloud interiors reuse the near shadow tap scaled to the full span.
                  const [[v0, s0], [v1, s1]] = lightTapVecs
                  const both = rho.greaterThanEqual(0.015).and(transmission.greaterThan(0.25)).toVar()
                  const tapCount = select(both, int(2), int(1)).toVar()
                  Loop({ start: 0, end: tapCount, type: 'int', condition: '<', name: 'ti' } as never, ({ ti }: N) => {
                    const off = select(ti.equal(0), v0, v1)
                    const share = select(both, select(ti.equal(0), float(s0), float(s1)), float(s0 + s1))
                    gathered.addAssign(sampleDensityCoarse(point.add(off), float(0)).x.mul(share))
                  })
                } else if (lightTapVecs.length === 1) {
                  const [[v0, s0]] = lightTapVecs
                  gathered.assign(sampleDensityCoarse(point.add(v0), float(0)).x.mul(s0))
                }
                const depthToSun = gathered
                const tau = depthToSun.mul(lightKMarch).toVar()
                if (atlasLook) {
                  const litStep = cloudAtlasDirectNode(
                    tau, rho, lower, powderShare, hasPowder, backlit,
                    lowSunSingle, lowSunOctave1, lowSunOctave2, lowSunFloor, bleed,
                  ).toVar()
                  ambient.mulAssign(litStep.w)
                  directLight.assign(litStep.xyz)
                } else {
                  // Look 1, as it was, plus backlit thick-core occlusion (#699).
                  const expNegTau = float(1).toVar()
                  const beer = float(Math.max(1, DEEP_SHARE)).toVar()
                  // Sunlit cloud tops/edges with zero shadow depth skip exp() and 2x sqrt().
                  If(tau.greaterThan(0.0001), () => {
                    const e = exp(tau.negate()).toVar()
                    expNegTau.assign(select(backlit.greaterThan(0.001), e.mul(exp(tau.mul(backlit).mul(-2.6))), e))
                    // DEEP_REACH = 0.25 -> exp(-0.25 * tau) === sqrt(sqrt(exp(-tau))) (saves 1 exp per lit step).
                    const deepExp = DEEP_REACH === 0.25 ? sqrt(sqrt(e)) : exp(tau.mul(-DEEP_REACH))
                    beer.assign(max(e, deepExp.mul(DEEP_SHARE)))
                  })
                  const energy = beer.toVar()
                  If(hasPowder, () => {
                    const sugar = float(1).sub(exp(tau.add(rho.mul(0.5)).mul(-2)))
                    energy.assign(beer.mul(float(1).add(sugar.mul(1.7).sub(1).mul(powderShare))))
                  })
                  If(backlit.greaterThan(0.001), () => {
                    const coreOcc = smoothstep(0.25, 1.3, tau).mul(backlit)
                    energy.mulAssign(float(1).sub(coreOcc.mul(0.78)))
                  })
                  directLight.assign(lowSunForward.mul(expNegTau).add(lowSunDiffuse.mul(energy)))
                }
              })
              const illumination = ambient.add(directLight).mul(albedo).toVar()
              const alpha = float(1).sub(exp(rho.mul(stepHere).mul(-EXTINCTION))).toVar()
              const shaded = illumination.toVar()
              if (air) {
                If(hasDeckHaze, () => {
                  const haze = skyHazeAmount(column, distance.mul(invEnd)).mul(deckHazeWeight)
                  shaded.assign(mix(illumination, hazeColour, haze))
                })
              }
              radiance.addAssign(shaded.mul(alpha).mul(transmission))
              transmission.mulAssign(float(1).sub(alpha))
            })
          })
          // Close the early-out floor (< 0.02) smoothly to 0 so thick cumulus cores reach true
          // opacity 1.0 instead of permanently leaking ~2% of background sun/sky radiance (#699).
          const deckTauRaw = transmission.div(frontTransmission.max(1e-6)).clamp(0, 1).toVar()
          If(deckTauRaw.lessThan(0.045), () => {
            transmission.assign(frontTransmission.mul(deckTauRaw.mul(smoothstep(0.018, 0.045, deckTauRaw))))
          })
          // Shade optically thick backlit cumulus bellies directly in front of the sun so overhead
          // cumulus bodies (cloud.a >= 0.30..0.65) do not blow out into pure-white lightbulbs while
          // thin edges keep bright silver linings and side/front-lit clouds stay untouched (#699).
          If(backlit.greaterThan(0.001), () => {
            const deckAlpha = float(1).sub(transmission.div(frontTransmission.max(1e-6)).clamp(0, 1))
            const bellyShade = smoothstep(0.26, 0.62, deckAlpha).mul(backlit)
            radiance.assign(frontRadiance.add(radiance.sub(frontRadiance).mul(float(1).sub(bellyShade.mul(0.55)))))
          })
          If(glacialDaylight.greaterThan(0.001).and(frontTransmission.greaterThan(0.001)), () => {
            const deckAlpha = float(1).sub(transmission.div(frontTransmission).clamp(0, 1)).toVar()
            const deckLight = radiance.sub(frontRadiance).toVar()
            // The marcher stored the deck after any thinner layers already in front of it.
            const filled = glacialFill(deckLight, deckAlpha, hazeColour, deckSun, deckNight, direction, frontTransmission, 'deck')
            radiance.assign(frontRadiance.add(filled))
          })
          // Apply the limb weight to the deck's premultiplied contribution, including transmission.
          // The thin layers already composited in front of it keep their own opacity and light.
          If(deckVisibility.lessThan(1), () => {
            radiance.assign(mix(frontRadiance, radiance, deckVisibility))
            transmission.assign(mix(frontTransmission, transmission, deckVisibility))
          }).ElseIf(deckVisibility.greaterThan(1), () => {
            // Above 1 (the owner's visibility, issue 646) the deck is thicker, not brighter: its own transmission
            // tau becomes tau^k, and its light grows with its opacity, (1 - tau^k) / (1 - tau), so each part of
            // the cloud keeps its colour and lit cloud never passes its own brightness.
            const tau = transmission.div(frontTransmission.max(1e-6)).clamp(0, 1).toVar()
            const tauK = select(tau.greaterThan(1e-5), pow(tau.max(1e-6), deckVisibility), float(0)).toVar()
            const gain = float(1).sub(tauK).div(float(1).sub(tau).max(1e-4)).min(deckVisibility)
            radiance.assign(frontRadiance.add(radiance.sub(frontRadiance).mul(gain)))
            transmission.assign(frontTransmission.mul(tauK))
          })
        })
        }

        if (omitHighLayers) {
          // High layers are composited at full resolution in PostChain (cloudHighRes): skip emitting
          // midLayer, cirrusLayer, and the 3-stage shell loop (~20 KB dead WGSL + 2x placeLight).
          runDeck()
        } else {
          // Stage 0: shells in front of the deck (cirrus then mid when camera is above).
          // Stage 1: volumetric low deck march (emitted once in WGSL).
          // Stage 2: shells behind the deck (mid then cirrus when camera is below, if transmission > 0.02).
          const hasShells = midHits!.or(cirrusHits!).toVar()
          Loop({ start: 0, end: 3, type: 'int', condition: '<', name: 'stage' } as never, ({ stage }: N) => {
            If(stage.equal(1), () => {
              runDeck()
            }).Else(() => {
              const isFront = stage.equal(0).toVar()
              If(hasShells.and(isFront.or(transmission.greaterThan(0.02))), () => {
                Loop({ start: 0, end: 2, type: 'int', condition: '<', name: 'si' } as never, ({ si }: N) => {
                  const wantMid = isFront.and(si.equal(1)).or(isFront.not().and(si.equal(0)))
                  If(wantMid, () => {
                    const side = isFront.and(origin.y.greaterThan(midAltitude)).or(isFront.not().and(origin.y.lessThanEqual(midAltitude)))
                    If(midHits!.and(side), () => { behind(midLayer(direction, tMid, midSeen, relSq, b, hazeColour, farHaze)) })
                  }).Else(() => {
                    const side = isFront.and(origin.y.greaterThan(cirrusAltitude)).or(isFront.not().and(origin.y.lessThanEqual(cirrusAltitude)))
                    If(cirrusHits!.and(side), () => { behind(cirrusLayer(direction, tCirrus, cirrusSeen, relSq, b, hazeColour, farHaze)) })
                  })
                })
              })
            })
          })
        }
        // The deck and both shells now form one column. Scale their premultiplied
        // light and opacity together so thin clouds still transmit the aurora.
        out.assign(vec4(radiance, float(1).sub(transmission)))
      })
    })
    return out
  }
  if (inlineDeck) return sharedView ? buildVolume() : Fn(buildVolume)()
  if (surfaceView) return Fn(buildVolume)()
  const target = rtt(Fn(buildVolume)(), null, null, { depthBuffer: false }).setResolutionScale(options.scale)
  target.renderTarget!.texture.name = 'Cloud radiance and opacity'
  return target
}

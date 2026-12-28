/**
 * The volumetric cloud deck and sunlit scattering (issues #327, #384, #800; `post.cloudLook`).
 *
 * True procedural 3D raymarched volumetric clouds across all altitudes (from ground valleys
 * through Jet flight, cloud tops, and orbit). Multi-altitude variety comes from the 3D weather
 * map and per-column vertical spread (low moist sheets, buoyant fair-weather cumulus, and tall
 * anvil towers in `cloudColumns.ts`) marching in one coherent 3D volume with unified wind drift
 * and real 3D parallax. Zero-thickness 2D mid/cirrus spherical shells and `SIERRA_FILAMENTS`
 * overrides were retired in #800 because single-shell 2D ribbons stretched into warped fans at
 * altitude on curved worlds and drifted out of sync with the 3D volume.
 *
 * Light: a dual-lobe Henyey-Greenstein phase with a tight silver-lining lobe, Beer's law with
 * a deep share for light scattered many times and the powder term, the zenith sky on tops and
 * the horizon's glow and the lit ground on bases, and the sunlight the deck still sees after
 * sunset (`cloudLook.ts layerSunlight`).
 *
 * The march starts each pixel at one of nine offsets, laid out so that every 3x3 block of
 * pixels holds all nine. `filterCloudVolume` averages exactly such a block, depth aware, at the
 * volume's own low resolution, so every pixel gets the same nine offsets; a second, lighter
 * pass takes out what is left where cloud changes from pixel to pixel. No pattern remains.
 *
 * Look 2 (issue #384) draws the volumetric deck from baked noise instead of a hashed lattice: a 3D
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
import { cloudMarchJitter } from './cloudTemporal'
import { cloudDeckRayLimit, cloudLimbVisibility, cloudOrbitBlend, cloudPlanetRayLimitNode, cloudVisibilityNode } from './cloudOrbit'
import { marchSetting } from './cloudHandover'
import { curveFactor } from '../../world/curve'
import { SKY_HAZE_TOP, hazeDirectionalColour, hazeTinted, skyHazeAmount, skyHazeDepth } from '../../world/weather/haze'
import { drawnSunHeight, placeLight, terminatorOn } from '../../world/sky/terminatorNodes'
import { aerialLive, evalAerialInScope } from '../../world/sky/aerialPerspective'
import { ATMO_DEEP_COLUMN, atmoLive } from '../../world/sky/planetaryAtmo'
import { nightClouds } from '../../world/weather/params'
import { neutralWeatherTexture } from '../../world/weather/weatherMap'
import { sharedTurn } from '../../world/weather/weatherStateNodes'
import { MIRE_SPORE_VEIL, mireSporeVeilActive } from '../../world/weather/mireSporeVeil'
import type { CloudInputs } from '../../world/Environment'
import type { SunSource } from './PostChain'
import { cloudAtlas } from './cloudAtlas'
import { enableF16, fastPeriodicNoise3, useShaderF16 } from '../../core/shaderF16'
import {
  BASE_DIP, BASE_LIFT, OROGRAPHIC_DIP, SHEET_FLATTEN, SHELF_FROM, SHELF_SPAN, TOWER_RISE, TOWER_STRETCH, WEATHER_WARP, WIND_LEAN, columnExtremes, deckSlab, warpTiles, widenSlab,
} from './cloudColumns'
import {
  ATLAS_CELLS_PER_TILE, COVER_FILL, COVER_MOST, DEEP_REACH, DEEP_SHARE, KIND_TOP, liftScale, MOIST_TOP, MS_ATTENUATION, MS_ECCENTRICITY, PHASE_BACK, PHASE_BACK_SHARE, PHASE_CAP, PHASE_FORWARD, PHASE_SILVER, SIERRA_CLOUD_FILL, SILVER_CAP, SUN_LIFT, nightAmbientShare, deckThickness, layerLightShares, layerSunlight, octaveShare, strataAltitudes, strataFor, cloudNightScattering, cloudPalette, cloudStarlightFill, cloudStarlightViewShare, cloudZenith, fullNightMoonShare, sunriseGlowGain, type CloudPalette,
} from './cloudLook'
import { SKY_SUN_FROM, SKY_SUN_INV_SPAN, cloudGroundLight, skySunCurve } from './cloudSun'
import {
  postCloudAir, postCloudBase, postCloudBaseSpread, postCloudBillow, postCloudBreakup, postCloudCirrusHeight, postCloudDepth, postCloudDetail, postCloudDetailFootprint, postCloudFill, postCloudUpsample,
  postCloudFogBridge, postCloudFromGround, postCloudFromSpace, postCloudGround, postCloudLimbRing, postCloudMidHeight, postCloudMultiScatter, postCloudPowder, postCloudSilver, postCloudStarlight, postCloudSun, postCloudSunriseGlow, postCloudSunset, postCloudWeather, postClouds,
  postCloudBillowDomes, postCloudBillowLumps, postCloudBillowOutline, postCloudBody, postCloudBodySun, postCloudSelfShadow, postCloudSilverEdge, postCloudSoftEdge,
} from './params'
import {
  BASE_DARK, BLEED_LESS, CELL_FADE, CREASE_CUT, CREASE_FADE, CREASE_FROM, CREASE_TO, FILL_LESS, FOLD_FLAT, FOLD_FROM, FOLD_SKY, FOLD_SUN, FOLD_TO, FOLD_WEIGHTS, HEAD_GAIN,
  LOW_KEEPS, LOW_SUN_FROM, LOW_SUN_TO, NEAR_LEAST, NEAR_MOST, NEAR_TAP, KNOB_STEPS, OUTLINE_STEPS, SOFT_SLOPE, OVER_LESS, RIM_CAP, RIM_GAIN, RIM_PHASE, SHADE_SOFT, SOLID_FROM, SOLID_TO, STEP_FADE, SUN_TAPS,
  type Arithmetic, cloudShapeStep, solidShare,
} from './cloudRelief'
import { BILLOWS, BODY_LOW, BODY_SPAN, KNOBS, billowBlend, cloudBillows, knobMean, knobbed, knobsKept } from './cloudBillows'
import { DENSITY_FOOT, DENSITY_RISE, cloudBodyDensity } from './cloudMedium'

type N = any

/** cloudRelief.ts formulas over shader nodes. */
export const NODES: Arithmetic<N> = { of: v => float(v), add: (a, b) => a.add(b), sub: (a, b) => a.sub(b), mul: (a, b) => a.mul(b), clamp01: v => clamp(v, 0, 1) }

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
export const EXTINCTION = 0.04, SUN_EXTINCTION = 0.025

/** Detail tiles to a shape tile: wisps of 40 m and finer. */
const DETAIL_TILES = 4
/** Cover a tower's spreading top adds. The rest of look 2's cover numbers are in cloudLook.ts, shared with the shadows. */
export const ANVIL_COVER = 0.3
/** How far a thick body's base falls into shade: light scattered many times thins on its way down. */
export const BASE_SHADE = 0.65
export { CREASE_CUT }
/** What the kind's profile takes off a cloud toward its top. */
export const PROFILE_CUT = 0.45
/** Light a base takes from the sunlit cloud above it, as a share of the sun; and its ground bounce. */
export const BASE_BLEED = 0.03, GROUND_BOUNCE = 0.09
/**
 * Look 2's balance of sun to sky. Look 1 lights a cloud mostly by its fill, which is even, so a
 * cloud has little modelling. Here the sun does the work: the lit side is as bright as before,
 * the side turned from the sun falls to about half of it and takes the sky's colour.
 */
export const SUN_GAIN = 2.2, FILL_GAIN = 0.45
/** How much more a shadow tap darkens than in look 1: the bodies are rounder and shade themselves. */
export const SHADOW_GAIN = 2.5

/**
 * Hardware f16 Look 2 cloud multi-scattering direct-light + base-shade step for WebGPU devices
 * with `shader-f16`. Runs exp(), 2x sqrt(), powder sugar, and 3-octave vec3 lighting in native
 * f16 (2x ALU throughput, half register pressure) and returns vec4(directLight, ambientScale).
 */
export const cloudAtlasColumnF16 = wgslFn(`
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
  let liftAmt = wv.a * f16(weatherAmount);
  let rawShift = sp * ((cumulusShare - tower) * (1.0h - wv.b) * f16(${BASE_LIFT}) - sheet * (wv.b * 0.6h + 0.4h) * f16(${BASE_DIP}) - liftAmt * (wv.b * 0.65h + 0.35h) * f16(${OROGRAPHIC_DIP}));
  let shift = clamp(rawShift, -sp * f16(${BASE_DIP}), sp * f16(${BASE_LIFT}));
  let rise = sp * tower * f16(${TOWER_RISE});
  let hb = h - shift;
  let top = top0 + rise;
  if (hb <= 0.0h || hb >= top) { return vec4<f32>(-1.0, hIn, 0.0, f32(kind)); }
  let baseLocal = f16(coverBase) + wv.r * f16(coverScale) + wv.a * f16(liftScale);
  if (baseLocal + kind * f16(anvilScale) <= 0.004h) { return vec4<f32>(-1.0, hIn, 0.0, f32(kind)); }
  let w = hb / top;
  let t0 = clamp(hb * 12.5h, 0.0h, 1.0h);
  let t1 = clamp((w - 0.35h) * ${(1 / 0.65).toFixed(6)}h, 0.0h, 1.0h);
  let profile = (t0 * t0 * (3.0h - t0 * 2.0h)) * (1.0h - t1 * t1 * (3.0h - t1 * 2.0h));
  let ts = clamp((hb - rise - f16(${SHELF_FROM})) * ${(1 / SHELF_SPAN).toFixed(6)}h, 0.0h, 1.0h);
  let shelf = ts * ts * (3.0h - ts * 2.0h);
  let local = clamp(baseLocal + shelf * kind * f16(anvilScale), 0.0h, f16(${COVER_MOST}));
  if (profile * local <= 0.004h) { return vec4<f32>(-1.0, f32(w), f32(hb), f32(kind)); }
  let need = 1.0h - local * f16(${COVER_FILL}) + (1.0h - profile) * f16(${PROFILE_CUT}) - f16(blurHalf);
  if (need >= f16(${1 + CREASE_CUT * 0.5})) { return vec4<f32>(-1.0, f32(w), f32(hb), f32(kind)); }
  return vec4<f32>(f32(need), f32(w), f32(hb), f32(kind));
}
`)

export const cloudAtlasShapeF16 = wgslFn(`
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

export const cloudAtlasDirectF16 = wgslFn(`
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
  const smoothing = reduced ? uniform(0).onRenderUpdate(() => marchSetting(postCloudUpsample)) : null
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

/**
 * Issue 1053. The low deck stands above nearly all of this small planet's air, so most of a low sky's glow lies in front
 * of a cloud and no cloud can hide it. The march laid over the finished sky hid all of it, and pale cloud came out as
 * flat grey stains. `radiance` is the deck's light times its opacity `alpha`, `glow` the light of the air in front
 * of it. A cloud darker than that air is raised `share` of the way to it, by one factor for all three channels, so its
 * hue holds (#677). One as bright or brighter is not written at all.
 */
export function liftToAir(radiance: N, glow: N, alpha: N, share: N): void {
  const luma = vec3(0.2126, 0.7152, 0.0722)
  const own = dot(radiance, luma).toVar(), least = dot(glow, luma).mul(alpha).toVar()
  If(least.greaterThan(own), () => { radiance.mulAssign(max(mix(own, least, share).div(max(own, 1e-6)), 1)) })
}
/** CPU twin of liftToAir's factor, for tests. */
export function liftToAirCpu(own: number, glow: number, alpha: number, share: number): number {
  const least = glow * alpha
  return least > own ? Math.max((own + (least - own) * share) / Math.max(own, 1e-6), 1) : 1
}
/**
 * How much of its day the air in front of the deck has, from the deck's light at its place (terminatorNodes.placeLight):
 * all of it by day, none where that place is in full night. Not `ambient`, the deck's sky light over the camera's: with the
 * sun overhead the camera's is read straight up, into the sun's own glow, and the factor took 60 percent of the air's
 * light away (#1053). `from1` is 1 minus a value, so that a test reads the same choice in plain numbers.
 */
export const airPlace = <T>(deck: { ambient: T; night: T }, from1: (v: T) => T): T => from1(deck.night)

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
  options: { scale: number; steps: number; lightTaps: number; look?: number; skipHighLayers?: boolean; temporalJitter?: boolean; reduced?: boolean; adaptive?: boolean; shape?: number; softEdge?: boolean; airFloor?: boolean; skySun?: boolean; groundLight?: boolean },
  inlineDeck?: N,
  _sharedView?: CloudSharedView,
  surfaceView?: N,
): N {
  // Zero-thickness 2D mid/cirrus spherical shells are retired in the volumetric path (#800).
  // Return the reconstructed 3D volumetric deck directly when called as an inline composite pass.
  if (inlineDeck) return inlineDeck
  const marchSteps = options.steps
  // Uniform step count and temporal jitter selector let full and shed cloud passes share one
  // compiled 67 KB pipeline instead of compiling a duplicate pass during covered warm-up.
  const marchStepsU = uniform(marchSteps, 'int').setGroup(renderGroup)
  const invMarchStepsU = uniform(1 / marchSteps).setGroup(renderGroup)
  const temporalJitterU = uniform(options.temporalJitter ? 1 : 0).setGroup(renderGroup)
  const weatherNode: N = texture(neutralWeatherTexture())
  /** Look 2: the volumetric deck from baked noise and the weather map, lit by scattering octaves. */
  const atlasLook = (options.look ?? 1) >= 2
  // post.cloudShape (#954, cloudRelief.ts). These are choices of what to build, never terms at zero: with
  // `relief` false every line below makes the shader the deck had before.
  const shapeStep = cloudShapeStep(options.shape ?? 0, options.look ?? 1)
  const relief = shapeStep >= 1, billowy = shapeStep === 2 || shapeStep === 3 ? shapeStep : null
  /** Whether the eye's outline takes the billows, or only the light does (OUTLINE_STEPS). */
  const outlined = billowy !== null && marchSteps >= OUTLINE_STEPS
  /** Whether the outline takes shape 3's knobs too (KNOB_STEPS). */
  const knobby = billowy === 3 && marchSteps >= KNOB_STEPS
  const live = (read: () => number): N => uniform(0).setGroup(renderGroup).onRenderUpdate(read)

  // Everything a frame's light and layout need, worked out once a render and read by the
  // uniforms below.
  const s = {
    id: -1 as number | undefined, strata: strataFor(2, 1), thickness: 0, invThickness: 1, base: 0, altitude: { mid: 0, cirrus: 0 },
    dir: new Vector3(0, 1, 0), sun: new Vector3(),
    zenith: new Vector3(), horizon: new Vector3(), horizonShade: new Vector3(), under: new Vector3(), albedo: new Vector3(1, 1, 1), starlight: new Vector3(), cells: 1, invCells: 1,
    skyZenith: new Vector3(),
    planetCover: 0, cover: 0, density: 0, deckDensity: 0, sunDensity: 0, threshold: 0.85, frequency: 1, invTileSize: 1, speed: 0, invR: 0, radius: 1e6,
    ambient: 1, moon: 1, night: 0, glacialDaylight: 0, drift: new Vector2(), wave3: 0, wave4: 0, lightStep: 0, lightK: 0, glow: 1,
    roundness: 0.3, anvil: 0, lastCells: -1,
    tileScale: 1 / 1000, driftScale: 0, usualKind: 0.5, under2: new Vector3(),
    driftTile: new Vector2(), atlasCoverBase: 0, atlasCoverScale: 0, atlasLiftScale: 0, atlasAnvilScale: 0, atlasMoistScale: 0,
    // Issue 438, stage 2. The slab the march covers, in shares of the deck from its base (0 and 1 with no spread).
    slabLow: 0, slabHigh: 1, spread: 0, breakup: 0, warp: 0,
    mireMorph: new Vector4(0, 0, 0, 0),
    mireRift: new Vector4(0, 0, 0, 0),
    mireExtras: new Vector4(0, 1, 1, 0),
    // Issue 1053: all of the planet's air, as aerialPerspective.ts takes it.
    airR: new Vector3(), airM: new Vector3(), airGrade: new Vector4(),
    // Issue 1053: the sky's own sun over the clouds', as the steps of its curve, the sunlit ground's light, and the sun's height (cloudSun.ts).
    skySun: new Vector4(), ground: new Vector3(), sunY: 0,
  }
  const extremes = { version: -1, revision: -1, spread: NaN, kind: NaN, weather: NaN, going: null as object | null, leg: NaN, slab: [0, 1] as [number, number] }
  const shares = { sun: 0, moon: 0 }
  const rgb: [number, number, number] = [0, 0, 0], sunVec: [number, number, number] = [0, 1, 0]
  const palette: CloudPalette = { lit: [1, 1, 1], shade: [1, 1, 1], shadeRatio: [1, 1, 1] }
  const refresh = (frame?: { renderId?: number }): typeof s => {
    const id = frame?.renderId
    if (id !== undefined && id === s.id) return s
    s.id = id
    const clouds = source.clouds, sky = clouds.sky
    if (mireSporeVeilActive(clouds.look)) {
      const cm = MIRE_SPORE_VEIL.cloudMorph
      s.mireMorph.set(cm.flatten, cm.shear, cm.strataBands, cm.bellyContrast)
      s.mireRift.set(cm.riftTint[0], cm.riftTint[1], cm.riftTint[2], cm.riftStrength)
      s.mireExtras.set(cm.sheetForce, cm.hazeKeep, cm.stretch, 0)
    } else {
      s.mireMorph.set(0, 0, 0, 0)
      s.mireRift.set(0, 0, 0, 0)
      s.mireExtras.set(0, 1, 1, 0)
    }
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
        // Travelling weather changes the map twice a second. Its slab only widens until the next build, a layout at a time.
        const going = held.moving
        const other = extremes.going !== going || extremes.version !== held.version || extremes.spread !== s.spread || extremes.kind !== s.usualKind || extremes.weather !== wAmt
        if (going ? other || extremes.leg !== going.leg : other || extremes.revision !== held.revision) {
          if (going) {
            if (other) { extremes.slab[0] = Infinity; extremes.slab[1] = -Infinity }
            // One leg on, the layout behind is the one that was ahead.
            if (other || going.leg !== extremes.leg + 1) widenSlab(extremes.slab, going.columns[0], s.spread, s.usualKind, wAmt)
            widenSlab(extremes.slab, going.columns[1], s.spread, s.usualKind, wAmt)
          } else columnExtremes(held.map.data, s.spread, s.usualKind, wAmt, MOIST_TOP * wAmt, extremes.slab)
          extremes.going = going; extremes.leg = going ? going.leg : NaN
          extremes.version = held.version; extremes.revision = held.revision; extremes.spread = s.spread; extremes.kind = s.usualKind; extremes.weather = wAmt
        }
        s.slabLow = extremes.slab[0]; s.slabHigh = extremes.slab[1]
      }
      s.warp = warpTiles(tiles, s.breakup)
    }
    weatherNode.value = clouds.weatherMap?.texture ?? neutralWeatherTexture()
    const postCloudVal = marchSetting(postClouds)
    const atmoCap = Math.min(1, clouds.atmosphere)
    s.planetCover = clouds.coverage
    s.cover = Math.min(1, clouds.coverage * s.strata.cumulus)
    // Cap atmosphere on volumetric deck density so dense-atmosphere worlds like Mire (1.65)
    // do not render solid opaque putty over dark terrain (#509).
    s.density = clouds.density * atmoCap * postCloudVal
    // Keep the 3D volumetric deck active across every biome and altitude, including fair Alpine (#800).
    s.deckDensity = s.density
    // A thin deck's cloud made solid enough to have a surface (#954).
    if (relief) {
      const air = atmoCap * Math.min(1, postCloudVal), body = postCloudBody.value
      s.deckDensity = cloudBodyDensity(s.density, body, air)
      s.sunDensity = cloudBodyDensity(s.density, body * Math.max(0, Math.min(1, postCloudBodySun.value)), air)
    }
    s.threshold = 0.85 - s.cover * 0.65
    s.frequency = s.cells * s.invTileSize
    s.speed = clouds.speed
    s.roundness = 0.3 * Math.min(1.5, s.strata.billow * postCloudBillow.value)
    s.anvil = 0.1 * s.strata.anvil
    const cf = curveFactor()
    s.invR = cf
    s.radius = 1 / Math.max(cf, 1e-6)
    s.drift.set(clouds.offset.x * 1000, clouds.offset.y * 1000)
    if (atlasLook) {
      const wAmt = Math.max(0, Math.min(1, postCloudWeather.value))
      s.driftTile.set(s.drift.x * s.driftScale, s.drift.y * s.driftScale)
      s.atlasCoverBase = s.cover * (1 - 0.9 * wAmt)
      s.atlasCoverScale = s.cover * 1.8 * wAmt
      s.atlasLiftScale = liftScale(wAmt, s.planetCover, s.cover)
      s.atlasAnvilScale = s.strata.anvil * ANVIL_COVER
      s.atlasMoistScale = wAmt * MOIST_TOP
    }
    const sunDirection = source.sunDirection, moonDirection = source.lightDirection ?? sunDirection
    const lamp = source.sunColor, horizon = source.horizonColor
    cloudNightScattering(sunDirection.y, nightClouds.value, s)
    s.glacialDaylight = atmoCap > 0 ? sky?.glacialDaylight ?? 0 : 0
    sunVec[0] = sunDirection.x; sunVec[1] = sunDirection.y; sunVec[2] = sunDirection.z
    // The owner's sunrise glow (post.cloudSunriseGlow, issue 646): 1 unless the sun is low, set below by the deck's share of sunlight.
    s.glow = 1
    const warm = sky?.sunPathTint
    layerLightShares(sunDirection.y, SUN_LIFT.low, shares)
    // Only the sun's share is the sunrise: under the moon, a night deck is unchanged.
    s.glow = 1 + (sunriseGlowGain(postCloudSunriseGlow.value, sunDirection.y) - 1) * (sky ? Math.max(0, Math.min(1, shares.sun)) : 0)
    if (sky && shares.sun > 0) {
      layerSunlight(sunVec, SUN_LIFT.low, sky.params, postCloudSunset.value, sky.twilight, rgb)
      const k = sky.intensity * shares.sun
      const wk = warm ? 0.55 * shares.sun : 0
      s.dir.copy(sunDirection)
      s.sun.set(
        rgb[0] * k * (warm ? 1 + (warm[0] - 1) * wk : 1),
        rgb[1] * k * (warm ? 1 + (warm[1] - 1) * wk : 1),
        rgb[2] * k * (warm ? 1 + (warm[2] - 1) * wk : 1),
      )
    } else {
      // A source without a sky supplies its own direct light through dusk.
      const k = sky ? shares.moon * s.moon : s.moon
      s.dir.copy(moonDirection); s.sun.set((lamp?.r ?? 0) * k, (lamp?.g ?? 0) * k, (lamp?.b ?? 0) * k)
    }
    s.lightStep = (s.thickness * 0.25) / Math.max(Math.abs(s.dir.y), 0.35)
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
      const ground = Math.max(0, sunDirection.y) * 0.035, low = s.sun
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
      const more = sky ? Math.max(0, sunDirection.y) * (GROUND_BOUNCE - 0.035) : 0, low = s.sun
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
    // Indirect starlight on dark-side clouds (#614, #438): unit placeNight=1 fill, scaled by orbital
    // view share (active from daylight terminator OR high orbit over the dark hemisphere) and gated
    // per-ray by each cloud's local night share so sunlit clouds and #649 sunrise warmth stay untouched.
    const camY = (camera.camPos as { value?: { y?: number } })?.value?.y ?? 0
    const starView = cloudStarlightViewShare(s.night, camY)
    cloudStarlightFill(1, nightClouds.value * postCloudStarlight.value * atmoCap, starView, rgb)
    s.starlight.set(rgb[0], rgb[1], rgb[2])
    if (options.airFloor) {
      // The dome's own optical depths: a thin air's share is in them already.
      const a = aerialLive, dust = atmoLive.dust
      for (let i = 0; i < 3; i++) {
        s.airR.setComponent(i, atmoLive.tauR[i])
        // Martian dust colours the haze as it does in front of the land (aerialPerspective.ts updateAerialLive).
        s.airM.setComponent(i, atmoLive.tauM[i] * (dust.on > 0 ? dust.broad[i] : 1))
      }
      s.airGrade.set(a.pale, 1, 2 * a.radius, Math.exp(-Math.min(a.altitude, a.top) * a.invHr))
    }
    s.sunY = sunDirection.y
    // The Mire keeps the dark sky of its own cloud look (#1321): neither light there, read each frame as that look is.
    const keepsDark = mireSporeVeilActive(clouds.look)
    if (options.skySun) {
      const strength = keepsDark ? 0 : marchSetting(postCloudSun)
      if (sky && strength > 0) s.skySun.fromArray(skySunCurve(sky.params, sky.intensity, clouds.worldSize)).multiplyScalar(strength)
      else s.skySun.set(0, 0, 0, 0)
    }
    if (options.groundLight) cloudGroundLight(s.base, sky && !keepsDark ? marchSetting(postCloudGround) : 0, s.ground)
    return s
  }
  type Frame = { renderId?: number }
  const frameNumber = (read: (state: typeof s) => number): N => uniform(0).setGroup(renderGroup).onRenderUpdate((frame: Frame) => read(refresh(frame)))
  const frameVec = (read: (state: typeof s) => Vector3): N => uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector3 }) => { self.value.copy(read(refresh(frame))) })
  const frameVec4 = (read: (state: typeof s) => Vector4): N => uniform(new Vector4()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector4 }) => { self.value.copy(read(refresh(frame))) })
  const mireMorph = frameVec4(f => f.mireMorph)
  const mireRift = frameVec4(f => f.mireRift)
  const mireExtras = frameVec4(f => f.mireExtras)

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
  const threshold = frameNumber(f => f.threshold)
  const lightStepUniform = frameNumber(f => f.lightStep)
  const lightKUniform = frameNumber(f => f.lightK)
  const night = frameNumber(f => f.night)
  const glacialDaylight = frameNumber(f => f.glacialDaylight)
  const fullNightMoon = live(() => fullNightMoonShare(nightClouds.value))
  const roundness = frameNumber(f => f.roundness)
  const anvil = frameNumber(f => f.anvil)
  const cirrusAltitude = frameNumber(f => f.altitude.cirrus)
  const lowDir = frameVec(f => f.dir), lowSun = frameVec(f => f.sun)
  const zenith = frameVec(f => f.zenith), horizon = frameVec(f => f.horizon), horizonShade = frameVec(f => f.horizonShade), under = frameVec(f => f.under)
  const skyZenith = frameVec(f => f.skyZenith)
  const airInFront = options.airFloor ? {
    tauR: frameVec(f => f.airR), tauM: frameVec(f => f.airM),
    grade: uniform(new Vector4()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector4 }) => { self.value.copy(refresh(frame).airGrade) }),
    strength: live(() => postCloudAir.value),
  } : null
  // Issue 1053 (cloudSun.ts): both are null at 0, and the march is as it was.
  const skySun: N = options.skySun
    ? uniform(new Vector4()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector4 }) => { self.value.copy(refresh(frame).skySun) })
    : null
  const groundLight: N = options.groundLight && atlasLook ? frameVec(f => f.ground) : null
  const cameraSunY: N = skySun || groundLight ? frameNumber(f => f.sunY) : null
  const albedo = frameVec(f => f.albedo)
  const starlight = frameVec(f => f.starlight)
  const silver = live(() => postCloudSilver.value)
  const sunriseGlow = frameNumber(f => f.glow)
  // Issue 646: the owner's visibility from the ground and from space.
  const fromGround = live(() => Math.max(0, postCloudFromGround.value))
  const fromSpace = live(() => Math.max(0, postCloudFromSpace.value))
  const limbRing = live(() => Math.max(0, Math.min(1, postCloudLimbRing.value)))
  const powder = live(() => Math.max(0, Math.min(1, postCloudPowder.value)))
  const fillBase = live(() => postCloudFill.value), nightShare = live(() => nightAmbientShare(nightClouds.value))

  // Fit whole lattice cells to the wrapping tile. At scale .0002 a cell is about 120 m;
  // each octave repeats at the tile boundary, including while wind moves the field.
  const invTileSize = frameNumber(f => f.invTileSize)
  const cells = frameNumber(f => f.cells)
  const invCells = frameNumber(f => f.invCells)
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
  // With weather.shared the noise turns over on the room's clock, the same for every player (#954). Look 2 alone: the
  // room's turn wraps where the baked volumes repeat, and look 1's lattice noise does not repeat there and would jump.
  const paged: N = time.mul(speed).mul(300), evolve: N = atlasLook ? sharedTurn(paged) : paged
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
  const footprint = live(() => options.reduced ? marchSetting(postCloudDetailFootprint) : 0)
  const smoothing = options.reduced ? live(() => marchSetting(postCloudUpsample)) : null
  const weatherAmount = live(() => Math.max(0, Math.min(1, postCloudWeather.value)))
  const octave = live(() => octaveShare(postCloudMultiScatter.value))
  const tuned = (read: () => unknown): N => live(() => Math.max(0, Math.min(1, Number(read()) || 0)))
  /** 0 over a deck too thin to have a body, whatever the setting: mist keeps the light it had. */
  const selfShadow: N = relief ? frameNumber(f => Math.max(0, Math.min(1, postCloudSelfShadow.value)) * solidShare(f.deckDensity)) : null
  /** The same: a thin cloud is rim all through and would glow whole. */
  const silverEdge: N = billowy ? frameNumber(f => Math.max(0, Math.min(1, postCloudSilverEdge.value)) * solidShare(f.deckDensity)) : null
  /** Density of the body on the way to the sun, and on the way to the eye. */
  const sunDensity: N = relief ? frameNumber(f => f.sunDensity) : deckDensity
  /** How much of the heads and of the lumps there is: in the light, and in the outline. */
  const billowLight: N = billowy ? vec2(tuned(() => postCloudBillowDomes.value), tuned(() => postCloudBillowLumps.value)) : null
  /** How far into the body, in the units it is cut in, its density goes on building up from the thin cloud's (post.cloudSoftEdge). */
  const softEdge: N = outlined && options.softEdge ? live(() => Math.max(1e-3, postCloudSoftEdge.value * SOFT_SLOPE)) : null
  const billowOutline: N = outlined ? billowLight.mul(tuned(() => postCloudBillowOutline.value)) : null
  const evShape = evolve.mul(0.004)
  const evDetail = evolve.mul(0.02)
  const OCTAVE_WEIGHTS = vec3(0.625, 0.25, 0.125)
  // Baked on the first look 2 graph, behind the entry cover or the settings veil; never in look 1.
  const atlas = atlasLook ? cloudAtlas() : null
  // Shapes with billows read their own volume in its place: the plain cloud, its heads, its lumps and its creases.
  const shapeNode: N = atlas ? texture3D(billowy ? cloudBillows() : atlas.shape) : null
  const detailNode: N = atlas ? texture3D(atlas.detail) : null
  const knobAverage = knobby && atlas ? knobMean(atlas.detail.image.data as Uint8Array) : 0

  /**
   * Look 2's low deck: density and height in the deck, as sampleDensityLattice returns them.
   * The weather map says how much cloud stands here, of what kind and how tall; the shape noise
   * is cut by that, and the detail noise eats the edge that is left. A shadow tap (`coarse`)
   * stops at the shape: one weather read and one shape read. With relief a view sample also says how
   * deep in a fold between heads it lies (0 open, 1 the bottom).
   */
  const makeSampleDensityAtlas = (coarse: boolean) => Fn(([point, softness]: N[], builder: N) => {
    // With relief both take a pair. The eye's: how soft the edge is, and the blur the cells fade by. A sun tap's: the
    // blur the cells fade by, and the softness of the edge it looks at.
    const blur: N = relief ? softness.x : softness, cellBlur: N = relief ? coarse ? softness.x : softness.y : null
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
    const fold: N = relief && !coarse ? float(0).toVar() : null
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
      If(mireExtras.x.greaterThan(0.001), () => {
        weather.g.assign(mix(weather.g, float(0.14), mireExtras.x))
        weather.r.assign(smoothstep(0.30, 0.78, weather.r))
      })
      const sampleAfterColumn = (need: N, w: N, hb: N, kind: N, sheet: N, tower: N) => {
        const moved = vec2(0, 0).toVar()
        If(warp.greaterThan(0.0001), () => {
          const turn = place01.yx.mul(Math.PI * 2).add(vec2(1.7, 0.4))
          moved.addAssign(vec2(sin(turn.x), sin(turn.y)).mul(warp))
        })
        If(breakup.greaterThan(0.0001), () => {
          moved.addAssign(vec2(kind.sub(0.5), weather.b.sub(0.5)).mul(WEATHER_WARP).add(vec2(WIND_LEAN[0], WIND_LEAN[1]).mul(hb)).mul(breakup))
        })
        const placeXZ = horizontal.mul(tileScale).add(driftTile).add(moved).toVar()
        // A sheet's noise is flatter than a head's and a tower's taller: each kind has its own proportions.
        const upward = float(1).add(breakup.mul(sheet.mul(SHEET_FLATTEN).sub(tower.mul(TOWER_STRETCH)))).toVar()
        const needUse = float(need).toVar()
        If(mireMorph.x.greaterThan(0.001), () => {
          // Cross-horizon layered vapour shelves with gentle organic wave tearing (#1321).
          const invSt = float(1).div(mireExtras.z.max(0.5)).toVar()
          const waveA = sin(placeXZ.y.mul(3.8).add(hb.mul(4.2))).mul(0.14).mul(mireMorph.y)
          const waveB = sin(placeXZ.x.mul(2.9).sub(hb.mul(3.1))).mul(0.10).mul(mireMorph.y)
          const sx = placeXZ.x.mul(invSt).add(hb.mul(mireMorph.y).mul(0.42)).add(waveA).toVar()
          const sy = placeXZ.y.mul(mireExtras.z.mul(0.88)).add(waveB).toVar()
          placeXZ.assign(vec2(sx, sy))
          upward.mulAssign(mireMorph.x)
          const bandWave = sin(hb.mul(Math.PI * 2).mul(mireMorph.z).add(sx.mul(1.8))).mul(0.5).add(0.5)
          needUse.addAssign(float(1).sub(bandWave).mul(0.16))
        })
        const place = vec3(placeXZ.x, lift.mul(tileScale).mul(upward).add(evShape), placeXZ.y).toVar()
        const shape = shapeNode.sample(place).level(float(0)).toVar()
        // What the cloud is, creased by its cells: worked out below from the shape noise, or read whole with billows.
        let billowBody: N = null
        const nearWisps: N = knobby && !coarse ? vec3(0).toVar() : null
        if (billowy) {
          // Heads and lumps go flat as a pixel or a step outgrows them: for the eye and the sun taps alike.
          const keep: N = vec2(1).sub(clamp(cellBlur.mul(vec2(CELL_FADE[1], CELL_FADE[2])), 0, 1)).toVar()
          const bodies: N = shape.rgb.mul(BODY_SPAN).add(BODY_LOW).toVar()
          const share: N = coarse ? keep.mul(billowLight).toVar() : outlined ? keep.mul(billowOutline).toVar() : null
          billowBody = share ? billowBlend<N>(NODES, bodies.x, bodies.y, bodies.z, share.x, share.y, BILLOWS.back).toVar() : bodies.x
          if (fold) fold.assign(mix(float(FOLD_FLAT), smoothstep(CREASE_FROM, CREASE_TO, shape.a), dot(keep, vec2(...CREASE_FADE))))
          if (knobby && !coarse) {
            // Read here, where a knob can still reach the edge, and used again below for the wisps.
            If(billowBody.greaterThan(needUse.sub(KNOBS.move * (1 - knobAverage))), () => {
              nearWisps.assign(detailNode.sample(place.mul(DETAIL_TILES).add(vec3(0, evDetail, 0))).level(float(0)).rgb)
              const whole = float(1).sub(clamp(cellBlur.mul(KNOBS.fade), 0, 1)).toVar(), cell = nearWisps.y.sub(knobAverage).toVar()
              const moving = whole.mul(share.y).mul(knobsKept<N>(NODES, billowBody, shape.a, needUse))
              billowBody.assign(knobbed<N>(NODES, billowBody, cell, moving))
              fold.assign(clamp(fold.sub(clamp(cell.mul(1 / 0.3), -1, 1).mul(whole).mul(KNOBS.fold)), 0, 1))
            })
          }
        } else if (fold) {
          // Each cell size flattened as a pixel or a step outgrows it. The shade fades to the average fold's, not to the
          // fold of an average cell, which is far darker.
          const keep: N = vec3(1).sub(clamp(cellBlur.mul(vec3(...CELL_FADE)), 0, 1)).toVar()
          fold.assign(mix(float(FOLD_FLAT), smoothstep(FOLD_FROM, FOLD_TO, dot(shape.gba, vec3(...FOLD_WEIGHTS))).oneMinus(), dot(keep, vec3(...FOLD_WEIGHTS))))
        }
        const tapSoft: N = relief && coarse ? softness.y : null
        /** The body's density here: the deck's, or on the way to it from the thin cloud's at the rim. */
        const solidHere = (): N => softEdge ? mix(density, deckDensity, smoothstep(0, softEdge, billowBody.sub(needUse))) : deckDensity
        if (useF16) {
          const soften = tapSoft ?? (coarse ? float(0) : blur.mul(1.5))
          const dense = (billowBody
            ? smoothstep(needUse, needUse.add(w.mul(0.03).add(0.025).add(soften)), billowBody)
            : cloudAtlasShapeF16({ shape, needIn: needUse, wIn: w, blur15: soften }) as N).toVar()
          If(dense.greaterThan(0), () => {
            if (coarse) {
              result.assign(dense.mul(sunDensity))
            } else {
              const detailWeight = detailAmount.mul(float(1).sub(clamp(blur.mul(5), 0, 1))).toVar()
              const kept = dense.toVar()
              If(detailWeight.greaterThan(0.001), () => {
                const wisps = nearWisps ?? detailNode.sample(place.mul(DETAIL_TILES).add(vec3(0, evDetail, 0))).level(float(0)).rgb
                kept.assign(cloudAtlasDetailF16({ wisps, denseIn: dense, hbIn: hb, detailWeightIn: detailWeight }))
              })
              result.assign(kept.mul(solidHere()).mul(hb.min(1).mul(DENSITY_RISE).add(DENSITY_FOOT)))
            }
          })
        } else {
          If((billowBody ?? shape.r.add(CREASE_CUT * 0.5)).greaterThan(needUse), () => {
            // The base shape with creases cut into it by the cell noise.
            const body = billowBody ?? shape.r.sub(float(1).sub(dot(shape.gba, OCTAVE_WEIGHTS)).mul(CREASE_CUT)).add(CREASE_CUT * 0.5).toVar()
            If(body.greaterThan(needUse), () => {
              const edge = tapSoft ? w.mul(0.03).add(0.025).add(tapSoft) : coarse ? w.mul(0.03).add(0.025) : w.mul(0.03).add(0.025).add(blur.mul(1.5))
              const dense = smoothstep(needUse, needUse.add(edge), body).toVar()
              if (coarse) {
                result.assign(dense.mul(sunDensity))
              } else {
                const detailWeight = detailAmount.mul(float(1).sub(clamp(blur.mul(5), 0, 1))).toVar()
                const kept = dense.toVar()
                If(detailWeight.greaterThan(0.001), () => {
                  const wisps = nearWisps ?? detailNode.sample(place.mul(DETAIL_TILES).add(vec3(0, evDetail, 0))).level(float(0))
                  const fine = dot(nearWisps ?? wisps.rgb, OCTAVE_WEIGHTS)
                  // Curls at the base, round billows above: the detail turns over with height.
                  const eaten = mix(fine, float(1).sub(fine), clamp(hb.mul(4), 0, 1)).mul(detailWeight).toVar()
                  // Eats most where the cloud is thin (its edge) and leaves the core whole.
                  kept.assign(clamp(dense.sub(eaten.mul(float(1).sub(dense))).div(float(1).sub(eaten.mul(0.6))), 0, 1))
                })
                result.assign(kept.mul(solidHere()).mul(hb.min(1).mul(DENSITY_RISE).add(DENSITY_FOOT)))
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
        // This column's own base and top (cloudColumns.ts columnSpan): moist sheets and windward ridges dip
        // lower, dry cumulus floats higher, a tower rises over the deck. All 0 with post.cloudBaseSpread at 0.
        const liftAmt = weather.a.mul(weatherAmount)
        const rawShift = spread.mul(
          cumulusShare.sub(tower).mul(float(1).sub(weather.b)).mul(BASE_LIFT)
            .sub(sheet.mul(weather.b.mul(0.6).add(0.4)).mul(BASE_DIP))
            .sub(liftAmt.mul(weather.b.mul(0.65).add(0.35)).mul(OROGRAPHIC_DIP)),
        )
        const shift = clamp(rawShift, spread.mul(-BASE_DIP), spread.mul(BASE_LIFT)).toVar()
        const rise = spread.mul(tower).mul(TOWER_RISE).toVar()
        const hb = h.sub(shift).toVar()
        const top = top0.add(rise).toVar()
        // Steps under this column's base, above its top, or in clear rain-shadow/high-pressure air skip 3D sampling.
        const baseLocal = atlasCoverBase.add(weather.r.mul(atlasCoverScale)).add(weather.a.mul(atlasLiftScale)).toVar()
        If(hb.greaterThan(0).and(hb.lessThan(top)).and(baseLocal.add(kind.mul(atlasAnvilScale)).greaterThan(0.004)), () => {
          const w = hb.div(top).toVar()
          within.assign(w)
          // Heaped cloud rounds off toward its top; a flat sheet keeps its body: roundness is the planet's.
          const profile = hermite(hb, 0, 12.5).mul(invHermite(w, 0.35, 1 / 0.65)).toVar()
          const local = clamp(
            baseLocal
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
    return fold ? vec3(result, within, fold) : vec2(result, within)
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

  const hgNode = (cos: N, g: number): N => {
    const d = max(1e-4, float(1 + g * g).sub(cos.mul(2 * g)))
    const invSqrtD = inverseSqrt(d).toVar()
    return float(1 - g * g).mul(invSqrtD).mul(invSqrtD).mul(invSqrtD)
  }

  // Soften thin Alpine daylight cloud edges toward the overhead sky while looking up,
  // preserving full 3D sunlit/shaded relief when viewing cloud tops from above (#800).
  const glacialFill = (light: N, alpha: N, haze: N, sunlight: N, localNight: N, direction: N): N => {
    const upward = smoothstep(-0.1, 0.15, direction.y)
    const sky: N = mix(haze, skyZenith, smoothstep(0.08, 0.8, direction.y)).toVar()
    const look = SIERRA_CLOUD_FILL
    const body = smoothstep(look.bodyFrom, look.bodyTo, alpha)
    const blend = glacialDaylight.mul(float(1).sub(localNight)).mul(upward)
      // The even fill hides a body's own light and shade: self-shadow takes most of it away (#954).
      .mul(mix(SIERRA_CLOUD_FILL.edgeShare, relief ? float(SIERRA_CLOUD_FILL.bodyShare).mul(float(1).sub(selfShadow.mul(FILL_LESS))) : SIERRA_CLOUD_FILL.bodyShare, body))
    const skyLight = dot(sky, vec3(0.2126, 0.7152, 0.0722))
    const cream = vec3(...SIERRA_CLOUD_FILL.cream).mul(skyLight).add(sunlight.mul(SIERRA_CLOUD_FILL.sunlight))
    return mix(light, max(light, mix(sky, cream, body).mul(alpha)), blend)
  }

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
      const view = surfaceView ?? getViewPosition(uv(),
        depth.sample(cloudDepthUV(uv(), screenSize, depth, smoothing)).level(float(0)).r, camera.projInv).toVar()
      const viewLenSq = dot(view, view).max(1e-10).toVar()
      const invViewLen = inverseSqrt(viewLenSq).toVar()
      const viewLen = viewLenSq.mul(invViewLen)
      // camera.camWorld is an orthonormal rigid transform, so rotating a unit vector preserves unit length.
      const direction = camera.camWorld.mul(vec4(view.mul(invViewLen), 0)).xyz.toVar()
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
        // Compute planet body occlusion once (only downward rays can hit the planet).
        If(direction.y.lessThan(0), () => {
          deckStop.assign(cloudPlanetRayLimitNode(deckStop, origin.y, bVal, radius))
          If(orbitBlend.greaterThan(0), () => {
            deckVisibility.mulAssign(cloudLimbVisibility(orbitBlend, relY.mul(invR), length(direction.xz), limbRing))
          })
        })
      })
      const start = float(0).toVar(), end = float(0).toVar()
      // A stretch of clear air inside the march's range that the steps skip: where it starts, how long it is.
      const gapStart = float(1e9).toVar(), gap = float(0).toVar()
      If(cover.greaterThan(0.001).and(deckDensity.greaterThan(0.001)).and(deckVisibility.greaterThan(0)).and(origin.y.add(deckStop).greaterThan(deckLow)), () => {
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

      const deckHits = end.greaterThan(start).toVar()

      If(deckHits, () => {
        // The horizon's haze, which the volumetric deck fades into as the sky does.
        const air = source.clouds.haze
        const band = invHermite(direction.y, SKY_HAZE_TOP * 0.35, 1 / (SKY_HAZE_TOP * 0.65)).toVar()
        const hasHaze = air ? band.greaterThan(0.001).and(air.strength.greaterThan(0)) : band.greaterThan(0.001)
        const hazeColour = vec3(horizon).toVar()
        const column = float(0).toVar()
        if (air) {
          If(hasHaze, () => {
            const col = skyHazeDepth(direction, air).mul(air.strength).toVar()
            hazeColour.assign(hazeTinted(hazeDirectionalColour(direction, air), air.tint, air.tintAmount, air.tintNorm))
            column.assign(col)
          })
        }

        const transmission = float(1).toVar(), radiance = vec3(0).toVar()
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
          // The sun's height over the place this cloud stands, below the horizon at night.
          const sunUp: N = cameraSunY ? select(terminatorOn, sunDeck.sub(SUN_LIFT.low), cameraSunY).toVar() : null
          // post.cloudSun (#1053): what lights the cloud's own scattering is brought toward the sun the sky is drawn with
          // (skySunGain on the CPU). The fill, the glacial fill and the light on the ground keep the clouds' own sun.
          const bodySun: N = skySun
            ? deckSun.mul(exp(dot(skySun, vec4(sunUp).sub(vec4(...SKY_SUN_FROM)).mul(vec4(...SKY_SUN_INV_SPAN)).clamp(0, 1)))).toVar()
            : deckSun
          // post.cloudGround (#1053): the sunlit ground under the cloud, by the sun over it.
          const groundTerm: N = groundLight ? groundLight.mul(deck.sunlight).mul(max(sunUp, 0)).toVar() : null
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
          // With relief the first tap stands a set distance off, near enough to find the fold the sample is in (#954).
          const nearAt: N = relief ? clamp(float(NEAR_TAP).div(lightStep.max(1)), NEAR_LEAST, NEAR_MOST).toVar() : null
          const shadowed = (was: number, now: N): N => mix(float(was), now, selfShadow).toVar()
          const lightTapVecs: readonly (readonly [N, N])[] = relief
            ? SUN_TAPS[taps.length >= 3 ? 3 : 2].map(([at, slope, share], i) => [lightVec.mul(shadowed(taps[i][0], i ? float(at) : nearAt)).toVar(), shadowed(taps[i][1], nearAt.mul(slope).add(share))] as const)
            : taps.map(([at, share]) => [lightVec.mul(at).toVar(), share] as const)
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
            ? bodySun.mul(sunriseGlow).mul(min(PHASE_CAP, hgNode(cos, PHASE_FORWARD).mul(1 - PHASE_BACK_SHARE)).mul(0.09).add(min(SILVER_CAP, hgNode(cos, PHASE_SILVER)).mul(silver).mul(0.004))).toVar()
            : null
          const lowSunDiffuse: N = !atlasLook
            ? bodySun.mul(hgNode(cos, PHASE_BACK).mul(PHASE_BACK_SHARE * 0.09).add(0.05)).toVar()
            : null
          // Look 2: the later octaves' phases, each lobe MS_ECCENTRICITY times as narrow as the
          // one before and so more even; their shares are a uniform (post.cloudMultiScatter).
          const octavePhaseNode = (spread: number): N => min(PHASE_CAP, hgNode(cos, PHASE_FORWARD * spread).mul(1 - PHASE_BACK_SHARE).add(hgNode(cos, PHASE_BACK * spread).mul(PHASE_BACK_SHARE))).mul(0.09 * SUN_GAIN)
          const lowSunOctave1: N = atlasLook ? bodySun.mul(sunriseGlow).mul(octavePhaseNode(MS_ECCENTRICITY)).mul(octave).toVar() : null
          const lowSunOctave2: N = atlasLook ? bodySun.mul(sunriseGlow).mul(octavePhaseNode(MS_ECCENTRICITY * MS_ECCENTRICITY)).mul(octave).mul(octave).toVar() : null
          const lowSunFloor: N = atlasLook ? bodySun.mul(0.03 * SUN_GAIN).toVar() : null
          const lowSunSingle: N = atlasLook ? bodySun.mul(sunriseGlow).mul(min(PHASE_CAP, hgNode(cos, PHASE_FORWARD).mul(1 - PHASE_BACK_SHARE).add(hgNode(cos, PHASE_BACK).mul(PHASE_BACK_SHARE))).mul(0.09 * SUN_GAIN).add(min(SILVER_CAP, hgNode(cos, PHASE_SILVER)).mul(silver).mul(0.004))).toVar() : null
          const underTerm2: N = atlasLook ? under2.mul(0.2).mul(ambientBoost).toVar() : null
          // Dark bases belong to a high sun: they fade as it sinks, and at night (cloudRelief.ts LOW_SUN_FROM).
          const soft: N = relief ? max(smoothstep(LOW_SUN_FROM, LOW_SUN_TO, deckDir.y).oneMinus(), deckNight).toVar() : null
          const deepShade: N = relief ? selfShadow.mul(mix(float(1), float(LOW_KEEPS), soft)).toVar() : null
          const bleed: N = atlasLook ? bodySun.mul(BASE_BLEED * SUN_GAIN).toVar() : null
          const bleedCut: N = relief ? selfShadow.mul(float(1).sub(soft)).mul(BLEED_LESS).toVar() : null
          const hasPowder = powderShare.greaterThan(0.001).toVar()
          const invEnd = float(1).div(end.max(1)).toVar()
          // Steps longer than the cloud's finest detail (about 30 m) soften its edge to match.
          const stepBlur = clamp(step.sub(30).mul(1 / 400), 0, 0.2).toVar()
          // Height of one march pixel at unit distance. screenSize follows the
          // actual cloud target, including resizes and fractional render scales.
          const pixelAngle = camera.projInv.element(1).y.mul(2).div(screenSize.y).toVar()
          // The horizon's haze lies under the deck: none of it is in the way from above.
          const underDeck = invHermite(origin.y, base, invThickness)
          const deckHazeWeight = band.mul(underDeck).mul(mireExtras.y).toVar()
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
            const width: N = clamp(distance.mul(pixelAngle).sub(4).mul(1 / 60), 0, 0.2), pixel: N = relief ? width.toVar() : width
            // Heads, lumps and folds: the pixel's share whole on every level, a step's in part (cloudRelief.ts CELL_FADE).
            const cells: N = relief ? max(stepBlur.mul(STEP_FADE), pixel).toVar() : null
            const across = pixel.mul(footprint)
            const blurHere: N = max(stepBlur, across)
            const sample: N = sampleDensityFull(point, relief ? vec2(blurHere, cells).toVar() : blurHere).toVar()
            const rho = sample.x
            If(rho.greaterThan(0.001), () => {
              const h = sample.y
              // How much of a body this sample is: a wisp keeps the light it had (#954).
              const solid: N = relief ? smoothstep(SOLID_FROM, SOLID_TO, rho).toVar() : null
              const deepHere: N = relief ? deepShade.mul(solid).toVar() : null
              // To a sun tap: the blur its cells fade by, and how soft a body's edge is, so shade deepens into it.
              const tapBlur: N = relief ? vec2(cells, selfShadow.mul(solid).mul(SHADE_SOFT)).toVar() : float(0)
              // Tops open to the zenith, bases to the horizon's glow and the ground.
              const lower = float(1).sub(h).toVar()
              // Look 2: a base under thin cloud is open to the ground's light and the horizon's;
              // under a thick body it takes less, so undersides are shaded but never flat.
              // Indirect starlight (#614, #438) lifts dark-side cloud tops gently over bases (zero when sunlit),
              // retaining cool silver-blue readability even on warm or dark-albedo worlds.
              const starAdd = starTerm.mul(h.mul(0.55).add(0.45)).mul(albedo.mul(0.45).add(0.55))
              const crease: N = relief ? sample.z.mul(selfShadow).mul(solid).toVar() : null
              const ambient = relief
                ? zenithTerm.mul(h.mul(0.75).add(0.25)).mul(float(1).sub(deepHere.mul(lower).mul(OVER_LESS)))
                  .add(horizonTerm.mul(h.mul(0.3).add(0.7)))
                  .add(underTerm2.mul(lower.mul(lower)).mul(float(1).sub(rho.min(1).mul(0.3))))
                  .mul(float(1).sub(crease.mul(FOLD_SKY))).toVar()
                : atlasLook
                ? zenithTerm.mul(h.mul(0.75).add(0.25)).add(horizonTerm.mul(h.mul(0.3).add(0.7))).add(underTerm2.mul(lower.mul(lower)).mul(float(1).sub(rho.min(1).mul(0.3)))).toVar()
                : zenithTerm.mul(h.mul(0.7).add(0.3)).add(horizonTerm).add(underTerm.mul(lower.mul(lower)))
              const directLight = vec3(0).toVar()
              // Skip shadow-march taps and beer/powder exp() when deck light is zero (dusk handover / dark night).
              If(hasLowSun, () => {
                // Evaluate coarse shadow-march taps through one Loop body so sampleDensityCoarse
                // is emitted once in WGSL instead of 2x-4x unrolled copies.
                const gathered = float(0).toVar()
                // What all the taps stand for, and the first two: the same with relief, whose shares are not numbers here.
                const whole = taps.reduce((sum, [, share]) => sum + share, 0), firstTwo = taps[0][1] + taps[1][1]
                if (lightTapVecs.length >= 3) {
                  // Deep in the cloud, where little of this step reaches the eye, the far tap is left out;
                  // in the thinnest wisp one tap stands for all three. Each time the rest is scaled to the whole.
                  const [[v0, s0], [v1, s1], [v2, s2]] = lightTapVecs
                  const thin = rho.lessThan(0.015).toVar()
                  const deep = transmission.lessThanEqual(0.25).toVar()
                  const tapCount = select(thin, int(1), select(deep, int(2), int(3))).toVar()
                  Loop({ start: 0, end: tapCount, type: 'int', condition: '<', name: 'ti' } as never, ({ ti }: N) => {
                    const off = select(thin, v1, select(ti.equal(0), v0, select(ti.equal(1), v1, v2)))
                    const share = select(thin, float(whole), select(ti.equal(0), float(s0), select(ti.equal(1), float(s1), float(s2))))
                    gathered.addAssign(sampleDensityCoarse(point.add(off), tapBlur).x.mul(share))
                  })
                  If(thin.not().and(deep), () => { gathered.mulAssign(whole / firstTwo) })
                } else if (lightTapVecs.length === 2) {
                  // Mirror the 3-tap early-out on 2-tap mobile/high profiles: thin wisps and deep
                  // opaque cloud interiors reuse the near shadow tap scaled to the full span.
                  const [[v0, s0], [v1, s1]] = lightTapVecs
                  const both = rho.greaterThanEqual(0.015).and(transmission.greaterThan(0.25)).toVar()
                  const tapCount = select(both, int(2), int(1)).toVar()
                  Loop({ start: 0, end: tapCount, type: 'int', condition: '<', name: 'ti' } as never, ({ ti }: N) => {
                    // A tap that stands alone stands for the whole way: it keeps its old place, not the near one.
                    const off = relief ? select(both, select(ti.equal(0), v0, v1), lightVec.mul(taps[0][0])) : select(ti.equal(0), v0, v1)
                    const share = select(both, select(ti.equal(0), float(s0), float(s1)), float(whole))
                    gathered.addAssign(sampleDensityCoarse(point.add(off), tapBlur).x.mul(share))
                  })
                } else if (lightTapVecs.length === 1) {
                  const [[v0, s0]] = lightTapVecs
                  gathered.assign(sampleDensityCoarse(point.add(v0), tapBlur).x.mul(s0))
                }
                const depthToSun = gathered
                const tau = depthToSun.mul(lightKMarch).toVar()
                if (atlasLook) {
                  const litStep = cloudAtlasDirectNode(
                    tau, rho, lower, powderShare, hasPowder, backlit,
                    lowSunSingle, lowSunOctave1, lowSunOctave2, lowSunFloor, relief ? bleed.mul(float(1).sub(bleedCut.mul(solid))) : bleed,
                  ).toVar()
                  ambient.mulAssign(litStep.w)
                  directLight.assign(litStep.xyz)
                  if (relief) {
                    // Folds and bases lose the sun, a head that faces it gains (#954).
                    const reach = exp(tau.mul(-0.5)).toVar()
                    const base = smoothstep(0.05, 0.55, h).oneMinus().mul(deepHere)
                    directLight.mulAssign(float(1).sub(crease.mul(FOLD_SUN))
                      .mul(float(1).sub(base.mul(float(1).sub(reach)).mul(BASE_DARK)))
                      .mul(float(1).add(selfShadow.mul(solid).mul(h).mul(reach).mul(reach).mul(HEAD_GAIN))))
                  }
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
              // The ground's light comes from below, so the thick body above a base does not shade it.
              if (groundTerm) ambient.addAssign(groundTerm.mul(lower.mul(lower)))
              If(mireMorph.w.greaterThan(0.001), () => {
                // Deepen brooding emerald-teal undersides on thick Mire cloud cores by day, easing back at night (#1321).
                const thickCore = smoothstep(0.015, 0.14, rho).toVar()
                const underSide = lower.mul(0.75).add(0.25)
                const bellyDark = thickCore.mul(underSide).mul(mireMorph.w).mul(0.86).mul(float(1).sub(deckNight.mul(0.78))).toVar()
                ambient.mulAssign(float(1).sub(bellyDark))
                directLight.mulAssign(float(1).sub(bellyDark.mul(0.85)))
              })
              const illumination = ambient.add(directLight).mul(albedo).add(starAdd).toVar()
              If(mireRift.w.greaterThan(0.001), () => {
                // Pale jade rim glow strictly on thin vapour breaks and low horizon rifts (#1321).
                const thinEdge = smoothstep(0.008, 0.08, rho).mul(float(1).sub(smoothstep(0.08, 0.22, rho)))
                const lowSky = invHermite(direction.y, 0.01, 1 / 0.52)
                const riftLuma = max(dot(horizon, vec3(0.2126, 0.7152, 0.0722)).add(dot(deckSun, vec3(0.2126, 0.7152, 0.0722)).mul(0.08)), float(0.04))
                illumination.addAssign(mireRift.xyz.mul(mireRift.w).mul(thinEdge).mul(lowSky.mul(0.75).add(0.25)).mul(riftLuma).mul(0.88))
              })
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
          const deckTauRaw = transmission.clamp(0, 1).toVar()
          If(deckTauRaw.lessThan(0.045), () => {
            transmission.assign(deckTauRaw.mul(smoothstep(0.018, 0.045, deckTauRaw)))
          })
          // The silver edge (#954). Where a sight line passes through a body's thin rim with the sun behind it, the
          // light comes on toward the eye. It is strongest where the deck is half opaque and dies in the body. Narrower
          // than that it drew a ring round every small puff (Swamp at dusk). It has the light the cloud has, in the sun's colour and not the
          // cloud's: tinted, Swamp's edges were green on a pink sky. Added before the bellies are shaded (#699), so
          // cloud across the sun's disc is not lit up again after it.
          if (billowy) If(silverEdge.greaterThan(0.001).and(hasLowSun), () => {
            const open = transmission.clamp(0, 1).toVar()
            const rim = float(1).sub(open).mul(open).mul(4)
            const toward = min(RIM_CAP, hgNode(cos, RIM_PHASE)).mul(RIM_GAIN)
            radiance.addAssign(bodySun.mul(sunriseGlow).mul(rim.mul(toward).mul(silverEdge).mul(float(1).sub(deckHazeWeight.mul(0.7)))))
          })
          // Shade optically thick backlit cumulus bellies directly in front of the sun so overhead
          // cumulus bodies (cloud.a >= 0.30..0.65) do not blow out into pure-white lightbulbs while
          // thin edges keep bright silver linings and side/front-lit clouds stay untouched (#699).
          If(backlit.greaterThan(0.001), () => {
            const deckAlpha = float(1).sub(transmission.clamp(0, 1))
            const bellyShade = smoothstep(0.26, 0.62, deckAlpha).mul(backlit)
            radiance.mulAssign(float(1).sub(bellyShade.mul(0.55)))
          })
          If(mireMorph.w.greaterThan(0.001), () => {
            const deckAlpha = float(1).sub(transmission.clamp(0, 1)).toVar()
            const thickBelly = smoothstep(0.24, 0.78, deckAlpha).mul(mireMorph.w).mul(float(1).sub(deckNight.mul(0.82)))
            radiance.mulAssign(float(1).sub(thickBelly.mul(0.66)))
          })
          If(glacialDaylight.greaterThan(0.001), () => {
            const deckAlpha = float(1).sub(transmission.clamp(0, 1)).toVar()
            radiance.assign(glacialFill(radiance, deckAlpha, hazeColour, deckSun, deckNight, direction))
          })
          // post.cloudAir (#1053): a far, low cloud is not darker than the air between it and the eye. `start` is where
          // the sight line meets the deck, 0 from inside it, where there is no air in front. Toward the sun the cloud
          // shades that air by its own depth, so a thick core still covers the sun (#699). The lift comes in with the
          // dome's own ramp for deep air, from 1 column of it to ATMO_DEEP_COLUMN: on Glacial none above 45 degrees up,
          // a tenth at 30 and all of it at the horizon, so clouds overhead keep their dark bases (#954).
          if (airInFront) {
            const deckAlpha = float(1).sub(transmission.clamp(0, 1)).toVar()
            If(deckAlpha.greaterThan(0.001).and(start.greaterThan(1)), () => {
              const height = select(origin.y.lessThan(deckLow), deckLow, deckTop)
              const lit = () => mix(float(1), transmission.clamp(0, 1), smoothstep(0.25, 0.9, cos))
              const airColumn = float(0).toVar()
              const day = airPlace<N>(deck, night => float(1).sub(night))
              const glow = vec3(evalAerialInScope(height, start, direction, deckDir, lit, day, true, { ...airInFront, column: airColumn }).light).toVar()
              if (air) If(hasDeckHaze, () => { glow.assign(mix(glow, hazeColour, skyHazeAmount(column, start.mul(invEnd)).mul(deckHazeWeight))) })
              liftToAir(radiance, glow, deckAlpha, smoothstep(1, ATMO_DEEP_COLUMN, airColumn).mul(airInFront.strength))
            })
          }
          // Apply the limb weight and ground/space visibility to the deck's premultiplied contribution.
          If(deckVisibility.lessThan(1), () => {
            radiance.mulAssign(deckVisibility)
            transmission.assign(mix(float(1), transmission, deckVisibility))
          }).ElseIf(deckVisibility.greaterThan(1), () => {
            // Above 1 (the owner's visibility, issue 646) the deck is thicker, not brighter: its own transmission
            // tau becomes tau^k, and its light grows with its opacity, (1 - tau^k) / (1 - tau), so each part of
            // the cloud keeps its colour and lit cloud never passes its own brightness.
            const tau = transmission.clamp(0, 1).toVar()
            const tauK = select(tau.greaterThan(1e-5), pow(tau.max(1e-6), deckVisibility), float(0)).toVar()
            const gain = float(1).sub(tauK).div(float(1).sub(tau).max(1e-4)).min(deckVisibility)
            radiance.mulAssign(gain)
            transmission.assign(tauK)
          })
        out.assign(vec4(radiance, float(1).sub(transmission)))
      })
    })
    return out
  }
  if (surfaceView) return Fn(buildVolume)()
  const target = rtt(Fn(buildVolume)(), null, null, { depthBuffer: false }).setResolutionScale(options.scale)
  target.renderTarget!.texture.name = 'Cloud radiance and opacity'
  return target
}

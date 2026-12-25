/**
 * True 3 to 4 step volumetric high-altitude cirrus and altostratus slab (570 to 900 m, Look 3 #954).
 *
 * Replaces the retired zero-thickness 2D spherical shells (#800; cf. `cloudHighLayers.ts`) with a
 * coherent 3D volumetric shell marched with real parallax, smooth near-camera fade, storm outflow
 * coupling (`cirrusCoupling` / `midCoupling`), geodesic small-angle tangent-projected 3D curl ice
 * filaments (bounded stretch <= 1.32x across the globe), post-sunset rose-gold altitude lift, and
 * curved orbital limb lighting.
 *
 * Only instantiated when `post.cloudLook === 3`; Looks 0..2 emit zero cirrus nodes.
 * Zero new bitmaps: reuses Look 3's shared `shape` and `curl` 3D textures and live `weatherMap`.
 */
import { Vector2, Vector3 } from 'three/webgpu'
import {
  Fn, If, Loop, Break, abs, clamp, dot, exp, float, inverseSqrt, length, max, min, mix,
  renderGroup, select, smoothstep, uniform, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { postCloudBounce, postCloudCirrusVolume, postCloudCurl } from '../../../shared/params'
import { drawnSunHeight, placeLight, terminatorOn } from '../../world/sky/terminatorNodes'
import { nightClouds } from '../../world/weather/params'
import type { CloudInputs } from '../../world/Environment'
import type { SunSource } from './PostChain'
import { CIRRUS_FAR, CIRRUS_FLOOR, CIRRUS_NEAR, MID_FLOOR, MID_LEE } from './cloudColumns'
import {
  PHASE_CAP, STRATA_GAP, SUN_LIFT,
  cloudStarlightFill, cloudStarlightViewShare, fullNightMoonShare,
  layerLightShares, layerSunlight, nightAmbientShare,
  type CloudStrata,
} from './cloudLook'
import { cirrusLimbVisibilityNode, geodesicTangentFactorNode } from './cloudOrbit'
import {
  postCloudCirrus, postCloudCirrusHeight, postCloudFill, postCloudMid, postCloudMidHeight,
  postCloudOutflow, postCloudStarlight, postCloudSunriseGlow, postCloudSunset, postCloudWeather,
} from './params'

type N = any

/** Default slab bounds (metres above sea): altostratus base at 570 m, ice cirrus top at 900 m. */
export const CIRRUS_SLAB_LOW_DEFAULT = 570
export const CIRRUS_SLAB_HIGH_DEFAULT = 900
export const CIRRUS_SLAB_MIN_DEPTH = 180
/** Near-lens fade distances (metres) so flying through 570-900 m dissolves smoothly with zero popping. */
export const CIRRUS_NEAR_FADE_START = 18
export const CIRRUS_NEAR_FADE_END = 95
/** Far-side cosine fade on curved worlds (104°..130°): keeps limb crisp while fading antipodal wrap. */
export const CIRRUS_FAR_COS_FROM = Math.cos(104 * Math.PI / 180)
export const CIRRUS_FAR_COS_TO = Math.cos(130 * Math.PI / 180)
/** Maximum optical opacity of the translucent high-altitude slab so sun and stars remain veiled, never opaque. */
export const CIRRUS_OPACITY_CAP = 0.62

/** Compact WGSL spherical/flat slab intersection for WebGPU cirrus (keeps mobile f16 well under 50k chars). */
const cirrusSlabIntervalWgsl = wgslFn(`
fn cirrusSlabIntervalWgsl(
  origY : f32, dirY : f32, b : f32, relSq : f32, radius : f32, invR : f32,
  uLow : f32, uHigh : f32, viewLen : f32
) -> vec4<f32> {
  var stop = select(min(viewLen, 22000.0), viewLen, invR > 0.0);
  if (invR > 0.0 && dirY < 0.0) {
    let dp = b * b - (relSq - radius * radius);
    if (dp >= 0.0) {
      let hit = -b - sqrt(max(dp, 0.0));
      if (hit > 0.0) { stop = min(stop, hit); }
    }
  }
  var cStart = 0.0;
  var cEnd = 0.0;
  var cGapStart = 1e9;
  var cGap = 0.0;
  if (invR > 0.0) {
    let rH = radius + uHigh;
    let dH = b * b - (relSq - rH * rH);
    if (dH >= 0.0) {
      let rtH = sqrt(max(dH, 0.0));
      let s0 = max(0.0, -b - rtH);
      let e0 = min(stop, -b + rtH);
      cStart = s0;
      cEnd = e0;
      let rL = radius + uLow;
      let dL = b * b - (relSq - rL * rL);
      if (dL >= 0.0) {
        let rtL = sqrt(max(dL, 0.0));
        let inX = -b - rtL;
        let inY = -b + rtL;
        if (origY < uLow) {
          cStart = max(s0, inY);
        } else if (inX > s0 && inX < e0) {
          if (e0 > inY) { cGapStart = inX; cGap = inY - inX; }
          else { cEnd = inX; }
        }
      }
    }
  } else if (abs(dirY) > 1e-5) {
    let invY = 1.0 / dirY;
    let h0 = (uLow - origY) * invY;
    let h1 = (uHigh - origY) * invY;
    cStart = max(0.0, min(h0, h1));
    cEnd = min(stop, max(h0, h1));
  } else if (origY >= uLow && origY <= uHigh) {
    cEnd = stop;
  }
  let effLen = min(max(0.0, cEnd - cStart - cGap), 5400.0);
  return vec4<f32>(cStart, effLen, cGapStart, cGap);
}
`)

/** Compact f16 volumetric altostratus + cirrus step opacity evaluator for mobile WebGPU f16. */
const cirrusStepEvalF16 = wgslFn(`
fn cirrusStepEvalF16(
  ms : vec4<f32>, cs : vec4<f32>, uIn : f32, midAmp : f32, cirAmp : f32,
  stepDist : f32, d : f32
) -> f32 {
  let nf = clamp((d - f32(${CIRRUS_NEAR_FADE_START})) / f32(${CIRRUS_NEAR_FADE_END - CIRRUS_NEAR_FADE_START}), 0.0, 1.0);
  let nearFade = f16(nf * nf * (3.0 - 2.0 * nf));
  let u = f16(uIn);
  var dens : f16 = 0.0h;
  if (midAmp > 0.002 && u < 0.62h) {
    let e0 = clamp(u * 6.25h, 0.0h, 1.0h);
    let e1 = clamp((u - 0.38h) * 4.1667h, 0.0h, 1.0h);
    let envM = (e0 * e0 * (3.0h - 2.0h * e0)) * (1.0h - e1 * e1 * (3.0h - 2.0h * e1));
    let m = f16(ms.r) * 0.72h + f16(ms.g) * 0.28h;
    let bm = clamp((m - 0.52h) * 2.9412h, 0.0h, 1.0h);
    dens += (bm * bm * (3.0h - 2.0h * bm)) * envM * f16(midAmp) * 0.00145h;
  }
  if (cirAmp > 0.002 && u > 0.26h) {
    let e0 = clamp((u - 0.26h) * 3.8462h, 0.0h, 1.0h);
    let e1 = clamp((u - 0.82h) * 5.5556h, 0.0h, 1.0h);
    let envC = (e0 * e0 * (3.0h - 2.0h * e0)) * (1.0h - e1 * e1 * (3.0h - 2.0h * e1));
    let c = f16(cs.r) * 0.55h + f16(cs.b) * 0.45h;
    let fc = clamp((c - 0.56h) * 3.0303h, 0.0h, 1.0h);
    let wc = clamp((f16(cs.a) - 0.35h) * 2.1277h, 0.0h, 1.0h);
    let wisp = wc * wc * (3.0h - 2.0h * wc);
    dens += (fc * fc * (3.0h - 2.0h * fc)) * (wisp * 0.65h + 0.35h) * envC * f16(cirAmp) * 0.00185h;
  }
  if (dens <= 1e-5h) { return 0.0; }
  return f32((1.0h - exp(-dens * f16(min(stepDist, 2400.0)))) * nearFade);
}
`)

/** Compact WGSL spherical geodesic point + altitude + far-side fade helper for cirrus march. */
const cirrusGeoPointWgsl = wgslFn(`
fn cirrusGeoPointWgsl(pt : vec3<f32>, origXZ : vec2<f32>, centre : vec3<f32>, radius : f32, invR : f32) -> vec4<f32> {
  if (invR <= 0.0) { return vec4<f32>(pt.x, pt.z, pt.y, 1.0); }
  let r = pt - centre;
  let r2 = max(dot(r, r), 1e-8);
  let invLen = inverseSqrt(r2);
  let alt = r2 * invLen - radius;
  let n = r * invLen;
  let s2 = dot(n.xz, n.xz);
  let f = min(1.0 + s2 * (0.16666667 + s2 * 0.075), 1.32);
  let pXZ = origXZ + n.xz * (f * radius);
  let farT = clamp((n.y - f32(${CIRRUS_FAR_COS_TO})) / f32(${CIRRUS_FAR_COS_FROM - CIRRUS_FAR_COS_TO}), 0.0, 1.0);
  return vec4<f32>(pXZ.x, pXZ.y, alt, farT * farT * (3.0 - 2.0 * farT));
}
`)

export interface CirrusSlabBounds {
  low: number
  high: number
  depth: number
}

/**
 * Compute ordered 3D volumetric slab bounds `[low, high]` above `deckTop`.
 * At default sliders (`base = 300, depth = 160 -> deckTop = 460`, `midHeight = 570`,
 * `cirrusHeight = 740`), yields `[570, 900]` m (depth 330 m).
 */
export function cirrusSlabBounds(
  deckTop: number,
  midHeight = CIRRUS_SLAB_LOW_DEFAULT,
  cirrusHeight = 740,
  out: CirrusSlabBounds = { low: CIRRUS_SLAB_LOW_DEFAULT, high: CIRRUS_SLAB_HIGH_DEFAULT, depth: 330 },
): CirrusSlabBounds {
  const safeDeck = Number.isFinite(deckTop) ? deckTop : 460
  const safeMid = Number.isFinite(midHeight) ? midHeight : CIRRUS_SLAB_LOW_DEFAULT
  const safeCirrus = Number.isFinite(cirrusHeight) ? cirrusHeight : 740
  const low = Math.max(safeMid, safeDeck + STRATA_GAP)
  const high = Math.max(safeCirrus + 160, low + CIRRUS_SLAB_MIN_DEPTH)
  out.low = low
  out.high = high
  out.depth = high - low
  return out
}

/**
 * Smooth near-lens fade for a volumetric cirrus step at ray distance `dist` metres:
 * 0 inside `CIRRUS_NEAR_FADE_START` (18 m), 1 beyond `CIRRUS_NEAR_FADE_END` (95 m).
 */
export function cirrusNearRayFade(dist: number): number {
  if (!Number.isFinite(dist) || dist <= CIRRUS_NEAR_FADE_START) return 0
  if (dist >= CIRRUS_NEAR_FADE_END) return 1
  const t = (dist - CIRRUS_NEAR_FADE_START) / (CIRRUS_NEAR_FADE_END - CIRRUS_NEAR_FADE_START)
  return t * t * (3 - 2 * t)
}

/**
 * Post-sunset pink/gold chromatic lift multiplier for high-altitude ice cirrus.
 * Neutral `[1, 1, 1]` by midday (`sunY >= 0.14`); lifts smoothly to rose-gold when the sun sits
 * near or below the ground horizon (`sunY in [-0.14, 0.08]`) while cirrus still catches lifted rays.
 */
export function cirrusSunsetLift(sunY: number, sunsetStrength = 1, out: [number, number, number] = [1, 1, 1]): [number, number, number] {
  const k = Number.isFinite(sunsetStrength) ? Math.max(0, Math.min(2, sunsetStrength)) : 1
  const y = Number.isFinite(sunY) ? sunY : 0.5
  if (!(k > 0) || y >= 0.14 || y <= -0.18) {
    out[0] = 1; out[1] = 1; out[2] = 1
    return out
  }
  const rise = Math.min(1, Math.max(0, (y + 0.18) / 0.08))
  const fall = 1 - Math.min(1, Math.max(0, (y - 0.02) / 0.12))
  const w = (rise * rise * (3 - 2 * rise)) * (fall * fall * (3 - 2 * fall)) * Math.min(1, k)
  const deep = 1 - Math.min(1, Math.max(0, (y + 0.12) / 0.16))
  const tr = 1.18 + 0.08 * deep
  const tg = 0.84 - 0.16 * deep
  const tb = 0.62 + 0.18 * deep
  out[0] = 1 + (tr - 1) * w
  out[1] = 1 + (tg - 1) * w
  out[2] = 1 + (tb - 1) * w
  return out
}

export interface CirrusSharedState {
  strata: Readonly<CloudStrata>
  base: number
  thickness: number
  planetCover: number
  density: number
  invTileSize: number
  tileScale: number
  invR: number
  radius: number
  night: number
  driftTile: Vector2
  albedo: Vector3
  zenith: Vector3
  horizon: Vector3
}

export interface VolumetricCirrus {
  refresh(s: CirrusSharedState, source: SunSource & { clouds: CloudInputs }, camY: number): void
  composite(
    out: N,
    origin: N,
    direction: N,
    viewLen: N,
    relSq: N,
    b: N,
    orbitBlend: N,
    seenFrom: N,
    limbRing: N,
    jitter: N,
  ): void
}

/** Create the self-contained 3-4 step volumetric high-altitude cirrus/altostratus slab graph. */
export function createVolumetricCirrus(deps: {
  reduced: boolean
  shapeNode: N
  curlNode: N
  weatherNode: N
  sphereHitsFrom: N
  centre: N
  invR: N
  radius: N
  invTileSize: N
  tileScale: N
  driftTile: N
  evolve: N
  albedo: N
}): VolumetricCirrus {
  const steps = deps.reduced ? 3 : 4
  const invSteps = 1 / steps

  const uLow = uniform(CIRRUS_SLAB_LOW_DEFAULT).setGroup(renderGroup)
  const uHigh = uniform(CIRRUS_SLAB_HIGH_DEFAULT).setGroup(renderGroup)
  const uInvDepth = uniform(1 / (CIRRUS_SLAB_HIGH_DEFAULT - CIRRUS_SLAB_LOW_DEFAULT)).setGroup(renderGroup)
  const uMidWeight = uniform(0).setGroup(renderGroup)
  const uCirrusWeight = uniform(0).setGroup(renderGroup)
  const uOutflow = uniform(1).setGroup(renderGroup)
  const uWeather = uniform(1).setGroup(renderGroup)
  const uCurlAmp = uniform(1).setGroup(renderGroup)
  const uSun = uniform(new Vector3()).setGroup(renderGroup)
  const uDir = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup)
  const uAmbient = uniform(new Vector3()).setGroup(renderGroup)
  const uAurora = uniform(new Vector3()).setGroup(renderGroup)
  const uStarlight = uniform(new Vector3()).setGroup(renderGroup)
  const uNight = uniform(0).setGroup(renderGroup)
  const uFullNightMoon = uniform(0.38).setGroup(renderGroup)
  const uSunriseGlow = uniform(1).setGroup(renderGroup)

  const bounds: CirrusSlabBounds = { low: CIRRUS_SLAB_LOW_DEFAULT, high: CIRRUS_SLAB_HIGH_DEFAULT, depth: 330 }
  const shares = { sun: 0, moon: 0 }
  const rgb: [number, number, number] = [0, 0, 0]
  const liftTint: [number, number, number] = [1, 1, 1]
  const sunVec: [number, number, number] = [0, 1, 0]

  const refresh = (s: CirrusSharedState, source: SunSource & { clouds: CloudInputs }, camY: number) => {
    const volAmt = Math.max(0, Math.min(2, postCloudCirrusVolume.value))
    const atmo = Math.min(1, source.clouds.atmosphere)
    const active = volAmt > 0.001 && atmo > 0.001 && s.planetCover > 0.001 && s.density > 0.001
    cirrusSlabBounds(s.base + s.thickness, postCloudMidHeight.value, postCloudCirrusHeight.value, bounds)
    uLow.value = bounds.low
    uHigh.value = bounds.high
    uInvDepth.value = 1 / Math.max(1, bounds.depth)

    const baseStrength = active ? volAmt * Math.min(1.2, 0.35 + s.planetCover * 0.85) * Math.min(1, s.density * 1.4 + 0.15) * atmo : 0
    uMidWeight.value = baseStrength * s.strata.mid * Math.max(0, Math.min(2, postCloudMid.value))
    uCirrusWeight.value = baseStrength * s.strata.cirrus * Math.max(0, Math.min(2, postCloudCirrus.value))
    uOutflow.value = Math.max(0, Math.min(1, postCloudOutflow.value))
    uWeather.value = Math.max(0, Math.min(1, postCloudWeather.value))
    uCurlAmp.value = Math.max(0, Math.min(2, postCloudCurl.value))
    uNight.value = s.night
    uFullNightMoon.value = fullNightMoonShare(nightClouds.value)

    if (!(uMidWeight.value > 0.001 || uCirrusWeight.value > 0.001)) return

    const sky = source.clouds.sky
    const sunDir = source.sunDirection
    const moonDir = source.lightDirection ?? sunDir
    sunVec[0] = sunDir.x; sunVec[1] = sunDir.y; sunVec[2] = sunDir.z
    layerLightShares(sunDir.y, SUN_LIFT.cirrus, shares)
    cirrusSunsetLift(sunDir.y, postCloudSunset.value, liftTint)
    uSunriseGlow.value = 1 + (Math.max(1, postCloudSunriseGlow.value) - 1) * (sky ? shares.sun : 0)

    if (sky && shares.sun > 0) {
      layerSunlight(sunVec, SUN_LIFT.cirrus, sky.params, postCloudSunset.value, sky.twilight, rgb)
      const k = sky.intensity * shares.sun
      const warm = sky.sunPathTint
      const wk = warm ? 0.55 * shares.sun : 0
      ;(uDir.value as Vector3).copy(sunDir)
      ;(uSun.value as Vector3).set(
        rgb[0] * k * liftTint[0] * (warm ? 1 + (warm[0] - 1) * wk : 1),
        rgb[1] * k * liftTint[1] * (warm ? 1 + (warm[1] - 1) * wk : 1),
        rgb[2] * k * liftTint[2] * (warm ? 1 + (warm[2] - 1) * wk : 1),
      )
    } else {
      const lamp = source.sunColor
      const k = sky ? shares.moon * fullNightMoonShare(nightClouds.value) : fullNightMoonShare(nightClouds.value)
      ;(uDir.value as Vector3).copy(moonDir)
      ;(uSun.value as Vector3).set((lamp?.r ?? 0) * k, (lamp?.g ?? 0) * k, (lamp?.b ?? 0) * k)
    }

    const ambShare = (1 - s.night) + s.night * nightAmbientShare(nightClouds.value)
    const fill = Math.max(0, postCloudFill.value) * ambShare
    ;(uAmbient.value as Vector3).set(
      (s.zenith.x * 0.24 + s.horizon.x * 0.14) * fill,
      (s.zenith.y * 0.24 + s.horizon.y * 0.14) * fill,
      (s.zenith.z * 0.24 + s.horizon.z * 0.14) * fill,
    )
    const bounce = Math.max(0, Math.min(2, postCloudBounce.value))
    if (sky && bounce > 0) {
      ;(uAurora.value as Vector3).set(
        sky.aurora[0] * 0.58 * bounce,
        sky.aurora[1] * 0.58 * bounce,
        sky.aurora[2] * 0.58 * bounce,
      )
    } else {
      ;(uAurora.value as Vector3).set(0, 0, 0)
    }
    const starView = cloudStarlightViewShare(s.night, camY)
    cloudStarlightFill(1, nightClouds.value * postCloudStarlight.value * atmo, starView, rgb)
    ;(uStarlight.value as Vector3).set(rgb[0] * 1.15, rgb[1] * 1.15, rgb[2] * 1.15)
  }

  const marchCirrus = Fn(([
    origin, direction, viewLen, relSq, b, orbitBlend, seenFrom, limbRing, jitter,
  ]: N[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const out = vec4(0, 0, 0, 0).toVar()
    const totalWeight = uMidWeight.add(uCirrusWeight).toVar()
    If(totalWeight.greaterThan(0.001).and(seenFrom.greaterThan(0.001)), () => {
      const vis = float(seenFrom).toVar()
      const cStart = float(0).toVar(), effLen = float(0).toVar()
      const cGapStart = float(1e9).toVar(), cGap = float(0).toVar()
      if (useF16) {
        If(deps.invR.greaterThan(0).and(direction.y.lessThan(0)).and(orbitBlend.greaterThan(0)), () => {
          vis.mulAssign(cirrusLimbVisibilityNode(orbitBlend, origin.y.add(deps.radius).mul(deps.invR), length(direction.xz), limbRing))
        })
        If(vis.greaterThan(0.001), () => {
          const hit = (cirrusSlabIntervalWgsl({
            origY: origin.y, dirY: direction.y, b, relSq, radius: deps.radius, invR: deps.invR, uLow, uHigh, viewLen,
          }) as N).toVar()
          cStart.assign(hit.x); effLen.assign(hit.y); cGapStart.assign(hit.z); cGap.assign(hit.w)
        })
      } else {
        const stop = select(deps.invR.greaterThan(0), viewLen, min(viewLen, float(22000))).toVar()
        If(deps.invR.greaterThan(0), () => {
          If(direction.y.lessThan(0), () => {
            const planet = deps.sphereHitsFrom(b, relSq, deps.radius).toVar()
            If(planet.y.greaterThanEqual(planet.x).and(planet.x.greaterThan(0)), () => {
              stop.assign(min(stop, planet.x))
            })
            If(orbitBlend.greaterThan(0), () => {
              vis.mulAssign(cirrusLimbVisibilityNode(orbitBlend, origin.y.add(deps.radius).mul(deps.invR), length(direction.xz), limbRing))
            })
          })
        })
        const cEnd = float(0).toVar()
        If(vis.greaterThan(0.001), () => {
          If(deps.invR.greaterThan(0), () => {
            const outer = deps.sphereHitsFrom(b, relSq, deps.radius.add(uHigh)).toVar()
            const s0 = max(0, outer.x).toVar(), e0 = min(stop, outer.y).toVar()
            cStart.assign(s0); cEnd.assign(e0)
            If(origin.y.lessThan(uLow), () => {
              cStart.assign(max(s0, deps.sphereHitsFrom(b, relSq, deps.radius.add(uLow)).y))
            })
            If(origin.y.greaterThanEqual(uLow), () => {
              const inner = deps.sphereHitsFrom(b, relSq, deps.radius.add(uLow)).toVar()
              If(inner.y.greaterThanEqual(inner.x).and(inner.x.greaterThan(s0)).and(inner.x.lessThan(e0)), () => {
                If(e0.greaterThan(inner.y), () => { cGapStart.assign(inner.x); cGap.assign(inner.y.sub(inner.x)) })
                  .Else(() => { cEnd.assign(inner.x) })
              })
            })
          }).Else(() => {
            If(abs(direction.y).greaterThan(1e-5), () => {
              const invY = float(1).div(direction.y).toVar()
              const h0 = uLow.sub(origin.y).mul(invY).toVar()
              const h1 = uHigh.sub(origin.y).mul(invY).toVar()
              cStart.assign(max(0, min(h0, h1))); cEnd.assign(min(stop, max(h0, h1)))
            }).Else(() => {
              If(origin.y.greaterThanEqual(uLow).and(origin.y.lessThanEqual(uHigh)), () => { cEnd.assign(stop) })
            })
          })
        })
        effLen.assign(min(max(float(0), cEnd.sub(cStart).sub(cGap)), float(5400)))
      }

      If(effLen.greaterThan(1), () => {
        const stepDist = effLen.mul(invSteps).toVar()
        const midDist = cStart.add(effLen.mul(0.5)).toVar()
        const midPos = origin.add(direction.mul(midDist)).toVar()

        let slabSun: N
        let slabDir: N
        let slabNight: N
        let slabAmbMul: N
        if (deps.reduced) {
          slabSun = uSun
          slabDir = uDir
          slabNight = uNight
          slabAmbMul = float(1)
        } else {
          const sunAtSlab = float(0).toVar()
          If(terminatorOn, () => {
            sunAtSlab.assign(drawnSunHeight(midPos.sub(deps.centre).normalize()).add(SUN_LIFT.cirrus))
          })
          const lit = placeLight(sunAtSlab, uSun, uDir, uFullNightMoon)
          slabSun = lit.sunlight.toVar()
          slabDir = lit.toward
          slabNight = select(terminatorOn, lit.night, uNight).toVar()
          slabAmbMul = lit.ambient
        }
        const cos = dot(direction, slabDir).toVar()
        const gDen = max(1e-4, float(1 + 0.72 * 0.72).sub(cos.mul(2 * 0.72)))
        const invG = inverseSqrt(gDen).toVar()
        const icePhase = min(PHASE_CAP, float(1 - 0.72 * 0.72).mul(invG).mul(invG).mul(invG)).mul(0.11).add(0.16)
        const directCol = slabSun.mul(uSunriseGlow).mul(icePhase).toVar()
        const baseAmb = uAmbient.mul(slabAmbMul).add(uAurora).add(uStarlight.mul(slabNight)).toVar()

        const midHoriz = midPos.xz.toVar()
        const farFade = float(1).toVar()
        if (useF16) {
          const gMid = (cirrusGeoPointWgsl({
            pt: midPos, origXZ: origin.xz, centre: deps.centre, radius: deps.radius, invR: deps.invR,
          }) as N).toVar()
          midHoriz.assign(gMid.xy)
          farFade.assign(gMid.w)
        } else {
          If(deps.invR.greaterThan(0), () => {
            const rad = midPos.sub(deps.centre).toVar()
            const rSq = dot(rad, rad).max(1e-8).toVar()
            const invLen = inverseSqrt(rSq).toVar()
            const nVec = rad.mul(invLen).toVar()
            const s2 = dot(nVec.xz, nVec.xz)
            midHoriz.assign(origin.xz.add(nVec.xz.mul(geodesicTangentFactorNode(s2).mul(deps.radius))))
            farFade.assign(smoothstep(CIRRUS_FAR_COS_TO, CIRRUS_FAR_COS_FROM, nVec.y))
          })
        }
        const place01 = midHoriz.mul(deps.invTileSize).add(0.5).toVar()
        const outW = uOutflow.mul(uWeather).toVar()
        const midCoup = float(1).toVar()
        const cirCoup = float(1).toVar()
        if (deps.reduced) {
          const w0 = deps.weatherNode.sample(place01.sub(vec2(CIRRUS_NEAR, 0))).level(float(0)).toVar()
          const storm = clamp(w0.g.mul(2).sub(1), 0, 1)
          midCoup.assign(mix(float(1), clamp(float(MID_FLOOR).add(max(w0.a, w0.r.mul(storm)).mul(1.7)), 0, 1), outW))
          cirCoup.assign(mix(float(1), clamp(float(CIRRUS_FLOOR).add(w0.r.mul(max(storm, w0.b.mul(0.6))).mul(2.2)), 0, 1), outW))
        } else {
          const wNear = deps.weatherNode.sample(place01.sub(vec2(CIRRUS_NEAR, 0))).level(float(0)).toVar()
          const wFar = deps.weatherNode.sample(place01.sub(vec2(CIRRUS_FAR, 0))).level(float(0)).toVar()
          const wMid = deps.weatherNode.sample(place01.sub(vec2(MID_LEE, 0))).level(float(0)).toVar()
          const midStorm = wMid.r.mul(clamp(wMid.g.mul(2).sub(1), 0, 1))
          midCoup.assign(mix(float(1), clamp(float(MID_FLOOR).add(max(wMid.a, midStorm).mul(1.7)), 0, 1), outW))
          const cirSrcNear = wNear.r.mul(max(clamp(wNear.g.mul(2).sub(1), 0, 1), wNear.b.mul(0.6)))
          const cirSrcFar = wFar.r.mul(max(clamp(wFar.g.mul(2).sub(1), 0, 1), wFar.b.mul(0.6)))
          cirCoup.assign(mix(float(1), clamp(float(CIRRUS_FLOOR).add(max(cirSrcNear, cirSrcFar.mul(0.8)).mul(2.2)), 0, 1), outW))
        }

        const midAmp = uMidWeight.mul(midCoup).mul(farFade).toVar()
        const cirAmp = uCirrusWeight.mul(cirCoup).mul(farFade).toVar()

        const trans = float(1).toVar()
        const radAcc = vec3(0).toVar()
        const driftC = deps.driftTile.mul(1.35).toVar()
        const driftM = deps.driftTile.mul(1.12).toVar()
        const ev = deps.evolve.mul(0.005)
        const curlScale = uCurlAmp.mul(0.085).toVar()

        Loop({ start: 0, end: steps, type: 'int', condition: '<', name: 'cirrusStep' } as never, ({ cirrusStep }: N) => {
          If(trans.lessThan(1 - CIRRUS_OPACITY_CAP), () => { Break() })
          const along = cStart.add(float(cirrusStep).add(jitter).mul(stepDist)).toVar()
          const d = along.add(select(along.greaterThan(cGapStart), cGap, float(0))).toVar()
          If(d.greaterThan(CIRRUS_NEAR_FADE_START), () => {
            const pt = origin.add(direction.mul(d)).toVar()
            let alt: N
            let pXZ: N
            if (useF16) {
              const gPt = (cirrusGeoPointWgsl({
                pt, origXZ: origin.xz, centre: deps.centre, radius: deps.radius, invR: deps.invR,
              }) as N).toVar()
              pXZ = gPt.xy
              alt = gPt.z
            } else {
              alt = float(pt.y).toVar()
              pXZ = pt.xz.toVar()
              If(deps.invR.greaterThan(0), () => {
                const r = pt.sub(deps.centre).toVar()
                const r2 = dot(r, r).max(1e-8).toVar()
                const invR2 = inverseSqrt(r2).toVar()
                alt.assign(r2.mul(invR2).sub(deps.radius))
                const nVec = r.mul(invR2).toVar()
                const s2 = dot(nVec.xz, nVec.xz)
                pXZ.assign(origin.xz.add(nVec.xz.mul(geodesicTangentFactorNode(s2).mul(deps.radius))))
              })
            }
            const u = alt.sub(uLow).mul(uInvDepth).toVar()
            If(u.greaterThan(0).and(u.lessThan(1)), () => {
              const baseUVW = vec3(pXZ.x.mul(deps.tileScale), u.mul(0.35).add(ev), pXZ.y.mul(deps.tileScale)).toVar()
              const curlVec = deps.curlNode.sample(vec3(baseUVW.x.mul(0.55).add(driftC.x), baseUVW.y, baseUVW.z.mul(0.55).add(driftC.y))).level(float(0)).rgb.mul(2).sub(1).toVar()
              const aStep = float(0).toVar()
              if (useF16) {
                const ms = vec4(0).toVar()
                const cs = vec4(0).toVar()
                If(midAmp.greaterThan(0.002).and(u.lessThan(0.62)), () => {
                  ms.assign(deps.shapeNode.sample(vec3(
                    baseUVW.x.mul(0.75).add(driftM.x).add(curlVec.x.mul(curlScale)),
                    baseUVW.y.mul(0.8).add(0.17).add(curlVec.y.mul(curlScale.mul(0.35))),
                    baseUVW.z.mul(0.52).add(driftM.y).add(curlVec.z.mul(curlScale)),
                  )).level(float(0)))
                })
                If(cirAmp.greaterThan(0.002).and(u.greaterThan(0.26)), () => {
                  cs.assign(deps.shapeNode.sample(vec3(
                    baseUVW.x.mul(0.34).add(driftC.x).add(curlVec.x.mul(curlScale.mul(1.6))),
                    baseUVW.y.add(0.53).add(curlVec.y.mul(curlScale.mul(0.45))),
                    baseUVW.z.mul(1.18).add(driftC.y).add(curlVec.z.mul(curlScale.mul(1.3))),
                  )).level(float(0)))
                })
                aStep.assign(cirrusStepEvalF16({ ms, cs, uIn: u, midAmp, cirAmp, stepDist, d }))
              } else {
                const nearFade = smoothstep(CIRRUS_NEAR_FADE_START, CIRRUS_NEAR_FADE_END, d)
                const dens = float(0).toVar()
                If(midAmp.greaterThan(0.002).and(u.lessThan(0.62)), () => {
                  const envM = smoothstep(0, 0.16, u).mul(float(1).sub(smoothstep(0.38, 0.62, u)))
                  const mUVW = vec3(
                    baseUVW.x.mul(0.75).add(driftM.x).add(curlVec.x.mul(curlScale)),
                    baseUVW.y.mul(0.8).add(0.17).add(curlVec.y.mul(curlScale.mul(0.35))),
                    baseUVW.z.mul(0.52).add(driftM.y).add(curlVec.z.mul(curlScale)),
                  )
                  const ms = deps.shapeNode.sample(mUVW).level(float(0))
                  const band = smoothstep(0.52, 0.86, ms.r.mul(0.72).add(ms.g.mul(0.28)))
                  dens.addAssign(band.mul(envM).mul(midAmp).mul(0.00145))
                })
                If(cirAmp.greaterThan(0.002).and(u.greaterThan(0.26)), () => {
                  const envC = smoothstep(0.26, 0.52, u).mul(float(1).sub(smoothstep(0.82, 1.0, u)))
                  const cUVW = vec3(
                    baseUVW.x.mul(0.34).add(driftC.x).add(curlVec.x.mul(curlScale.mul(1.6))),
                    baseUVW.y.add(0.53).add(curlVec.y.mul(curlScale.mul(0.45))),
                    baseUVW.z.mul(1.18).add(driftC.y).add(curlVec.z.mul(curlScale.mul(1.3))),
                  )
                  const cs = deps.shapeNode.sample(cUVW).level(float(0))
                  const filament = smoothstep(0.56, 0.89, cs.r.mul(0.55).add(cs.b.mul(0.45)))
                  const wisp = smoothstep(0.35, 0.82, cs.a)
                  dens.addAssign(filament.mul(wisp.mul(0.65).add(0.35)).mul(envC).mul(cirAmp).mul(0.00185))
                })
                If(dens.greaterThan(1e-6), () => {
                  aStep.assign(float(1).sub(exp(dens.mul(stepDist).mul(-1))).mul(nearFade))
                })
              }
              If(aStep.greaterThan(1e-5), () => {
                const topShare = u.mul(0.55).add(0.45)
                const col = baseAmb.add(directCol.mul(topShare)).mul(deps.albedo)
                radAcc.addAssign(col.mul(aStep).mul(trans))
                trans.mulAssign(float(1).sub(aStep))
              })
            })
          })
        })

        const rawAlpha = float(1).sub(trans).toVar()
        const outAlpha = min(rawAlpha.mul(vis), float(CIRRUS_OPACITY_CAP)).toVar()
        If(outAlpha.greaterThan(0.0005), () => {
          const gain = outAlpha.div(rawAlpha.max(1e-4))
          out.assign(vec4(radAcc.mul(gain), outAlpha))
        })
      })
    })
    return out
  })

  const composite = (
    out: N,
    origin: N,
    direction: N,
    viewLen: N,
    relSq: N,
    b: N,
    orbitBlend: N,
    seenFrom: N,
    limbRing: N,
    jitter: N,
  ) => {
    const cir = marchCirrus(origin, direction, viewLen, relSq, b, orbitBlend, seenFrom, limbRing, jitter).toVar()
    If(cir.a.greaterThan(0.0005), () => {
      If(origin.y.lessThan(uLow), () => {
        const deckTrans = float(1).sub(out.a).max(0)
        out.assign(vec4(out.rgb.add(cir.rgb.mul(deckTrans)), out.a.add(cir.a.mul(deckTrans))))
      }).Else(() => {
        const cirTrans = float(1).sub(cir.a).max(0)
        out.assign(vec4(cir.rgb.add(out.rgb.mul(cirTrans)), cir.a.add(out.a.mul(cirTrans))))
      })
    })
  }

  return { refresh, composite }
}

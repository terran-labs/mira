/**
 * Volumetric fog (issues 328 and 357): the air between the camera and what it sees, lit by the
 * sun where the sun reaches it and dark where a ridge, a volcano, an arch or a monolith stands
 * in the way, so the light between their shadows shows as beams through the haze.
 *
 * Two things draw a beam. Sunlit air glows: the pass's own mist, and the scene's haze and fog
 * banks (weather/fog.ts) where they are thick, scatter the sun toward the eye by the
 * Henyey-Greenstein phase, strongly forward, so the beams gather round the sun and a view away
 * from it stays clear. And shadowed air is dark: the scene's haze and the sky's glow were drawn
 * as if nothing shaded the air, so the pass takes the sun's light back out of the haze that
 * lies in shadow. The glow is many times what the pass's thin mist would scatter by itself
 * (post.volumetricFogShafts), while its opacity stays the thin mist's: bright beams, and what
 * is behind them is not washed out.
 *
 * A beam is seen against a shadow. So a sight line that crosses shadow keeps the whole glow of
 * its sunlit stretches, and one through open sunlit air keeps only a look's `open` share of it:
 * the light beside a ridge's, a monolith's or an arch's shadow stands out as a beam, and an
 * open sky is not veiled. And a sight line much of whose far air lies in shadow is darkened
 * toward the sun by a look's `rays` share, whatever the haze there: the shadow of a peak shows
 * as a dark ray across the bright sky round a low sun, as it does in thin clear air.
 *
 * The steps gather toward the camera (post.volumetricFogNear), where a monolith's or an arch's
 * shadow is a few metres wide; far steps are long, where a ridge's shadow is too.
 *
 * post.volumetricFogLook chooses one of three looks (weather/shaftLooks.ts): sets of scales on
 * the sliders, every one a uniform.
 *
 * One sub-resolution pass marches each sight line in a few steps. Every step asks whether the
 * sun reaches it, of two sources: the sun shadow cascades (Environment's QualitySunShadow) for
 * what casts into them (monoliths, arches, vehicles), and the terrain shade (terrainShade.ts)
 * for the land itself, which does not. It weighs the sunlight by the Henyey-Greenstein phase
 * toward the sun and adds the sky's fill. The result is premultiplied
 * radiance and opacity, the same form as the cloud volume, so the cloud layer's depth-aware
 * filter averages it at its own resolution (cloudStrata.ts filterCloudVolume) and
 * sampleCompositeFog below brings it to full resolution: foreground edges keep their own fog.
 *
 * A quality level owns whether it runs: post.volumetricFogSteps in PRESET_TABLE is 0 below
 * Cinematic. post.volumetricFog is the preview switch (0 in production, 1 in beta). Nothing is
 * downloaded and every strength is a uniform.
 *
 * Without shadow maps (?shadows=0, a level without them, a light with no cascades yet) there
 * are no shafts to cut, so the sun's share is left out and only the sky-lit mist remains. With
 * the lens in water or lava the pass is neither drawn nor read.
 */
import { DepthTexture, GreaterEqualCompare, LessEqualCompare, Matrix4, Vector2, Vector3, type DirectionalLight, type Node, type Texture } from 'three/webgpu'
import {
  Fn, If, Loop, acos, clamp, dot, exp, float, floor, getViewPosition, inverseSqrt, ivec2, max, min, renderGroup, rtt, screenCoordinate,
  select, smoothstep, step as tslStep, texture, uniform, uniformArray, uv, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { curveFactor, limbEasedHeight } from '../../world/curve'
import { lightHandover, nightAmount } from '../../world/sky/skyMath'
import { seaLevel } from '../../world/seaLevel'
import { seaShieldDistanceNode } from '../../world/water/seaShield'
import { atmosphereValue } from '../../world/weather/params'
import { hazeNow } from '../../world/weather/fog'
import { fogValleyFalloff } from '../../../shared/previewParams'
import { shaftLook } from '../../world/weather/shaftLooks'
import { ANTI_CREPUSCULAR_SHARE, cloudShaftPhase360Node } from '../../world/weather/cloudShadowMap'
import type { SunSource } from './PostChain'
import {
  postVolumetricFog, postVolumetricFogAmbient, postVolumetricFogAnisotropy, postVolumetricFogDensity,
  postVolumetricFogDistance, postVolumetricFogHeight, postVolumetricFogNear, postVolumetricFogShade, postVolumetricFogShafts,
} from './params'

type N = any // TSL node

const hermite = (x: N, lo: N | number, invSpan: N | number): Node<'float'> => {
  if (typeof lo === 'number' && typeof invSpan === 'number' && invSpan > 0) return smoothstep(lo, lo + 1 / invSpan, x)
  const shifted = lo === 0 ? x : x.sub(lo)
  return smoothstep(0, 1, shifted.mul(invSpan))
}

/** The most cascades Environment builds (its QUALITY table); the shader has a slot for each. */
export const FOG_CASCADE_SLOTS = 4
/** Share of the sea-level density that remains at any height, so high ground still shows shafts. */
export const FOG_ALTITUDE_FLOOR = 0.2
/** The phase toward the sun is capped at a look's phaseCap, never above this: looking into the sun must not flood the frame. */
export const FOG_PHASE_CAP = 1.2
/** Shadowed air darkens a sight line by at most a look's troughMost, never above this, and off to the side of the sun by at least the floor's share of its depth toward it. */
export const FOG_SHADE_MOST = 0.9, FOG_SHADE_FLOOR = 0.3
/**
 * Share of the scene's own haze and fog banks that glows in the sun on top of how the scene drew
 * them: thick valley mist carries the brightest beams. It is not multiplied by the glow slider,
 * which is for the pass's thin mist: a fog bank at dawn must not go white.
 */
export const FOG_HAZE_GLOW = 0.5
/** Share of a sight line's glowing air that must lie in shadow for its sunlit stretches to glow in full. */
export const FOG_BEAM_KNEE = 0.3
/** Shares of a sight line's far air in shadow between which a dark ray goes from nothing to its full depth. */
export const FOG_RAY_FROM = 0.12, FOG_RAY_TO = 0.7
/**
 * A dark ray is a shadow seen from outside it, across sunlit air. Shade counts in full once the
 * sight line has crossed this share of the reach in sunlight, and at FOG_RAY_INSIDE of that
 * before: the shade the camera itself stands in does not dull its whole view.
 */
export const FOG_RAY_LIT_FIRST = 0.05, FOG_RAY_INSIDE = 0.4
/** A dark ray's depth over land and sea, as a share of its depth across the sky: the land's shadow already darkens the ground. */
export const FOG_RAY_ON_SURFACE = 0.2
/** The land's shadow top is softened by this share of a step's length, so a long far step does not flip between sun and shade from one pixel to the next. */
export const FOG_SHADE_STEP_SOFT = 0.3
/**
 * Share of its sunlit glow a sight line keeps, for the share of its glowing air that lies in
 * shadow: `open` with none, rising to all of it by FOG_BEAM_KNEE.
 */
export function beamShare(shadowed: number, open: number): number {
  const o = Number.isFinite(open) ? Math.min(1, Math.max(0, open)) : 1
  const t = Math.min(1, Math.max(0, (Number.isFinite(shadowed) ? shadowed : 0) / FOG_BEAM_KNEE))
  return o + (1 - o) * t * t * (3 - 2 * t)
}
/** The glow one sight line may add, in scene radiance: a slider at its top must not white the frame out. */
export const FOG_GLOW_MOST = 24
/** Metres over which the air goes from the land's shadow to sunlight at the shadow's top: a soft shaft edge. */
export const TERRAIN_SHADE_SOFT = 5
/** How fast a low resolution sample loses weight as its distance departs from the pixel's (per unit of relative difference). */
export const FOG_EDGE_SHARPNESS = 40
/** Shadow map texels from a cascade's edge inside which the next cascade is used instead. */
const CASCADE_EDGE = 0.01

/** March steps and resolution scale the graph is built with, from the resolved settings. 0 steps is off. */
export function volumetricFogSpec(on: number, steps: number, scale: number): { steps: number; scale: number } {
  const wanted = Number.isFinite(steps) ? Math.round(steps) : 0
  if (!(on > 0) || wanted <= 0) return { steps: 0, scale: 0.3 }
  const s = Number.isFinite(scale) ? scale : 0.3
  return { steps: Math.max(8, Math.min(24, wanted)), scale: Math.max(0.25, Math.min(0.35, Math.round(s * 20) / 20)) }
}

/**
 * Henyey-Greenstein phase for the cosine of the angle between the sight line and the way to the
 * sun. g 0 scatters evenly, toward 1 it scatters forward. Integrates to 1 over the sphere.
 */
export function henyeyGreenstein(cosine: number, g: number): number {
  const k = Number.isFinite(g) ? Math.max(-0.95, Math.min(0.95, g)) : g > 0 ? 0.95 : 0
  const c = Number.isFinite(cosine) ? Math.max(-1, Math.min(1, cosine)) : 0
  const base = Math.max(1 + k * k - 2 * k * c, 1e-4)
  return (1 - k * k) / (4 * Math.PI * base * Math.sqrt(base))
}

/**
 * Where the march's step boundaries stand, as shares of the sight line: `steps + 1` values from
 * 0 to 1, never decreasing. `near` 1 spaces them evenly; above 1 they gather toward the camera.
 */
export function marchShare(index: number, steps: number, near: number): number {
  const n = Math.max(1, steps), k = Number.isFinite(near) ? Math.min(3, Math.max(1, near)) : 1
  return Math.min(1, Math.max(0, index / n)) ** k
}

/** The fog's extinction per metre at a height above the sea: densest at the sea, thinning to the floor share. */
export function fogDensityAt(above: number, density: number, falloff: number): number {
  const h = Math.max(0, above) / Math.max(1, falloff)
  return Math.max(0, density) * (FOG_ALTITUDE_FLOOR + (1 - FOG_ALTITUDE_FLOOR) * Math.exp(-h))
}

/**
 * The solar shafts fade with the sun even when the scene light turns toward the moon. When it
 * turns, the light's height jumps from under the horizon to high in the sky: the handover weight
 * starts the moon's share from nothing, so the shafts never appear in one frame (#415).
 */
export function fogSunShaftShare(sunY: number, lightY: number): number {
  if (!Number.isFinite(sunY) || !Number.isFinite(lightY)) return 0
  return (1 - nightAmount(sunY)) * Math.max(0, Math.min(1, lightY * 12)) * lightHandover(sunY)
}

/**
 * How much of the pass shows: 0 to 1. `submerged` is how far the lens is in a liquid (0 in air),
 * `fade` the governor's post fade. Any non-finite input reads as nothing drawn.
 */
export function volumetricFogAmount(strength: number, fade: number, submerged: number): number {
  const amount = strength * fade * (1 - Math.min(1, Math.max(0, submerged)))
  return Number.isFinite(amount) ? Math.min(1, Math.max(0, amount)) : 0
}

/** The sun's shadow as the fog reads it: Environment's cascade node, reached through its light. */
interface CascadeShadow { matrix: Matrix4; bias: number; map?: { depthTexture?: Texture | null } | null }
interface CascadeNode { enabled?: { value: boolean }; lights?: { shadow?: CascadeShadow }[] }

/**
 * The cascades usable this frame: none while shadows are off, the node has not been set up, or
 * a map is missing. Cascades are used in order, so the count stops at the first gap.
 */
export function usableCascades(light: DirectionalLight | null, shadowsEnabled: boolean, out: CascadeShadow[] = []): CascadeShadow[] {
  out.length = 0
  const node = (light?.shadow as unknown as { shadowNode?: CascadeNode } | undefined)?.shadowNode
  if (!light?.castShadow || !shadowsEnabled || !node || node.enabled?.value === false) return out
  for (const cascade of node.lights ?? []) {
    const shadow = cascade.shadow
    const map = shadow?.map?.depthTexture as (Texture & { image?: { width?: number } }) | null | undefined
    if (!shadow || !map || !((map.image?.width ?? 0) > 1) || out.length >= FOG_CASCADE_SLOTS) break
    out.push(shadow)
  }
  return out
}

/**
 * The sub-resolution fog at full resolution (premultiplied rgba), weighted toward the low
 * resolution samples that stand as far from the camera as this pixel does, so a vehicle, a
 * monolith's edge or a ridge against the sky keeps its own fog and not its neighbour's.
 *
 * Distances are compared up to the fog's reach only: past it the fog is the same whatever is
 * there, so far ridges and the sky share samples. The weights never reach zero. A pixel none of
 * whose four samples match it (a thin spire between two columns) takes the nearest match, where
 * a hard cut-off would leave it with no fog at all: a dark block on the silhouette.
 */
const fogBilateralWeightF16 = wgslFn(`
fn fogBilateralWeightF16(dist : f32, here : f32, scale : f32, wx : f32, wy : f32) -> f32 {
  let diff = abs(dist - here) * scale;
  let alike = 1.0h / (f16(min(diff, 60000.0)) + 0.02h);
  let w = (f16(wx) * f16(wy) + 0.001h) * alike;
  return f32(w);
}
`)

const fogBilateralResolveF16 = wgslFn(`
fn fogBilateralResolveF16(sum : vec4<f32>, weights : f32, visibility : f32) -> vec4<f32> {
  let invW = 1.0h / max(f16(min(weights, 60000.0)), 0.0001h);
  let scale = invW * f16(visibility);
  return vec4<f32>(vec4<f16>(min(sum, vec4<f32>(60000.0))) * scale);
}
`)

const fogHgPhaseF16 = wgslFn(`
fn fogHgPhaseF16(cosine : f32, gIn : f32, phaseCap : f32) -> f32 {
  let g = f16(gIn);
  let g2 = g * g;
  let base = max(1.0h + g2 - g * f16(cosine) * 2.0h, 0.0001h);
  let invSqrtBase = inverseSqrt(base);
  let phase = (1.0h - g2) * invSqrtBase * invSqrtBase * invSqrtBase * ${ (1 / (4 * Math.PI)).toFixed(6) }h;
  return f32(min(phase, f16(phaseCap)));
}
`)

export function sampleCompositeFog(volume: N, depth: N, projInv: N, visibility: N): N {
  const reach = uniform(600).setGroup(renderGroup).onRenderUpdate(() => Math.max(20, postVolumetricFogDistance.value))
  return Fn((_: unknown[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const p = uv()
    const out = vec4(0).toVar()
    // Uniform guard skips volume + 5 depth fetches and bilateral upsample whenever fog is faded out.
    If(visibility.greaterThan(0.0005), () => {
      const quick = volume.sample(p).level(float(0)).toVar()
      If(quick.a.greaterThan(0.0005).or(max(quick.r, max(quick.g, quick.b)).greaterThan(0.0005)), () => {
        const size = vec2(volume.size()).toVar()
        const invSize = vec2(1).div(size).toVar()
        const pixel = p.mul(size).sub(0.5).toVar(), cell = floor(pixel).toVar(), fraction = pixel.sub(cell).toVar()
        const d0 = depth.sample(p).level(float(0)).r.toVar()
        const u0 = cell.x.add(0.5).mul(invSize.x).toVar(), u1 = u0.add(invSize.x).toVar()
        const v0 = cell.y.add(0.5).mul(invSize.y).toVar(), v1 = v0.add(invSize.y).toVar()
        const tap00 = vec2(u0, v0), tap10 = vec2(u1, v0), tap01 = vec2(u0, v1), tap11 = vec2(u1, v1)
        const d00 = depth.sample(tap00).level(float(0)).r.toVar()
        const d10 = depth.sample(tap10).level(float(0)).r.toVar()
        const d01 = depth.sample(tap01).level(float(0)).r.toVar()
        const d11 = depth.sample(tap11).level(float(0)).r.toVar()
        // Open-sky interior has identical far depth across all 5 samples (every distance clamps
        // to reach), so bilateral weights are uniform and hardware bilinear matches cleanly.
        const allSky = d0.greaterThanEqual(0.99995).and(min(min(d00, d10), min(d01, d11)).greaterThanEqual(0.99995))
        If(allSky, () => {
          out.assign(quick.mul(visibility))
        }).Else(() => {
          // Sky samples (d >= 0.99995) and distant geometry (vSq >= reach^2) always clamp to reach:
          // skip getViewPosition on sky and skip sqrt() on all distant terrain/ocean past reach.
          const reachSq = reach.mul(reach).toVar()
          const within = (at: N, d: N): N => Fn(() => {
            const dist = reach.toVar()
            If(d.lessThan(0.99995), () => {
              const v = getViewPosition(at, d, projInv).toVar()
              const vSq = dot(v, v).toVar()
              If(vSq.lessThan(reachSq), () => {
                dist.assign(vSq.sqrt())
              })
            })
            return dist
          })()
          const here = within(p, d0).toVar()
          const scale = float(FOG_EDGE_SHARPNESS).div(here.max(1)).toVar()
          const fx1 = fraction.x.oneMinus().toVar(), fy1 = fraction.y.oneMinus().toVar()
          const sum = vec4(0).toVar(), weights = float(0).toVar()
          // Roll all 4 bilateral taps into one Loop body (matching sampleCompositeCloud) instead of
          // inlining 4 full copies of getViewPosition + dot + sqrt into PostChain's full-res shader.
          Loop(4, ({ i }) => {
            const i0 = i.equal(0)
            const i1 = i.equal(1)
            const i2 = i.equal(2)
            const tap = select(i0, tap00, select(i1, tap10, select(i2, tap01, tap11))).toVar()
            const td = select(i0, d00, select(i1, d10, select(i2, d01, d11))).toVar()
            const wx = select(i0.or(i2), fx1, fraction.x)
            const wy = select(i0.or(i1), fy1, fraction.y)
            const tapDist = within(tap, td)
            const weight = useF16
              ? (fogBilateralWeightF16({ dist: tapDist, here, scale, wx, wy }) as N).toVar()
              : wx.mul(wy).add(0.001).mul(float(1).div(tapDist.sub(here).abs().mul(scale).add(0.02))).toVar()
            sum.addAssign(volume.sample(tap).level(float(0)).mul(weight)); weights.addAssign(weight)
          })
          out.assign(useF16
            ? fogBilateralResolveF16({ sum, weights, visibility })
            : sum.mul(float(1).div(weights.max(1e-6))).mul(visibility))
        })
      })
    })
    return out
  })().toVar()
}

export interface VolumetricFogInputs {
  /** The shadow-casting sun or moon, or null: then there are no shafts. */
  light(): DirectionalLight | null
  /** renderer.shadowMap.enabled and the reversed depth setting, read live. */
  shadowsEnabled(): boolean
  reversedDepth: boolean
  /** 0 to 1: the governor's fade times how far the lens is out of any liquid. */
  amount: N
  /** Optional 2D cloud shadow map visibility callback (active only when shafts360 is true). */
  cloudVisibility?: (world: N) => N
  /** 360-degree dual-lobe crepuscular & anti-crepuscular shafts (false emits exact legacy shader). */
  shafts360?: boolean
}

export function volumetricFog(
  depth: N,
  camera: { projInv: N; camWorld: N; camPos: N },
  source: SunSource,
  inputs: VolumetricFogInputs,
  options: { steps: number; scale: number },
): N {
  const marchSteps = Math.max(8, Math.min(24, Math.round(options.steps)))

  // The cascades, refreshed once per render before any of these uniforms upload: each slot's
  // depth texture is swapped for the live one (a level change rebuilds the cascades), with its
  // matrix and bias. A slot with no cascade keeps a 1x1 stand-in and is never read.
  const slots = Array.from({ length: FOG_CASCADE_SLOTS }, () => {
    const standIn = new DepthTexture(1, 1)
    standIn.name = 'Fog shadow stand-in'
    standIn.compareFunction = inputs.reversedDepth ? GreaterEqualCompare : LessEqualCompare
    return { standIn, map: texture(standIn) as N, matrix: new Matrix4(), bias: 0, size: new Vector2(1, 1) }
  })
  let cascadeCount = 0
  let syncedRender = -1
  const cascadeScratch: CascadeShadow[] = []
  const haze = { density: 0, height: 70, sea: 0 }
  const paramsState = {
    density: 0, invFalloff: 1, reach: 600, invRayLitFirst: 1 / (600 * FOG_RAY_LIT_FIRST), invReach55: 1 / (600 * 0.55),
    shafts: 1, shadeDepth: 1, fill: 1,
    trough: 1, troughMost: FOG_SHADE_MOST, rays: 0, open: 1, phaseCap: FOG_PHASE_CAP, near: 1, tint: new Vector3(1, 1, 1),
    g: 0, invPeak: 1, sea: 0, hazeDensity: 0, hazeInvHeight: 1 / 70, valleySlope: -1 / 12, invR: 0, radius: 1e6,
  }
  const stepShareValues = Array.from({ length: marchSteps }, (_, i) => (i + 1) / marchSteps)
  let lastNearForShares = 1
  const sync = (frame?: { renderId?: number }) => {
    const id = frame?.renderId ?? -2
    if (id === syncedRender) return
    syncedRender = id
    const cascades = usableCascades(inputs.light(), inputs.shadowsEnabled(), cascadeScratch)
    cascadeCount = cascades.length
    // The land's shadow follows the light the fog is lit by; swept only while the sun's share shows.
    const toLight = source.lightDirection ?? source.sunDirection
    if (cascadeCount > 0 && toLight.y > 0) source.terrainShade?.refresh(toLight)
    for (let i = 0; i < FOG_CASCADE_SLOTS; i++) {
      const slot = slots[i], cascade = cascades[i]
      const map = cascade?.map?.depthTexture ?? slot.standIn
      if (slot.map.value !== map) slot.map.value = map
      if (cascade) {
        slot.matrix.copy(cascade.matrix)
        slot.bias = cascade.bias
        const img = (map as Texture & { image?: { width?: number; height?: number } }).image
        slot.size.set(Math.max(1, img?.width ?? 1), Math.max(1, img?.height ?? 1))
      } else {
        slot.size.set(1, 1)
      }
    }
    const air = Math.min(1.5, Math.max(0, atmosphereValue()))
    // A look scales the sliders (weather/shaftLooks.ts).
    const look = shaftLook()
    paramsState.density = postVolumetricFogDensity.value * postVolumetricFog.value * air * look.mist
    paramsState.invFalloff = 1 / Math.max(1, postVolumetricFogHeight.value)
    paramsState.reach = Math.max(20, postVolumetricFogDistance.value)
    paramsState.invRayLitFirst = 1 / (paramsState.reach * FOG_RAY_LIT_FIRST)
    paramsState.invReach55 = 1 / (paramsState.reach * 0.55)
    paramsState.shafts = Math.max(0, postVolumetricFogShafts.value * look.glow)
    paramsState.shadeDepth = postVolumetricFogShade.value
    paramsState.fill = postVolumetricFogAmbient.value * look.fill
    paramsState.trough = Math.max(0, look.trough)
    paramsState.troughMost = Math.min(FOG_SHADE_MOST, Math.max(0, look.troughMost))
    paramsState.rays = Math.min(1, Math.max(0, look.rays))
    paramsState.open = Math.min(1, Math.max(0, look.open))
    paramsState.phaseCap = Math.min(FOG_PHASE_CAP, Math.max(0.05, look.phaseCap))
    const nearVal = Math.min(3, Math.max(1, postVolumetricFogNear.value))
    paramsState.near = nearVal
    if (nearVal !== lastNearForShares) {
      lastNearForShares = nearVal
      const invSteps = 1 / marchSteps
      for (let i = 0; i < marchSteps; i++) stepShareValues[i] = Math.pow((i + 1) * invSteps, nearVal)
    }
    paramsState.tint.set(look.tint[0], look.tint[1], look.tint[2])
    const gv = Math.max(-0.95, Math.min(0.95, postVolumetricFogAnisotropy.value + look.forward))
    paramsState.g = gv
    // The phase straight at the sun, for the share of it a sight line has.
    paramsState.invPeak = 1 / Math.min(paramsState.phaseCap, (1 + gv) / ((1 - gv) * (1 - gv) * 4 * Math.PI))
    paramsState.sea = seaLevel()
    hazeNow(haze)
    paramsState.hazeDensity = haze.density
    paramsState.hazeInvHeight = 1 / Math.max(1, haze.height)
    paramsState.valleySlope = -1 / Math.max(1, fogValleyFalloff.value)
    const cf = curveFactor()
    paramsState.invR = cf
    paramsState.radius = 1 / Math.max(cf, 1e-6)
  }
  const synced = <T,>(initial: T, read: () => T): N =>
    (uniform(initial as never) as N).setGroup(renderGroup).onRenderUpdate((frame: { renderId?: number }) => { sync(frame); return read() })
  const count = synced(0, () => cascadeCount)
  const matrices = slots.map(slot => synced(slot.matrix, () => slot.matrix))
  const biases = slots.map(slot => synced(0, () => slot.bias))
  const sizes = slots.map(slot => synced(slot.size, () => slot.size))

  // A look scales the sliders (weather/shaftLooks.ts): all uniforms, so a change of look builds nothing.
  const density = synced(0, () => paramsState.density)
  const invFalloff = synced(1, () => paramsState.invFalloff)
  const reach = synced(600, () => paramsState.reach)
  const invRayLitFirst = synced(1 / (600 * FOG_RAY_LIT_FIRST), () => paramsState.invRayLitFirst)
  const invReach55 = synced(1 / (600 * 0.55), () => paramsState.invReach55)
  const shafts = synced(1, () => paramsState.shafts)
  const shadeDepth = synced(1, () => paramsState.shadeDepth)
  const trough = synced(1, () => paramsState.trough)
  const troughMost = synced(FOG_SHADE_MOST, () => paramsState.troughMost)
  const rays = synced(0, () => paramsState.rays)
  const open = synced(1, () => paramsState.open)
  const phaseCap = synced(FOG_PHASE_CAP, () => paramsState.phaseCap)
  const fill = synced(1, () => paramsState.fill)
  const g = synced(0, () => paramsState.g)
  const invPeak = synced(1, () => paramsState.invPeak)
  const stepSharesNode: N = (uniformArray(stepShareValues, 'float') as N).setGroup(renderGroup).onRenderUpdate((frame: { renderId?: number }) => { sync(frame); return stepShareValues })
  const tint = synced(paramsState.tint, () => paramsState.tint)
  const sea = synced(0, () => paramsState.sea)
  // The scene's own height haze, as its fog node reads it (weather/fog.ts hazeNow).
  const valleySlope = synced(-1 / 12, () => paramsState.valleySlope)
  const hazeDensity = synced(0, () => paramsState.hazeDensity)
  const hazeInvHeight = synced(1 / 70, () => paramsState.hazeInvHeight)
  const banks = source.fogBanks?.input
  const invR = synced(0, () => paramsState.invR)
  const radius = synced(1e6, () => paramsState.radius)
  const towardLight = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup).onRenderUpdate((_frame, self) => {
    self.value.copy(source.lightDirection ?? source.sunDirection)
  })
  const sunlight = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((_frame, self) => {
    const c = source.sunColor; self.value.set(c?.r ?? 0, c?.g ?? 0, c?.b ?? 0)
  })
  const lightUp = synced(0, () => fogSunShaftShare(source.sunDirection.y, (source.lightDirection ?? source.sunDirection).y))
  const skylight = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((_frame, self) => {
    const c = source.horizonColor; self.value.set(c?.r ?? 0, c?.g ?? 0, c?.b ?? 0)
  })

  /** One of nine start offsets per pixel, each once in every 3x3 block (as cloudStrata.ts). */
  const marchOffset = (): N => {
    const cell = floor(screenCoordinate.xy).toVar()
    const third = (v: N): N => { const u = v.toVar(); return u.sub(floor(u.mul(1 / 3)).mul(3)) }
    const x = third(cell.x).toVar(), y = third(cell.y).toVar()
    return third(x.add(y)).mul(3).add(third(x.add(y.mul(2)))).add(0.5).mul(1 / 9)
  }

  const shade = source.terrainShade
  const volume = (at?: N, surfaceView?: N): N => Fn((_: unknown[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const isWebGPU = Boolean(builder?.renderer?.backend?.isWebGPUBackend && typeof builder?.enableDirective === 'function')
    const hasCompare = builder?.renderer?.hasCompatibility?.('depthTextureCompare') !== false
    const useDirectLoad = isWebGPU && !hasCompare
    const out = vec4(0, 0, 0, 0).toVar()
    const canShade = count.greaterThan(0.5).and(lightUp.greaterThan(0)).toVar()
    If(density.greaterThan(1e-7).or(hazeDensity.greaterThan(1e-7).and(canShade)).and(inputs.amount.greaterThan(0.001)), () => {
      const p = at ?? uv()
      const view = surfaceView ?? getViewPosition(p, depth.sample(p).level(float(0)).r, camera.projInv).toVar()
      const viewLenSq = dot(view, view).max(1e-8).toVar()
      const invViewLen = inverseSqrt(viewLenSq).toVar()
      const direction = camera.camWorld.mul(vec4(view.mul(invViewLen), 0)).xyz.toVar()
      const origin = camera.camPos
      // The air ends at the sea. The water writes no depth, so over the open ocean the buffer holds the
      // seabed or, past the bed's own horizon, the far plane: a sky's worth of lit fog over the water (#414).
      const viewLen = min(viewLenSq.mul(invViewLen), seaShieldDistanceNode(origin.y, direction.y)).toVar()
      const end = min(viewLen, reach).toVar()
      const cosine = dot(direction, towardLight).toVar()
      // Hard OFF-path: when shafts360 is false, emit the exact legacy single-lobe HG phase shader.
      const phase = inputs.shafts360
        ? cloudShaftPhase360Node(cosine, g, phaseCap, float(ANTI_CREPUSCULAR_SHARE)).toVar()
        : useF16
          ? (fogHgPhaseF16({ cosine, gIn: g, phaseCap }) as N).toVar()
          : (() => {
              const g2 = g.mul(g).toVar()
              const base = float(1).add(g2).sub(g.mul(cosine).mul(2)).max(1e-4).toVar()
              const invSqrtBase = inverseSqrt(base).toVar()
              return float(1).sub(g2).mul(invSqrtBase).mul(invSqrtBase).mul(invSqrtBase).mul(1 / (4 * Math.PI)).min(phaseCap).toVar()
            })()
      // Skip all shadow-cascade lookups and haze darkening when shadows are off or sun shafts are zero.
      const hasShadow = canShade
      // Without shadow maps there is nothing to cut the light into shafts: leave the sun out.
      const sunTerm = sunlight.mul(tint).mul(phase).mul(lightUp).mul(hasShadow.select(1, 0)).toVar()
      const skyTerm = skylight.mul(fill).toVar()
      const originYPlusR = origin.y.add(radius).toVar()
      // Hoist ray-horizontal invariants out of the march loop so curved-world inverse projection
      // skips radial.xz.length() (sqrt) and 2 divisions on every step, and skip them on flat worlds.
      const dirHorizLen = float(0).toVar()
      const dirHorizUnit = vec2(0, 0).toVar()
      If(invR.greaterThan(0), () => {
        const dirHorizSq = dot(direction.xz, direction.xz).toVar()
        const invDirHoriz = inverseSqrt(dirHorizSq.max(1e-10)).toVar()
        dirHorizLen.assign(dirHorizSq.mul(invDirHoriz))
        dirHorizUnit.assign(direction.xz.mul(invDirHoriz))
      })
      const hasVolume = density.greaterThan(1e-7).toVar()
      const hasHaze = hazeDensity.greaterThan(1e-7).toVar()
      const negInvFalloff = invFalloff.negate().toVar()
      const negHazeInvHeight = hazeInvHeight.negate().toVar()
      const banksActive = banks ? banks.detail.greaterThan(0.5).and(banks.weights.x.add(banks.weights.y).greaterThan(0)).toVar() : null
      const negInvBankHeight = banks ? (banks.invHeight ? banks.invHeight.min(1).negate() : float(-1).div(banks.height.max(1))).toVar() : null
      const transmission = float(1).toVar(), radiance = vec3(0).toVar(), shaded = float(0).toVar()
      const glowLit = float(0).toVar(), glowAll = float(0).toVar()
      const farShaded = float(0).toVar(), litSoFar = float(0).toVar()
      // Step boundaries at end * (i / steps) ^ near: short steps by the camera, long ones far off.
      // Each step is sampled at a point inside it that differs from pixel to pixel.
      const offset = marchOffset().toVar()
      const from = float(0).toVar()
      // Precomputed CPU step shares eliminate marchSteps (16-24) GPU pow() calls per pixel.
      Loop({ start: 0, end: marchSteps, type: 'int' }, ({ i }: N) => {
        const to = (end.mul(stepSharesNode.element(i)) as N).toVar() as N
        const step = to.sub(from).toVar()
        const distance = from.add(step.mul(offset)).toVar()
        // Where this step stands in the world the shadow maps were drawn in. A round planet is
        // only drawn bent (curve.ts): shadows, heights and the sea are the flat world's. So the
        // step is taken off the sphere under the camera, the inverse of the bend: its height is
        // its distance from the sphere, its ground distance the arc under it.
        const world = vec3(0, 0, 0).toVar()
        const stepAngle = float(0).toVar()
        If(invR.greaterThan(0), () => {
          const across = dirHorizLen.mul(distance).toVar()
          const radialY = originYPlusR.add(direction.y.mul(distance)).toVar()
          const lenSq = across.mul(across).add(radialY.mul(radialY)).max(1e-8).toVar()
          const invLen = inverseSqrt(lenSq).toVar()
          const length: N = lenSq.mul(invLen)
          const arc = acos(radialY.mul(invLen).clamp(-1, 1)).mul(radius).toVar()
          stepAngle.assign(arc.mul(invR))
          world.assign(vec3(
            origin.x.add(dirHorizUnit.x.mul(arc)),
            length.sub(radius),
            origin.z.add(dirHorizUnit.y.mul(arc)),
          ))
        }).Else(() => {
          world.assign(origin.add(direction.mul(distance)))
        })
        const above = max(world.y.sub(sea), 0).toVar()
        const sigma = float(0).toVar()
        If(hasVolume, () => {
          If(above.lessThanEqual(0.001), () => {
            sigma.assign(density)
          }).Else(() => {
            const fallArg = above.mul(negInvFalloff).toVar()
            If(fallArg.greaterThan(-12), () => {
              sigma.assign(density.mul(float(FOG_ALTITUDE_FLOOR).add(exp(fallArg).mul(1 - FOG_ALTITUDE_FLOOR))))
            }).Else(() => {
              sigma.assign(density.mul(FOG_ALTITUDE_FLOOR))
            })
          })
        })
        const lit = float(1).toVar()
        If(hasShadow, () => {
          if (shade) {
            // The shadow's top now, between the last two sweeps: the shafts move with the ground's shadow (terrainShade.ts).
            // The step's height is drawn, the shadow's top the flat land's: lower the top as the outline
            // ease draws that land (#607, curve.ts), at this step's angle round the planet.
            const ceiling = limbEasedHeight(shade.ceiling(world), stepAngle).toVar()
            const soft = max(float(TERRAIN_SHADE_SOFT), step.mul(FOG_SHADE_STEP_SOFT)).toVar()
            const yRel = world.y.sub(ceiling).toVar()
            // Most march steps lie completely above the ridge shadow (lit stays 1) or deep below it (lit = 0).
            If(yRel.lessThan(soft), () => {
              If(yRel.greaterThan(soft.negate()), () => {
                const t = yRel.add(soft).div(soft.mul(2)).toVar()
                lit.assign(t.mul(t).mul(float(3).sub(t.mul(2))))
              }).Else(() => {
                lit.assign(0)
              })
            })
          }
          // Skip all 4 shadow-cascade matrix transforms and texture compares when terrain shade is already 0.
          If(lit.greaterThan(0.001), () => {
            const found = float(0).toVar()
            const world4 = vec4(world, 1).toVar()
            for (let i = 0; i < FOG_CASCADE_SLOTS; i++) {
              If(found.lessThan(0.5).and(count.greaterThan(i + 0.5)), () => {
                const c = matrices[i].mul(world4).xyz.toVar()
                const inside = c.x.greaterThan(CASCADE_EDGE).and(c.x.lessThan(1 - CASCADE_EDGE))
                  .and(c.y.greaterThan(CASCADE_EDGE)).and(c.y.lessThan(1 - CASCADE_EDGE))
                  .and(c.z.greaterThan(0)).and(c.z.lessThan(1))
                If(inside, () => {
                  // The same lookup three's ShadowNode makes: y flipped, bias toward the light.
                  const z = inputs.reversedDepth ? c.z.sub(biases[i]) : c.z.add(biases[i])
                  if (useDirectLoad) {
                    const sz = sizes[i]
                    const texel = clamp(floor(vec2(c.x, c.y.oneMinus()).mul(sz) as N) as N, vec2(0), sz.sub(1) as N) as N
                    const sampled = slots[i].map.load(ivec2(texel)).r
                    lit.mulAssign(inputs.reversedDepth ? tslStep(sampled, z) : tslStep(z, sampled))
                  } else {
                    lit.mulAssign(slots[i].map.sample(vec2(c.x, c.y.oneMinus())).compare(z))
                  }
                  found.assign(1)
                })
              })
            }
          })
          // 360-degree cloud-occluded crepuscular & anti-crepuscular shafts via the 1-read 2D CloudShadowMap.
          if (inputs.shafts360 && inputs.cloudVisibility) {
            If(lit.greaterThan(0.001), () => {
              lit.mulAssign(inputs.cloudVisibility!(world))
            })
          }
        })
        const alpha = float(0).toVar()
        If(hasVolume.and(sigma.greaterThan(1e-7)), () => {
          alpha.assign(float(1).sub(exp(sigma.mul(step).negate())))
        })
        // The haze the scene drew here, by the same profiles its fog node integrates: the height
        // haze and, where a bank lies, the bank. In the sun it glows with the pass's own mist;
        // in shadow it is what the trough is cut from.
        const drawn = float(0).toVar()
        If(hasHaze, () => {
          If(above.lessThanEqual(0.001), () => {
            drawn.addAssign(hazeDensity)
          }).Else(() => {
            const hArg = above.mul(negHazeInvHeight).toVar()
            If(hArg.greaterThan(-12), () => {
              drawn.addAssign(hazeDensity.mul(exp(hArg)))
            })
          })
        })
        if (banks && banksActive && negInvBankHeight) {
          If(banksActive.and(banks.weights.y.greaterThan(1e-5).or(above.mul(negInvBankHeight).greaterThan(-12))), () => {
            const bank = banks.map.sample(world.xz.mul(banks.invSize).add(0.5)).level(float(0)).toVar()
            const w1 = banks.weights.x.mul(bank.r).toVar()
            If(w1.greaterThan(1e-5), () => {
              If(above.lessThanEqual(0.001), () => {
                drawn.addAssign(w1)
              }).Else(() => {
                const bArg = above.mul(negInvBankHeight).toVar()
                If(bArg.greaterThan(-12), () => { drawn.addAssign(w1.mul(exp(bArg))) })
              })
            })
            const w2 = banks.weights.y.mul(bank.g).toVar()
            If(w2.greaterThan(1e-5), () => {
              const vAbove = max(above.sub(bank.b), 0).toVar()
              If(vAbove.lessThanEqual(0.001), () => {
                drawn.addAssign(w2)
              }).Else(() => {
                const vArg = vAbove.mul(valleySlope).toVar()
                If(vArg.greaterThan(-12), () => { drawn.addAssign(w2.mul(exp(vArg))) })
              })
            })
          })
        }
        // Clear air (no mist, no haze, no bank at this step) skips the haze glow's exp().
        const hazeGlow = float(0).toVar()
        If(drawn.greaterThan(1e-7), () => {
          hazeGlow.assign(float(1).sub(exp(drawn.mul(step).negate())).mul(FOG_HAZE_GLOW))
        })
        const glowing = alpha.mul(shafts).add(hazeGlow).mul(transmission).toVar()
        glowLit.addAssign(glowing.mul(lit))
        glowAll.addAssign(glowing)
        // Only what is in shadow counts toward the dark ray and the trough.
        If(lit.lessThan(0.999), () => {
          const outside = float(1).toVar()
          const outT = litSoFar.mul(invRayLitFirst).toVar()
          If(outT.lessThan(1), () => {
            If(outT.greaterThan(0), () => {
              outside.assign(outT.mul(outT).mul(float(3).sub(outT.mul(2))).mul(1 - FOG_RAY_INSIDE).add(FOG_RAY_INSIDE))
            }).Else(() => {
              outside.assign(FOG_RAY_INSIDE)
            })
          })
          const litInv = lit.oneMinus().toVar()
          farShaded.addAssign(glowing.mul(litInv).mul(outside))
          shaded.addAssign(litInv.mul(drawn.add(sigma)).mul(step))
        })
        litSoFar.addAssign(lit.mul(step))
        If(hasVolume, () => {
          radiance.addAssign(skyTerm.mul(alpha).mul(transmission))
          transmission.mulAssign(float(1).sub(alpha))
        })
        from.assign(to)
      })
      // The sunlit air's glow: all of it where the sight line also crosses shadow, a look's open share where it does not.
      If(hasShadow.and(glowLit.greaterThan(1e-6)), () => {
        const share = open.toVar()
        If(glowLit.lessThan(glowAll), () => {
          const crossed = float(1).sub(glowLit.div(glowAll.max(1e-6))).toVar()
          If(crossed.greaterThanEqual(FOG_BEAM_KNEE), () => {
            share.assign(1)
          }).Else(() => {
            share.assign(open.add(open.oneMinus().mul(hermite(crossed, 0, 1 / FOG_BEAM_KNEE))))
          })
        })
        radiance.addAssign(sunTerm.mul(glowLit).mul(share))
      })
      // Shadowed air takes back sunlight the sky and the scene's haze were drawn with: most toward
      // the sun, where that light is strongest, and never all of it.
      const darken = float(0).toVar()
      If(shaded.greaterThan(1e-5).or(farShaded.greaterThan(1e-6)), () => {
        const sunShare = phase.mul(invPeak).toVar()
        const troughTerm = float(0).toVar()
        If(shaded.greaterThan(1e-5), () => {
          const towardSun = sunShare.max(FOG_SHADE_FLOOR)
          troughTerm.assign(float(1).sub(exp(shaded.mul(trough).negate())).mul(towardSun))
        })
        const ray = float(0).toVar()
        If(hasShadow.and(rays.greaterThan(0.001)).and(farShaded.greaterThan(1e-6)), () => {
          const rayFrac = farShaded.div(glowAll.max(1e-6)).toVar()
          If(rayFrac.greaterThan(FOG_RAY_FROM), () => {
            const onSky = float(FOG_RAY_ON_SURFACE).toVar()
            const skyLo = reach.mul(0.95).toVar()
            If(viewLen.greaterThan(skyLo), () => {
              If(viewLen.lessThan(reach.mul(1.5)), () => {
                onSky.assign(hermite(viewLen, skyLo, invReach55).mul(1 - FOG_RAY_ON_SURFACE).add(FOG_RAY_ON_SURFACE))
              }).Else(() => {
                onSky.assign(1)
              })
            })
            const rayFade = float(1).toVar()
            If(rayFrac.lessThan(FOG_RAY_TO), () => {
              rayFade.assign(hermite(rayFrac, FOG_RAY_FROM, 1 / (FOG_RAY_TO - FOG_RAY_FROM)))
            })
            ray.assign(rayFade.mul(rays).mul(sunShare).mul(onSky))
          })
        })
        darken.assign(troughTerm.add(ray).mul(shadeDepth).mul(lightUp).clamp(0, troughMost))
      })
      // Never hand a non-finite or negative value to the filters: one would spread through them.
      const opacity: N = float(1).sub(transmission.mul(darken.oneMinus())).clamp(0, 1)
      out.assign(vec4(radiance.clamp(0, FOG_GLOW_MOST), opacity).mul(inputs.amount))
    })
    return out
  })()
  const target: N = rtt(volume(), null, null, { depthBuffer: false }).setResolutionScale(Math.max(0.25, Math.min(0.35, options.scale)))
  target.renderTarget!.texture.name = 'Fog radiance and opacity'
  target.atView = (at: N, view: N) => volume(at, view)
  const dispose = target.dispose.bind(target)
  target.dispose = () => { for (const slot of slots) deferTextureDispose(slot.standIn); dispose() }
  return target
}

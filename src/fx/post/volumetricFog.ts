/**
 * Volumetric fog (issue 328): the air between the camera and what it sees, lit by the sun where
 * the sun reaches it and dark where a ridge, an arch or a monolith stands in the way, so their
 * shadows show as shafts through the haze and the gaps between them carry light.
 *
 * The scene already has its haze and its fog banks (weather/fog.ts), and the sky its glow, all
 * drawn as if nothing shaded the air. So this pass adds almost no fog of its own. Its main work
 * is to find how much of that haze along each sight line lies in shadow and to take the sun's
 * light back out of it: dense valley mist at dawn takes a ridge's shadow strongly, thin high
 * air barely. On top it adds a thin mist of its own, which glows where the sun is on it.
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
import { DepthTexture, GreaterEqualCompare, LessEqualCompare, Matrix4, Vector3, type DirectionalLight, type Texture } from 'three/webgpu'
import {
  Fn, If, Loop, acos, dot, exp, float, floor, getViewPosition, inverseSqrt, max, min, renderGroup, rtt, screenCoordinate,
  smoothstep, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { curveFactor } from '../../world/curve'
import { seaLevel } from '../../world/seaLevel'
import { atmosphereValue } from '../../world/weather/params'
import { hazeNow } from '../../world/weather/fog'
import { fogValleyFalloff } from '../../../shared/previewParams'
import type { SunSource } from './PostChain'
import {
  postVolumetricFog, postVolumetricFogAmbient, postVolumetricFogAnisotropy, postVolumetricFogDensity,
  postVolumetricFogDistance, postVolumetricFogHeight, postVolumetricFogShade, postVolumetricFogShafts,
} from './params'

type N = any // TSL node

/** The most cascades Environment builds (its QUALITY table); the shader has a slot for each. */
export const FOG_CASCADE_SLOTS = 4
/** Share of the sea-level density that remains at any height, so high ground still shows shafts. */
export const FOG_ALTITUDE_FLOOR = 0.2
/** The phase toward the sun is capped here: looking into the sun must not flood the frame. */
export const FOG_PHASE_CAP = 0.6
/** Shadowed air darkens a sight line by at most this share, and off to the side of the sun by at least this share of its depth toward it. */
export const FOG_SHADE_MOST = 0.7, FOG_SHADE_FLOOR = 0.3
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

/** The fog's extinction per metre at a height above the sea: densest at the sea, thinning to the floor share. */
export function fogDensityAt(above: number, density: number, falloff: number): number {
  const h = Math.max(0, above) / Math.max(1, falloff)
  return Math.max(0, density) * (FOG_ALTITUDE_FLOOR + (1 - FOG_ALTITUDE_FLOOR) * Math.exp(-h))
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
export function sampleCompositeFog(volume: N, depth: N, projInv: N, visibility: N): N {
  const reach = uniform(600).setGroup(renderGroup).onRenderUpdate(() => Math.max(20, postVolumetricFogDistance.value))
  return Fn(() => {
    const p = uv()
    const out = vec4(0).toVar()
    const quick = volume.sample(p).level(float(0)).toVar()
    If(quick.a.greaterThan(0.0005).or(max(quick.r, max(quick.g, quick.b)).greaterThan(0.0005)), () => {
      const size = vec2(volume.size()).toVar()
      const invSize = vec2(1).div(size).toVar()
      const pixel = p.mul(size).sub(0.5).toVar(), cell = floor(pixel).toVar(), fraction = pixel.sub(cell).toVar()
      const d0 = depth.sample(p).level(float(0)).r.toVar()
      const tap00 = cell.add(vec2(0.5, 0.5)).mul(invSize).toVar()
      const tap10 = cell.add(vec2(1.5, 0.5)).mul(invSize).toVar()
      const tap01 = cell.add(vec2(0.5, 1.5)).mul(invSize).toVar()
      const tap11 = cell.add(vec2(1.5, 1.5)).mul(invSize).toVar()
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
        const within = (at: N, d: N): N => getViewPosition(at, d, projInv).length().min(reach)
        const here = within(p, d0).toVar()
        const scale = float(FOG_EDGE_SHARPNESS).div(here.max(1)).toVar()
        const sum = vec4(0).toVar(), weights = float(0).toVar()
        const taps: [N, N, number, number][] = [
          [tap00, d00, 0, 0],
          [tap10, d10, 1, 0],
          [tap01, d01, 0, 1],
          [tap11, d11, 1, 1],
        ]
        for (const [tap, td, x, y] of taps) {
          const alike = float(1).div(within(tap, td).sub(here).abs().mul(scale).add(0.02))
          const weight = (x ? fraction.x : fraction.x.oneMinus()).mul(y ? fraction.y : fraction.y.oneMinus()).add(0.001).mul(alike).toVar()
          sum.addAssign(volume.sample(tap).level(float(0)).mul(weight)); weights.addAssign(weight)
        }
        out.assign(sum.mul(float(1).div(weights.max(1e-6))).mul(visibility))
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
    return { standIn, map: texture(standIn) as N, matrix: new Matrix4(), bias: 0 }
  })
  let cascadeCount = 0
  let syncedRender = -1
  const cascadeScratch: CascadeShadow[] = []
  const haze = { density: 0, height: 70, sea: 0 }
  const paramsState = {
    density: 0, invFalloff: 1, reach: 600, shafts: 1, shadeDepth: 1, fill: 1,
    g: 0, invPeak: 1, sea: 0, hazeDensity: 0, hazeInvHeight: 1 / 70, valleySlope: -1 / 12, invR: 0, radius: 1e6,
  }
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
      if (cascade) { slot.matrix.copy(cascade.matrix); slot.bias = cascade.bias }
    }
    const air = Math.min(1.5, Math.max(0, atmosphereValue()))
    paramsState.density = postVolumetricFogDensity.value * postVolumetricFog.value * air
    paramsState.invFalloff = 1 / Math.max(1, postVolumetricFogHeight.value)
    paramsState.reach = Math.max(20, postVolumetricFogDistance.value)
    paramsState.shafts = postVolumetricFogShafts.value
    paramsState.shadeDepth = postVolumetricFogShade.value
    paramsState.fill = postVolumetricFogAmbient.value
    const gv = Math.max(-0.95, Math.min(0.95, postVolumetricFogAnisotropy.value))
    paramsState.g = gv
    paramsState.invPeak = 1 / Math.min(FOG_PHASE_CAP, (1 + gv) / ((1 - gv) * (1 - gv) * 4 * Math.PI))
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

  const density = synced(0, () => paramsState.density)
  const invFalloff = synced(1, () => paramsState.invFalloff)
  const reach = synced(600, () => paramsState.reach)
  const shafts = synced(1, () => paramsState.shafts)
  const shadeDepth = synced(1, () => paramsState.shadeDepth)
  const fill = synced(1, () => paramsState.fill)
  const g = synced(0, () => paramsState.g)
  const invPeak = synced(1, () => paramsState.invPeak)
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
  const volume = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(density.add(hazeDensity).greaterThan(1e-7).and(inputs.amount.greaterThan(0.001)), () => {
      const p = uv()
      const view = getViewPosition(p, depth.sample(p).level(float(0)).r, camera.projInv).toVar()
      const viewLenSq = dot(view, view).max(1e-8).toVar()
      const invViewLen = inverseSqrt(viewLenSq).toVar()
      const viewLen = viewLenSq.mul(invViewLen)
      const direction = camera.camWorld.mul(vec4(view.mul(invViewLen), 0)).xyz.toVar()
      const origin = camera.camPos
      const end = min(viewLen, reach)
      const step = end.mul(1 / marchSteps).toVar()
      const cosine = dot(direction, towardLight).toVar()
      const g2 = g.mul(g).toVar()
      const base = float(1).add(g2).sub(g.mul(cosine).mul(2)).max(1e-4).toVar()
      const invSqrtBase = inverseSqrt(base).toVar()
      const phase = float(1).sub(g2).mul(invSqrtBase).mul(invSqrtBase).mul(invSqrtBase).mul(1 / (4 * Math.PI)).min(FOG_PHASE_CAP).toVar()
      // The moon lights the fog too; a light at or under the horizon lights none of it.
      const lightUp = towardLight.y.mul(12).clamp(0, 1).toVar()
      const hasShadow = count.greaterThan(0.5).toVar()
      // Without shadow maps there is nothing to cut the light into shafts: leave the sun out.
      const sunTerm = sunlight.mul(phase).mul(shafts).mul(lightUp).mul(hasShadow.select(1, 0)).toVar()
      const skyTerm = skylight.mul(fill).toVar()
      const originYPlusR = origin.y.add(radius).toVar()
      // Hoist ray-horizontal invariants out of the march loop so curved-world inverse projection
      // skips radial.xz.length() (sqrt) and 2 divisions on every step.
      const dirHorizSq = dot(direction.xz, direction.xz).toVar()
      const invDirHoriz = inverseSqrt(dirHorizSq.max(1e-10)).toVar()
      const dirHorizLen = dirHorizSq.mul(invDirHoriz).toVar()
      const dirHorizUnit = direction.xz.mul(invDirHoriz).toVar()
      const hasVolume = density.greaterThan(1e-7).toVar()
      const hasHaze = hazeDensity.greaterThan(1e-7).toVar()
      const banksActive = banks ? banks.detail.greaterThan(0.5).and(banks.weights.x.add(banks.weights.y).greaterThan(0)).toVar() : null
      const invBankHeight = banks ? float(1).div(banks.height.max(1)).toVar() : null
      const transmission = float(1).toVar(), radiance = vec3(0).toVar(), shaded = float(0).toVar()
      const startDist = step.mul(marchOffset()).toVar()
      const acrossStep = dirHorizLen.mul(step).toVar()
      const radialYStep = direction.y.mul(step).toVar()
      const across = dirHorizLen.mul(startDist).toVar()
      const radialY = originYPlusR.add(direction.y.mul(startDist)).toVar()
      const flatStep = direction.mul(step).toVar()
      const flatPos = origin.add(direction.mul(startDist)).toVar()
      Loop(marchSteps, () => {
        // Where this step stands in the world the shadow maps were drawn in. A round planet is
        // only drawn bent (curve.ts): shadows, heights and the sea are the flat world's. So the
        // step is taken off the sphere under the camera, the inverse of the bend: its height is
        // its distance from the sphere, its ground distance the arc under it.
        const world = vec3(0, 0, 0).toVar()
        If(invR.greaterThan(0), () => {
          const lenSq = across.mul(across).add(radialY.mul(radialY)).max(1e-8).toVar()
          const invLen = inverseSqrt(lenSq).toVar()
          const length: N = lenSq.mul(invLen)
          const arc = acos(radialY.mul(invLen).clamp(-1, 1)).mul(radius).toVar()
          world.assign(vec3(
            origin.x.add(dirHorizUnit.x.mul(arc)),
            length.sub(radius),
            origin.z.add(dirHorizUnit.y.mul(arc)),
          ))
          across.addAssign(acrossStep)
          radialY.addAssign(radialYStep)
        }).Else(() => {
          world.assign(flatPos)
          flatPos.addAssign(flatStep)
        })
        const above = max(world.y.sub(sea), 0).toVar()
        const sigma = float(0).toVar()
        If(hasVolume, () => {
          sigma.assign(density.mul(float(FOG_ALTITUDE_FLOOR).add(exp(above.mul(invFalloff).negate()).mul(1 - FOG_ALTITUDE_FLOOR))))
        })
        const lit = float(1).toVar()
        If(hasShadow, () => {
          if (shade) {
            const ceiling = shade.map.sample(world.xz.mul(shade.invSize).add(0.5)).level(float(0)).r.toVar()
            lit.assign(smoothstep(ceiling.sub(TERRAIN_SHADE_SOFT), ceiling.add(TERRAIN_SHADE_SOFT), world.y))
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
                  lit.mulAssign(slots[i].map.sample(vec2(c.x, c.y.oneMinus())).compare(z))
                  found.assign(1)
                })
              })
            }
          })
        })
        If(hasVolume.and(sigma.greaterThan(1e-7)), () => {
          const alpha = float(1).sub(exp(sigma.mul(step).negate())).toVar()
          radiance.addAssign(sunTerm.mul(lit).add(skyTerm).mul(alpha).mul(transmission))
          transmission.mulAssign(float(1).sub(alpha))
        })
        // The haze the scene drew here, by the same profiles its fog node integrates: the height
        // haze and, where a bank lies, the bank. Only what is in shadow counts.
        If(lit.lessThan(0.999), () => {
          const drawn = sigma.toVar()
          If(hasHaze, () => {
            drawn.addAssign(hazeDensity.mul(exp(above.mul(hazeInvHeight).negate())))
          })
          if (banks && banksActive && invBankHeight) {
            If(banksActive, () => {
              const bank = banks.map.sample(world.xz.mul(banks.invSize).add(0.5)).level(float(0)).toVar()
              const w1 = banks.weights.x.mul(bank.r).toVar()
              If(w1.greaterThan(1e-5), () => {
                drawn.addAssign(w1.mul(exp(above.mul(invBankHeight).negate())))
              })
              const w2 = banks.weights.y.mul(bank.g).toVar()
              If(w2.greaterThan(1e-5), () => {
                drawn.addAssign(w2.mul(exp(max(above.sub(bank.b), 0).mul(valleySlope))))
              })
            })
          }
          shaded.addAssign(lit.oneMinus().mul(drawn).mul(step))
        })
      })
      // Shadowed air takes back sunlight the sky and the scene's haze were drawn with: most toward
      // the sun, where that light is strongest, and never all of it.
      const darken = float(0).toVar()
      If(shaded.greaterThan(1e-5), () => {
        const towardSun = phase.mul(invPeak).max(FOG_SHADE_FLOOR)
        darken.assign(float(1).sub(exp(shaded.negate())).mul(shadeDepth).mul(towardSun).mul(lightUp).clamp(0, FOG_SHADE_MOST))
      })
      // Never hand a non-finite or negative value to the filters: one would spread through them.
      const opacity = float(1).sub(transmission.mul(darken.oneMinus())).clamp(0, 1)
      out.assign(vec4(radiance.clamp(0, 64), opacity).mul(inputs.amount))
    })
    return out
  })
  const target = rtt(volume()).setResolutionScale(Math.max(0.25, Math.min(0.35, options.scale)))
  target.renderTarget!.texture.name = 'Fog radiance and opacity'
  const dispose = target.dispose.bind(target)
  target.dispose = () => { for (const slot of slots) slot.standIn.dispose(); dispose() }
  return target
}

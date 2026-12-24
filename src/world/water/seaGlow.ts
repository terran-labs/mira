/**
 * Glowing wake (#958): the light a living salt sea gives off where it is disturbed, on the nights
 * `seaGlowOccurrence` picks.
 *
 *   glow = gate * colour * patch * min(1, a * |ripple slope|^2 + b * foam)
 *
 * Both sea shaders (surface.ts, mobileSea.ts) already hold the two inputs: the simulated ripple
 * field's gradient and the shore foam. So the light costs no pass, texture or texture read, and it
 * keeps no state: the ripple field dies away by itself, and the light with it. Every source of
 * ripples is already generic (vehicle wheels and hulls, animals, gear), so nothing here knows
 * what made a ripple.
 *
 * The term is always in the graph behind `gate`, as the Mire's glow is behind its strength
 * (mireGlow.ts): a glow night starting, a quality level changing or the look switching writes
 * uniforms and builds nothing. With the gate at 0 a pixel pays one compare.
 *
 * It is the water's own light, so it is added outside the sky's cave shade and shows in a sea
 * cave. Only the sea glows: the same shaders draw rivers and inland pools, which are fresh.
 */
import { Vector4 } from 'three/webgpu'
import { If, float, fract, mix, renderGroup, sin, smoothstep, time, uniform, vec2, vec3 } from 'three/tsl'
import { params } from '../../../shared/params'
import { seaGlowFrequency, waterSeaGlow, waterSeaGlowLook } from '../../../shared/previewParams'
import type { TerrainData } from '../terrain/generate'
import { hasMountainLakeWater, hasMarineEcosystem } from '../terrain/worldTraits'
import { hasMarsOceans } from '../terrain/settings'
import {
  SEA_GLOW_PATCH_FLOOR, seaGlowNight, seaGlowOccurrence, seaGlowPatches, seaGlowWorld, type SeaGlowPatches,
} from './seaGlowOccurrence'

type N = any // TSL node

/** Linear colour of the light: the blue-green of sea plankton, a step bluer than the reef's kelp. */
export const SEA_GLOW_COLOUR: readonly [number, number, number] = [0.05, 0.5, 0.62]
/** The pale core of look 2: the brightest water tends toward white, as it does to the eye. */
export const SEA_GLOW_CORE: readonly [number, number, number] = [0.42, 0.82, 0.9]
/** Most the glow adds to a pixel, linear, at full strength: clear by starlight, well under a headlamp. */
export const SEA_GLOW_LEVEL = 0.42
/** Light per unit of squared ripple slope, and per unit of foam, before the cap at 1. */
export const SEA_GLOW_RIPPLE_GAIN = 9, SEA_GLOW_FOAM_GAIN = 0.85
/** Look 1: points of light per metre, and the distance over which they give way to smooth light. */
const POINTS_PER_METRE = 7, POINTS_NEAR = 10, POINTS_FAR = 34

// One set of uniforms for the page: updateSeaGlow writes them, both sea shaders read them.
export const seaGlowUniforms = {
  /** Occurrence times this player's brightness, 0..1. 0 on every ordinary night and world. */
  gate: uniform(0).setGroup(renderGroup) as N,
  /** Wave numbers of the plankton patches (seaGlowOccurrence.ts seaGlowPatches). */
  waves: uniform(new Vector4(0.03, 0.017, 0.026, 0.013)).setGroup(renderGroup) as N,
  /** x, z: the night's patch offsets. z, w: 1 for look 1 (points) and look 2 (pale core). */
  night: uniform(new Vector4(0, 0, 0, 0)).setGroup(renderGroup) as N,
}

const world = { eligible: false, size: 0 }
const patches: SeaGlowPatches = { kx: 0, kxWarp: 0, kz: 0, kzWarp: 0, px: 0, pz: 0 }
let patchKey = ''
let seaKindParam: ReturnType<typeof params.get>, seaFrozenParam: ReturnType<typeof params.get>

/**
 * Tell the glow which world the sea belongs to. Called when the sea is built (volcanics.ts).
 * Until then, and on any world whose water is fresh, a lake or lifeless, the sea stays dark.
 */
export function setSeaGlowWorld(data: Pick<TerrainData, 'settings' | 'size'> | null): void {
  patchKey = ''
  if (!data) { world.eligible = false; world.size = 0; seaGlowUniforms.gate.value = 0; return }
  world.size = data.size
  world.eligible = !(data.settings.dry > 0) && hasMarineEcosystem(data) && !hasMountainLakeWater(data) && !hasMarsOceans(data.settings)
}

/**
 * Once a frame, from the sky's clock (Environment.ts): write tonight's gate and patches.
 * Returns the gate, for tools and tests. A few hashes; nothing is allocated.
 */
export function updateSeaGlow(look: number, seed: number, days: number, sunY: number): number {
  const u = seaGlowUniforms
  const frequency = Number(seaGlowFrequency.value)
  const brightness = Math.min(1, Math.max(0, Number(waterSeaGlow.value)))
  if (!world.eligible || !(frequency > 0) || !(brightness > 0)) { u.gate.value = 0; return 0 }
  if (!seaKindParam) seaKindParam = params.get('world.seaKind')
  if (!seaFrozenParam) seaFrozenParam = params.get('world.seaFrozen')
  const open = seaGlowWorld({
    seaKind: Number(seaKindParam?.value ?? 1), frozen: seaFrozenParam?.value === true,
    dry: false, marine: true, mountainLake: false,
  })
  const gate = open ? seaGlowOccurrence(look, seed, days, sunY, frequency) * brightness : 0
  u.gate.value = Number.isFinite(gate) ? gate : 0
  if (!(u.gate.value > 0)) return 0
  const night = seaGlowNight(days)
  const key = `${look}:${seed}:${night}:${world.size}`
  if (key !== patchKey) {
    patchKey = key
    seaGlowPatches(look, seed, night, world.size, patches)
    ;(u.waves.value as Vector4).set(patches.kx, patches.kxWarp, patches.kz, patches.kzWarp)
  }
  const style = Math.round(Number(waterSeaGlowLook.value))
  ;(u.night.value as Vector4).set(patches.px, patches.pz, style === 1 ? 1 : 0, style === 2 ? 1 : 0)
  return u.gate.value
}

export interface SeaGlowInputs {
  /** World position on the surface, xz. */
  xz: N
  /** The ripple field's whole gradient (rippleField.rippleSlope's zw), before the wake look thins it. */
  slope: N
  /** The shore's foam 0..1 (band, spill, rolling lines, surf; not whitecaps), or null where none is drawn (seen from below). */
  foam: N | null
  /** 1 on the sea, 0 on rivers and inland water. */
  sea: N
  /** Distance from the camera, metres. */
  dist: N
}

/**
 * The glow's light at a pixel of the sea, linear rgb. Call inside a shader function: with the
 * gate at 0 everything below the compare is skipped.
 */
export function seaGlowLight(o: SeaGlowInputs): N {
  const u = seaGlowUniforms
  const out = vec3(0).toVar()
  If(u.gate.greaterThan(0.001).and(o.sea.greaterThan(0.5)), () => {
    const stirred = o.slope.dot(o.slope).mul(SEA_GLOW_RIPPLE_GAIN)
    const raw = o.foam ? stirred.add(o.foam.mul(SEA_GLOW_FOAM_GAIN)) : stirred
    const energy = raw.min(1).toVar()
    If(energy.greaterThan(0.002), () => {
      // Plankton patches: the CPU twin is seaGlowPatch (seaGlowOccurrence.ts).
      const a = sin(o.xz.x.mul(u.waves.x).add(sin(o.xz.y.mul(u.waves.w).add(u.night.y)).mul(1.6)).add(u.night.x))
      const b = sin(o.xz.y.mul(u.waves.z).sub(sin(o.xz.x.mul(u.waves.y).add(u.night.x)).mul(1.3)).add(u.night.y))
      const patch = smoothstep(-0.45, 0.55, a.mul(b)).mul(1 - SEA_GLOW_PATCH_FLOOR).add(SEA_GLOW_PATCH_FLOOR)
      const light = float(0).toVar()
      light.assign(energy)
      // Look 1: close to the camera the light breaks into separate points, each on its own slow
      // flicker; farther off, where a point is smaller than a pixel, it is the smooth light again.
      If(u.night.z.greaterThan(0.5).and(o.dist.lessThan(POINTS_FAR)), () => {
        const cells = o.xz.mul(POINTS_PER_METRE).toVar()
        const cell = cells.floor().toVar()
        const seed = fract(sin(cell.dot(vec2(127.1, 311.7))).mul(43758.5453)).toVar()
        const offset = fract(cells).sub(vec2(0.5)).add(vec2(seed.sub(0.5), fract(seed.mul(7.31)).sub(0.5)).mul(0.5))
        const dot = float(1).sub(smoothstep(0.02, 0.1, offset.dot(offset)))
        const flicker = sin(time.mul(seed.mul(3).add(1.5)).add(seed.mul(40))).mul(0.5).add(0.5)
        const lit = smoothstep(0.35, 0.75, seed).mul(dot).mul(flicker.mul(0.75).add(0.25))
        const points = energy.mul(0.22).add(energy.mul(lit).mul(3.2).min(1.4))
        light.assign(mix(points, energy, smoothstep(POINTS_NEAR, POINTS_FAR, o.dist)))
      })
      // Look 2: the brightest water pales toward white.
      const core = u.night.w.mul(smoothstep(0.4, 1, energy))
      const colour = mix(vec3(...SEA_GLOW_COLOUR), vec3(...SEA_GLOW_CORE), core)
      out.assign(colour.mul(light.mul(patch).mul(u.gate).mul(SEA_GLOW_LEVEL)))
    })
  })
  return out
}

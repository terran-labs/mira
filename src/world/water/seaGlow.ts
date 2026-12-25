/**
 * Glowing wake (#958): the light a living salt sea gives off where it is disturbed, on the nights
 * `seaGlowOccurrence` picks.
 *
 *   glow = gate * colour * patch * leaving * shore * e * light,   e = E / (E + knee),   E = ripple energy + b * foam^2
 *
 * The first pictures (25 December 2026) were flat paint: the light met a cap over the whole wake, so
 * it had no inside, and it read the slope alone, so level water was a dark hole. Now it has no cap to
 * meet, only a curve, and three sizes of noise give it an inside, leaning with the wave and slowly
 * turning over. The second pictures had rings and satin folds in it: the broad noise pushed the fine
 * one so hard that it folded over itself. So the push is slight, and the finest noise breaks up what is
 * near the eye. Each size eases off with distance, where the wave's own shape carries the light.
 * `leaving` is the share the surface lets out at this angle. `shore` dims it to nothing where the water
 * runs out, so the light never ends on the straight edges of the beach's own mesh.
 *
 * Both sea shaders (surface.ts, mobileSea.ts) already hold the two inputs: the simulated ripple
 * field and the shore foam. So the light costs no pass, texture or texture read, and it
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
/** The pale heart of sparks and cold fire: the brightest light tends toward white, as it does to the eye. */
export const SEA_GLOW_CORE: readonly [number, number, number] = [0.42, 0.82, 0.9]
/** Most the glow adds to a pixel, linear, at full strength: clear by starlight, well under a headlamp. */
export const SEA_GLOW_LEVEL = 0.42
/** The ripple energy that gives half the light, and the energy of solid foam. */
export const SEA_GLOW_KNEE = 0.4, SEA_GLOW_FOAM_ENERGY = 2.5
/** The three noises: how many to a metre, and the distances over which each eases off. */
const BROAD = 0.9, BROAD_NEAR = 12, BROAD_FAR = 55, FINE = 3.7, FINE_NEAR = 9, FINE_FAR = 34, GRIT = 8.7, GRIT_NEAR = 5, GRIT_FAR = 18
/** How far each noise pushes the next finer one, in its own cells. Near 1 it folds over itself and draws rings. */
const PUSH = 0.35
/** Metres of water at which the light is whole. */
const SHORE_DEPTH = 0.3
/** Look 1: sparks per metre in each of two sizes, and the distance over which they give way to smooth light. */
const SPARKS: readonly (readonly [perMetre: number, gain: number])[] = [[7, 1.3], [15, 0.9]], SPARKS_NEAR = 8, SPARKS_FAR = 26

// One set of uniforms for the page: updateSeaGlow writes them, both sea shaders read them.
export const seaGlowUniforms = {
  /** Occurrence times this player's brightness, 0..1. 0 on every ordinary night and world. */
  gate: uniform(0).setGroup(renderGroup) as N,
  /** Wave numbers of the plankton patches (seaGlowOccurrence.ts seaGlowPatches). */
  waves: uniform(new Vector4(0.03, 0.017, 0.026, 0.013)).setGroup(renderGroup) as N,
  /** x, y: the night's patch offsets. z, w: 1 for look 1 (sparks) and look 2 (cold fire). */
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
  /** The ripple field's energy here (rippleField.rippleSlope's z). */
  energy: N
  /** The shore's foam 0..1 (band, spill, rolling lines, surf; not whitecaps), or null where none is drawn (seen from below). */
  foam: N | null
  /** 1 on the sea, 0 on rivers and inland water. */
  sea: N
  /** Distance from the camera, metres. */
  dist: N
  /** Metres of water under the surface here. */
  depth: N
  /** Height of the unit vector from here to the eye: how squarely the surface is looked at. */
  up: N
  /** The sea shader's own noise, -1..1, so the glow brings no second copy of one. */
  noise: (v: N) => N
}

/**
 * The glow's light at a pixel of the sea, linear rgb. Call inside a shader function: with the
 * gate at 0 everything below the compare is skipped.
 */
export function seaGlowLight(o: SeaGlowInputs): N {
  const u = seaGlowUniforms
  const out = vec3(0).toVar()
  If(u.gate.greaterThan(0.001).and(o.sea.greaterThan(0.5)), () => {
    const energy = (o.foam ? o.energy.add(o.foam.mul(o.foam).mul(SEA_GLOW_FOAM_ENERGY)) : o.energy).toVar()
    If(energy.greaterThan(0.002), () => {
      const e = energy.div(energy.add(SEA_GLOW_KNEE)).toVar()
      // Plankton patches: the CPU twin is seaGlowPatch (seaGlowOccurrence.ts).
      const a = sin(o.xz.x.mul(u.waves.x).add(sin(o.xz.y.mul(u.waves.w).add(u.night.y)).mul(1.6)).add(u.night.x))
      const b = sin(o.xz.y.mul(u.waves.z).sub(sin(o.xz.x.mul(u.waves.y).add(u.night.x)).mul(1.3)).add(u.night.y))
      const patch = smoothstep(-0.45, 0.55, a.mul(b)).mul(1 - SEA_GLOW_PATCH_FLOOR).add(SEA_GLOW_PATCH_FLOOR)
      const graze = float(1).sub(o.up.abs()).toVar(), graze2 = graze.mul(graze).toVar()
      const leaving = float(1).sub(graze2.mul(graze2).mul(graze))
      // Three noises, each pushed a little by the one before. They lean by the wave's energy, so they
      // are drawn out where it runs.
      const lean = vec2(1, -1), run = energy.sqrt().mul(0.35).toVar()
      const broad = o.noise(vec3(o.xz.mul(BROAD).add(lean.mul(run)), time.mul(0.3)))
        .mul(float(1).sub(smoothstep(BROAD_NEAR, BROAD_FAR, o.dist).mul(0.8))).toVar()
      const fine = o.noise(vec3(o.xz.mul(FINE).add(lean.mul(broad.mul(PUSH).add(run))), time.mul(0.55)))
        .mul(float(1).sub(smoothstep(FINE_NEAR, FINE_FAR, o.dist))).toVar()
      const grit = float(0).toVar()
      If(o.dist.lessThan(GRIT_FAR), () => {
        grit.assign(o.noise(vec3(o.xz.mul(GRIT).sub(lean.mul(fine.mul(PUSH))), time.mul(0.8))).mul(float(1).sub(smoothstep(GRIT_NEAR, GRIT_FAR, o.dist))))
      })
      const cloud = broad.mul(0.34).add(fine.mul(0.2)).add(grit.mul(0.12)).add(0.55).clamp(0, 1).toVar()
      // Look 0, milk: soft lit clouds inside the water, a little pale where they are thickest.
      const light = cloud.mul(cloud.mul(0.6).add(0.4)).mul(1.25).toVar()
      const heart = smoothstep(0.55, 1.05, cloud.mul(e)).toVar()
      // Look 1, sparks: more and more of the cells hold one as the water is stirred, each on its own
      // slow flicker and a few of them fierce. Where a spark is smaller than a pixel it is even light.
      If(u.night.z.greaterThan(0.5), () => {
        const dense = cloud.mul(e).toVar()
        const near = float(1).sub(smoothstep(SPARKS_NEAR, SPARKS_FAR, o.dist)).toVar()
        const sparks = float(0).toVar()
        If(near.greaterThan(0), () => {
          for (const [perMetre, gain] of SPARKS) {
            // Turned off the axes and swayed, so no row of cells lines up with the shore or the view.
            const turned = vec2(o.xz.dot(vec2(0.8, -0.6)), o.xz.dot(vec2(0.6, 0.8))).mul(perMetre).toVar()
            turned.y.addAssign(sin(turned.x.mul(0.7)).mul(0.5))
            const cell = turned.floor().toVar()
            // Cell numbers repeat every 512: past that a sine of them is too coarse to tell neighbours apart.
            const seed = fract(sin(cell.sub(cell.div(512).floor().mul(512)).dot(vec2(12.9898, 78.233))).mul(43758.5453)).toVar()
            const other = fract(vec2(91.7, 57.3).mul(seed)).toVar()
            const offset = turned.sub(cell).sub(0.3).sub(other.mul(0.4)).toVar()
            const spot = float(1).sub(offset.dot(offset).mul(14)).max(0).toVar()
            const fierce = other.y.mul(other.y).toVar()
            const flicker = sin(time.mul(other.x.mul(3).add(1.5)).add(seed.mul(40))).mul(0.4).add(0.6)
            const held = smoothstep(0, 0.3, seed.sub(1).add(dense.mul(1.3)))
            sparks.addAssign(spot.mul(spot).mul(held).mul(fierce.mul(fierce).mul(2.5).add(0.25)).mul(flicker).mul(gain))
          }
        })
        light.assign(dense.mul(0.22).add(mix(dense.mul(0.3), sparks.mul(2), near)).div(e))
        heart.assign(smoothstep(0.7, 2, sparks.mul(near)))
      })
      // Look 2, cold fire: torn like foam. Bright tatters going pale at the heart, over dim water.
      If(u.night.w.greaterThan(0.5), () => {
        const torn = smoothstep(0.45, 1.05, broad.mul(0.3).add(fine.mul(0.36)).add(grit.mul(0.24)).add(e.mul(0.12)).add(0.5)).toVar()
        const flame = torn.mul(torn).toVar()
        light.assign(flame.mul(1.7).add(cloud.mul(cloud).mul(0.3)))
        heart.assign(smoothstep(0.25, 0.8, flame.mul(e)))
      })
      const colour = mix(vec3(...SEA_GLOW_COLOUR), vec3(...SEA_GLOW_CORE), heart)
      out.assign(colour.mul(light.mul(e).mul(leaving).mul(patch).mul(smoothstep(0, SHORE_DEPTH, o.depth)).mul(u.gate).mul(SEA_GLOW_LEVEL)))
    })
  })
  return out
}

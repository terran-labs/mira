/**
 * Abyssal fauna: living light in the deep water. Two generated creature families drift through
 * basins deep enough to hold them:
 *
 *   - jellies: a translucent bell that contracts and relaxes, trailing ribbons of tentacle with a
 *     band of light travelling down them;
 *   - mantas: a broad wing that undulates from root to tip as it circles a trench, its edges and
 *     fin rays veined with light.
 *
 * By day they are faint, glassy shapes in the deep. From dusk they glow, but dimly: each rests
 * on a faint light and only now and then sends a pulse through its body, crown to canals to
 * margin to arms to the nodes of its tentacles, every creature on a period of its own, so a
 * swarm plays out of step like a chorus (#188). A vehicle's headlight beam sweeping over one,
 * its wake passing close, its hull brushing by or simply resting beside it sets those pulses
 * running one after another, and then they ease. Creatures drift out of a hull's way so nothing
 * swims through a vehicle. They are drawn only: they push nothing, and nothing here moves a
 * vehicle.
 *
 * Nothing is shipped: both shapes are a few hundred generated vertices and their looks are node
 * shaders. Where the creatures live is a pure function of the world: the tile is cut into cells
 * that divide it exactly, each cell's residents come from its own seed and the terrain's depth,
 * and cells are laid out only when the camera comes near. So the population repeats seamlessly
 * across the world's seam and is the same on every visit.
 *
 * Cost: two instanced draws, allocated once and kept in the scene with no live instances, so
 * their pipelines compile with everything else at load. Per frame the CPU moves only the few
 * dozen creatures within sight of the camera and uploads three small instance buffers per family and one palette of manta poses.
 */
import { MantaRig } from './mantaRig'
import { registerAcrossWater, unregisterAcrossWater } from './acrossSurface'
import { registerMantaFocusDepth } from './mantaFocusDepth'
import { strokeFraction } from './swimClearance'
import * as T from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, cos, float, fwidth, instanceIndex, inverseSqrt, mix, positionLocal, positionWorld, renderGroup, sin, smoothstep, time, uniform, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any
const hermite = (x: Node, lo: Node, invSpan: number): T.Node<'float'> => {
  if (typeof lo === 'number' && invSpan > 0) return smoothstep(lo, lo + 1 / invSpan, x)
  const shifted = lo === 0 ? x : x.sub(lo)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}
const invHermite = (x: Node, lo: Node, invSpan: number): T.Node<'float'> => float(1).sub(hermite(x, lo, invSpan))

const jellyBellF16 = wgslFn(`
fn jellyBellF16(rim : f32, along : f32, partY : f32, pulse : f32, lit1 : vec3<f32>, hue2 : vec3<f32>) -> vec4<f32> {
  let rimH = f16(rim);
  let alongH = f16(along);
  let pH = f16(pulse);
  let canalIn = f16(abs(sin(partY * ${(Math.PI * 16).toFixed(6)})));
  let canal = select(0.0h, smoothstep(0.78h, 1.0h, canalIn), canalIn > 0.78h);
  var crown : f16 = 0.0h;
  var margin : f16 = 0.0h;
  if (alongH < 0.45h) {
    crown = 1.0h - smoothstep(0.0h, 0.45h, alongH);
  } else if (alongH > 0.8h) {
    margin = smoothstep(0.8h, 1.0h, alongH);
  }
  let p95 = pH * 0.95h;
  let glow = vec3<f16>(lit1) * (rimH * (pH * 0.12h + 0.13h) + canal * (p95 + 0.06h) + margin * (p95 + 0.16h) + 0.045h)
    + vec3<f16>(hue2) * (crown * (pH * 0.55h + 0.1h));
  let alpha = rimH * 0.4h + canal * 0.2h + margin * 0.3h + 0.12h;
  return vec4<f32>(vec3<f32>(glow), f32(alpha));
}
`)

const jellyRibbonF16 = wgslFn(`
fn jellyRibbonF16(along : f32, partY : f32, isArm : f32, pulse : f32, lit1 : vec3<f32>, hue2 : vec3<f32>) -> vec4<f32> {
  let alongH = f16(along);
  let pH = f16(pulse);
  let tip = select(1.0h, 1.0h - smoothstep(0.7h, 1.0h, alongH), alongH > 0.7h);
  let nodeSin = f16(sin(along * ${(Math.PI * 14).toFixed(6)} + partY * 40.0));
  let node = select(0.0h, smoothstep(0.0h, 0.9h, nodeSin), nodeSin > 0.0h);
  var ribLight : f16 = 0.0h;
  if (isArm > 0.5) {
    ribLight = (f16(sin(along * ${(Math.PI * 5).toFixed(6)} + partY * 9.0)) * 0.25h + 0.75h) * (pH * 0.75h + 0.07h);
  } else {
    ribLight = node * (pH * 1.35h + 0.11h) + pH * 0.12h + 0.035h;
  }
  let glow = mix(vec3<f16>(lit1), vec3<f16>(hue2), alongH) * (ribLight * tip);
  let alpha = (pH * 0.4h + node * 0.15h + 0.28h) * tip;
  return vec4<f32>(vec3<f32>(glow), f32(alpha));
}
`)

const mantaShineF16 = wgslFn(`
fn mantaShineF16(
  span : f32, chord : f32, isTail : f32, inside : f32,
  waveZ : f32, waveY : f32, waveX : f32, emissionBase : f32,
  hue1 : vec3<f32>, hue2 : vec3<f32>
) -> vec3<f32> {
  let spanH = f16(span);
  let insideH = f16(inside);
  let isTailH = f16(isTail);
  let edge = select(0.0h, (1.0h - smoothstep(0.0h, 0.16h, insideH)) * (1.0h - isTailH * 0.65h), insideH < 0.16h);
  let pulse = f16(sin((span + chord * isTail) * 6.0 + waveZ)) * 0.5h + 0.5h;
  let run = pulse * pulse * f16(waveY);
  let h1 = vec3<f16>(hue1);
  var em = h1 * (edge * (run * 0.45h + 0.22h));
  var washOut = vec3<f16>(0.0h);
  if (isTail < 0.5) {
    var ray : f16 = 0.0h;
    if (spanH > 0.1h) {
      let rOff = f16(abs(fract(chord * 5.0) - 0.5));
      if (rOff < 0.09h) {
        let rW = select(1.0h, 1.0h - smoothstep(0.02h, 0.09h, rOff), rOff > 0.02h);
        let sW = select(1.0h, smoothstep(0.1h, 0.35h, spanH), spanH < 0.35h);
        ray = rW * sW;
      }
    }
    let wash = h1 * ((1.0h - spanH * 0.6h) * (run * 0.05h + 0.035h));
    em += vec3<f16>(hue2) * (ray * (run * 0.4h + 0.06h));
    washOut = wash * f16(emissionBase);
  }
  return vec3<f32>(em * f16(waveX) + washOut);
}
`)
import { defineParam } from '../../../shared/params'
import { levelNumber, qualityLevel } from '../../core/quality'
import type { Terrain } from '../Terrain'
import type { TerrainData } from '../terrain/generate'
import { waterTime } from './seaWaves'
import { dayNow } from '../sky/dayCycle'
import type { Whereabouts } from '../creatures/meet'
import { passagesOf, SWIM_CELL as CELL } from './seaPassages'
import { sameValue } from '../terrain/groundTiles'
import { applyCurve } from '../curve'
import { paletteFor } from '../terrain/palettes'
import { hasMarsOceans, terrainMarsOceans } from '../terrain/settings'
import { cameraInWaterNode, liquidDaylight } from './daylight'
import { coldOceanLook, newWaterProperties } from './waterProperties'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'

/** How many creatures live in the deep: 0 none, 1 the default, 2 every one the world holds. */
export const waterAbyssalFauna = defineParam({
  id: 'water.abyssalFauna', label: 'Deep-sea jellies and mantas', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
/** How brightly the creatures glow, and how strongly they flare at a beam or a wake. */
export const waterAbyssalGlow = defineParam({
  id: 'water.abyssalGlow', label: 'Deep-sea creature glow', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})

/** The terrain questions the fauna asks. A stand-in may leave the optional ones out. */
export type FaunaWater = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'liquidLevelAt' | 'liquidKindAt' | 'liquidBodyAt' | 'isInsideCavernAt' | 'isFreshwaterSea' | 'waterPropertiesAt'> & { data?: TerrainData }
export type FaunaTerrain = FaunaWater & Partial<Pick<Terrain, 'size' | 'wrapSize' | 'lookIndex' | 'mapColourKey' | 'onRegenerate' | 'regeneratedByReshape'>>

/** A vehicle near the camera, in the camera's image of the world. `f` is its unit forward. */
export interface FaunaStimulus {
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  fx: number; fy: number; fz: number
  /** 0..1: how lit its headlights are (0 by day). */
  beam: number
  /** Metres from its centre that its hull reaches. */
  radius: number
  /**
   * 0..1: how much its being there wakes a creature it rests beside or brushes. 1 when left out.
   * The camera's own stand-in is 0: nothing lights up for the lens.
   */
  presence?: number
  /**
   * 0..1: a flash at this point that wakes what is within `FLASH_REACH` of it, for a thing that
   * is not a hull: a laser or a plasma bolt landing in the water. 0 when left out.
   */
  flash?: number
}

/** Largest batches. Counts in view stay well under these at the default density. */
export const JELLY_CAPACITY = 160
export const MANTA_CAPACITY = 12
/** Metres from the camera past which nothing is drawn, and where the fade to it begins. */
export const FAUNA_REACH = 85
const FAUNA_FADE = 62
const FAUNA_REACH_SQ = FAUNA_REACH * FAUNA_REACH
const FAUNA_FADE_SQ = FAUNA_FADE * FAUNA_FADE
const INV_FAUNA_BAND = 1 / (FAUNA_REACH - FAUNA_FADE)
/** Water needed over the bed for a jelly and for a manta's whole circuit, metres. */
export const JELLY_MIN_DEPTH = 8
export const MANTA_MIN_DEPTH = 13
/** Clear water kept above a creature's home, under the still surface (the swell is 2.4 m at most). */
const SURFACE_CLEAR = 3
/** A wake reaches this far from the line a vehicle has just travelled, and a beam this far ahead. */
const WAKE_REACH = 12
const WAKE_REACH_SQ = WAKE_REACH * WAKE_REACH
const INV_WAKE_REACH = 1 / WAKE_REACH
const WAKE_SECONDS = 1.2
const BEAM_REACH = 55
const INV_BEAM_REACH = 1 / BEAM_REACH
/** Cosines of the beam's outer and inner half angles (32 and 12 degrees). */
const BEAM_OUTER = Math.cos(32 * Math.PI / 180), BEAM_INNER = Math.cos(12 * Math.PI / 180)
const INV_BEAM_RANGE = 1 / (BEAM_INNER - BEAM_OUTER)
/** Metres round the camera kept clear of creatures, as round a small hull. */
export const LENS_CLEAR = 2
/**
 * A jelly's body for giving way: a ball this many bell radii across, centred this many below
 * the crown, which holds the bell and its broad arms (the thin tentacle tips trail outside it).
 */
export const JELLY_BODY = { drop: 1.3, radius: 2.2 }
/** Extra metres round a hull within which a creature starts to drift aside. */
const AVOID_MARGIN = 3
/** Metres of open water between a hull and a creature at which the hull's presence starts to wake it. */
const PRESENCE_REACH = 4
const INV_PRESENCE_REACH = 1 / PRESENCE_REACH
/** How brightly a hull resting at the edge of that reach wakes a creature; a brush against it is 1. */
const PRESENCE_GLOW = 0.3
/** Metres a flash carries. */
export const FLASH_REACH = 14
const INV_FLASH_REACH = 1 / FLASH_REACH
/** Bounded zero-allocation pool of underwater flash stimuli (lasers, plasma, impacts, reef bumps, #188). */
export const FAUNA_FLASH_SLOTS = 8
/** Default duration (seconds) a discrete flash stimulus stays active before handing off to creature decay. */
export const FAUNA_FLASH_TTL = 0.55
const FLASH_COALESCE_SQ = 2.5 * 2.5
const FLASH_COLLECT_REACH_SQ = 140 * 140

interface FaunaFlashRecord {
  x: number; y: number; z: number
  strength: number; ttl: number; maxTtl: number
}
const faunaFlashes: FaunaFlashRecord[] = Array.from({ length: FAUNA_FLASH_SLOTS }, () => ({
  x: 0, y: 0, z: 0, strength: 0, ttl: 0, maxTtl: FAUNA_FLASH_TTL,
}))
const faunaFlashStimuli: FaunaStimulus[] = Array.from({ length: FAUNA_FLASH_SLOTS }, () => ({
  x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fx: 0, fy: 0, fz: -1, beam: 0, radius: 0, presence: 0, flash: 0,
}))

/**
 * Emit a localized underwater flash (laser/plasma entry or hit, blast, reef bump) that wakes
 * deep-sea jellies and mantas within `FLASH_REACH` (#188). Zero allocations; coalesces nearby
 * flashes within 2.5 m so gliding shots update in place without starving other slots.
 */
export function emitFaunaFlash(x: number, y: number, z: number, strength = 1, ttl = FAUNA_FLASH_TTL): void {
  if (!Number.isFinite(x + y + z + strength + ttl) || !(strength > 0.02) || !(ttl > 0)) return
  const clamped = Math.min(1, strength)
  let pick = 0
  let weakest = Infinity
  for (let i = 0; i < FAUNA_FLASH_SLOTS; i++) {
    const slot = faunaFlashes[i]
    if (slot.ttl > 0) {
      const dx = slot.x - x, dy = slot.y - y, dz = slot.z - z
      if (dx * dx + dy * dy + dz * dz <= FLASH_COALESCE_SQ) {
        slot.x = x; slot.y = y; slot.z = z
        slot.strength = Math.max(slot.strength, clamped)
        slot.ttl = Math.max(slot.ttl, ttl)
        slot.maxTtl = Math.max(slot.maxTtl, slot.ttl)
        return
      }
      const score = slot.strength * (slot.ttl / slot.maxTtl)
      if (score < weakest) { weakest = score; pick = i }
    } else {
      pick = i
      break
    }
  }
  const dst = faunaFlashes[pick]
  dst.x = x; dst.y = y; dst.z = z
  dst.strength = clamped; dst.ttl = ttl; dst.maxTtl = ttl
}

/** Advance flash lifetimes by `dt` (freezes when `dt <= 0` to preserve #796 pause freeze). */
export function decayFaunaFlashes(dt: number): void {
  if (!(dt > 0)) return
  const step = Math.min(0.25, dt)
  for (let i = 0; i < FAUNA_FLASH_SLOTS; i++) {
    const slot = faunaFlashes[i]
    if (slot.ttl > 0) slot.ttl = Math.max(0, slot.ttl - step)
  }
}

/**
 * Decay active flashes (when `dt > 0`) and append those within range of the camera (wrapped into
 * the camera's tile image) onto `out` as zero-allocation pure-light `FaunaStimulus` records.
 */
export function collectFaunaFlashes(
  dt: number, camX: number, camY: number, camZ: number, worldSize: number, out: FaunaStimulus[],
): number {
  const step = dt > 0 ? Math.min(0.25, dt) : 0
  const half = worldSize * 0.5
  const invSize = worldSize > 0 ? 1 / worldSize : 0
  let added = 0
  for (let i = 0; i < FAUNA_FLASH_SLOTS; i++) {
    const slot = faunaFlashes[i]
    if (!(slot.ttl > 0)) continue
    const intensity = slot.strength * (slot.ttl / slot.maxTtl)
    if (step > 0) slot.ttl = Math.max(0, slot.ttl - step)
    if (!(intensity > 0.01)) continue
    const rawDx = slot.x - camX, rawDz = slot.z - camZ
    const x = (rawDx <= half && rawDx >= -half) || !(invSize > 0) ? slot.x : slot.x - Math.round(rawDx * invSize) * worldSize
    const z = (rawDz <= half && rawDz >= -half) || !(invSize > 0) ? slot.z : slot.z - Math.round(rawDz * invSize) * worldSize
    const dx = x - camX, dy = slot.y - camY, dz = z - camZ
    if (dx * dx + dy * dy + dz * dz > FLASH_COLLECT_REACH_SQ) continue
    const stim = faunaFlashStimuli[i]
    stim.x = x; stim.y = slot.y; stim.z = z
    stim.flash = intensity
    out.push(stim)
    added++
  }
  return added
}

/** Clear all queued underwater flashes (on terrain regeneration or test cleanup). */
export function clearFaunaFlashes(): void {
  for (let i = 0; i < FAUNA_FLASH_SLOTS; i++) {
    faunaFlashes[i].ttl = 0
    faunaFlashes[i].strength = 0
  }
}

/** Manta bioluminescence swell curve (calm 0.3 resting floor, staggered two-frequency peaks to 1.0, #188). */
export const MANTA_REST_FLOOR = 0.3
export function mantaSwellAt(t: number, own1: number, own2: number, phase: number, flare = 0): number {
  const s1 = Math.sin(t * (own2 * 0.08 + 0.13) + phase * 19) * 0.5 + 0.5
  const s2 = Math.sin(t * (own1 * 0.045 + 0.05) + phase * 31) * 0.5 + 0.5
  const tide = s1 * 0.6 + s2 * 0.4
  return Math.max(tide * tide, Math.max(0, Math.min(1, flare))) * (1 - MANTA_REST_FLOOR) + MANTA_REST_FLOOR
}

const FAUNA_QUALITY = [0, 0.5, 0.75, 1, 1, 1] as const
const HUES: readonly (readonly [number, number, number])[] = [
  [0.16, 0.82, 1.0], // cyan
  [0.60, 0.34, 1.0], // violet
  [0.12, 0.95, 0.58], // sea emerald
]
export { HUES as faunaHues }

/**
 * The share of each hue for a planet look, from its own shallow sea colour: blue seas lean
 * cyan, green and murky seas lean emerald, grey seas lean violet. Every world keeps all three.
 */
export function hueWeights(look: number): [number, number, number] {
  const c = paletteFor(look).seaShallow, r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), saturation = hi > 0 ? (hi - lo) / hi : 0
  const lead = saturation < 0.25 ? 1 : g > b * 1.12 ? 2 : 0
  const w: [number, number, number] = [0.22, 0.22, 0.22]
  w[lead] = 0.56
  return w
}

interface Reactive { flare: number; ox: number; oy: number; oz: number }
export interface Jelly extends Reactive { x: number; y: number; z: number; scale: number; phase: number; rank: number; hue: number; sway: number; pulse?: number }
export interface Manta extends Reactive {
  cx: number; cz: number; y: number
  /** The circuit: an ellipse of radii a and b, turned by `turn`, travelled at `rate` rad/s (signed). */
  a: number; b: number; turn: number; ct: number; st: number; rate: number
  /** How far it rises and falls along the circuit, metres. */
  heave: number
  /** Last visible position relative to this cell's circuit centre. */
  lastX?: number; lastY?: number; lastZ?: number; lastTime?: number
  diving?: boolean; rejoin?: number
  scale: number; phase: number; rank: number; hue: number
}
export interface FaunaCell { jellies: Jelly[]; mantas: Manta[] }

/** Those of `now` who were there before keep their glow and how far they drifted aside. Returns each with who it was. */
function goOn<A extends Reactive & { phase: number }>(was: readonly A[], now: readonly A[]): [A, A][] {
  return now.flatMap(it => {
    const one = was.find(o => o.phase === it.phase)
    if (one) { it.flare = one.flare; it.ox = one.ox; it.oy = one.oy; it.oz = one.oz }
    return one ? [[one, it] as [A, A]] : []
  })
}

/** The share of the mantas that Low draws, and so every level that draws any: a link names one of those. */
const MANTA_MET = .3
/** Where a manta is at a time of the water's clock while nobody is near it, and the way it swims, a unit vector over the ground. */
export function mantaCourse(it: Manta, t: number): { x: number; y: number; z: number; hx: number; hz: number } {
  const th = it.phase * Math.PI * 2 + t * it.rate, c = Math.cos(th), s = Math.sin(th), ex = c * it.a, ez = s * it.b, vx = -s * it.a * it.rate, vz = c * it.b * it.rate, v = Math.hypot(vx, vz) || 1
  return {
    x: it.cx + ex * it.ct - ez * it.st, y: it.y + Math.sin(t * 0.13 + it.phase * 40) * it.heave, z: it.cz + ex * it.st + ez * it.ct,
    hx: (vx * it.ct - vz * it.st) / v, hz: (vx * it.st + vz * it.ct) / v,
  }
}

/** Where a jelly's slow drift takes it round its home, metres. */
const DRIFT_RING: readonly (readonly [number, number])[] = [[4, 0], [-4, 0], [0, 4], [0, -4]]
const MANTA_RING_COS = Float64Array.from({ length: 10 }, (_, k) => Math.cos((k / 10) * Math.PI * 2))
const MANTA_RING_SIN = Float64Array.from({ length: 10 }, (_, k) => Math.sin((k / 10) * Math.PI * 2))
const still = (water: FaunaWater, x: number, z: number) => water.liquidLevelAt?.(x, z) ?? water.liquidHeightAt?.(x, z) ?? -Infinity

/**
 * True only in open water suitable for jellies and mantas. Excludes inland alpine lakes, summit tarns,
 * oases, rivers, perched pools, and spring cavern pools when the terrain distinguishes bodies.
 */
export function isOceanWaterAt(water: FaunaWater, x: number, z: number): boolean {
  if (water.isFreshwaterSea?.()) return false
  let ocean: boolean
  if (water.liquidBodyAt) {
    const body = water.liquidBodyAt(x, z)
    ocean = Boolean(body && body.kind === 'sea' && body.liquid === 'water' && !body.frozen)
  } else {
    ocean = water.liquidKindAt?.(x, z) === 'water'
  }
  // Open leads are sea too. Check the habitat once the local field has classified the water.
  if (ocean && water.waterPropertiesAt) {
    const props = water.waterPropertiesAt(x, z, FAUNA_WATER_PROPS)
    if (props && (props.class !== 'ocean' || !props.habitat.jellies)) return false
  }
  return ocean
}
const FAUNA_WATER_PROPS = newWaterProperties()

/** Metres of open-ocean water over the bed at (x, z); 0 on land, in inland lakes, over lava, and on frozen sea. */
export function waterDepthAt(water: FaunaWater, x: number, z: number): number {
  if (!isOceanWaterAt(water, x, z)) return 0
  const depth = still(water, x, z) - water.heightAt(x, z)
  return Number.isFinite(depth) && depth > 0 ? depth : 0
}

/**
 * Who lives in one cell: a pure function of the cell, the seed and the terrain. (x0, z0) is the
 * cell's corner in the canonical tile and `cell` its edge.
 */
export function layoutCell(water: FaunaWater, x0: number, z0: number, cell: number, seed: number, weights: readonly number[] = [0.56, 0.22, 0.22], ceilingY = Infinity): FaunaCell {
  let s = (seed ^ 0x9e3779b9) >>> 0
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
  // The first draws of a generator seeded with nearby numbers are alike: run it in.
  for (let i = 0; i < 4; i++) next()
  const hue = () => { const r = next(); return r < weights[0] ? 0 : r < weights[0] + weights[1] ? 1 : 2 }
  const rest = { flare: 0, ox: 0, oy: 0, oz: 0 }
  const jellies: Jelly[] = [], mantas: Manta[] = []
  const cx = x0 + (0.2 + 0.6 * next()) * cell, cz = z0 + (0.2 + 0.6 * next()) * cell
  const swarm = next() < 0.6, cruiser = next() < 0.3
  const depth = waterDepthAt(water, cx, cz)
  if (swarm && depth >= JELLY_MIN_DEPTH) {
    const count = 3 + Math.floor(next() * 5), lead = hue(), level = next()
    const minJellyDepth = JELLY_MIN_DEPTH - 1
    for (let i = 0; i < count; i++) {
      const a = next() * Math.PI * 2, r = Math.sqrt(next()) * cell * 0.2
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r
      const scale = 0.35 + 0.65 * next() ** 2, u = next(), rank = next(), phase = next(), own = next() < 0.75 ? lead : hue()
      // Deep enough ocean water here and a few metres round it, where it will drift. Reuse centre still/bed reads and break early.
      if (!isOceanWaterAt(water, x, z)) continue
      const cStill = still(water, x, z), cBed = water.heightAt(x, z)
      const cDepth = cStill - cBed
      if (!Number.isFinite(cDepth) || cDepth < minJellyDepth) continue
      const top = cStill - SURFACE_CLEAR - scale, floor = cBed + scale * 3 + 1
      if (floor > top) continue
      let deepEnough = true
      for (let d = 0; d < DRIFT_RING.length; d++) {
        const ring = DRIFT_RING[d]
        if (waterDepthAt(water, x + ring[0], z + ring[1]) < minJellyDepth) { deepEnough = false; break }
      }
      if (!deepEnough) continue
      // The swarm keeps one depth, each member within a few metres of it.
      const y = Math.max(floor, Math.min(top, floor + (top - floor) * level + (u - 0.5) * 6))
      if (water.isInsideCavernAt?.(x, y, z)) continue
      jellies.push({ ...rest, x, z, y, scale, phase, rank, hue: own, sway: Math.min(1.2, (top - floor) * 0.5) })
    }
  }
  if (cruiser && depth >= MANTA_MIN_DEPTH) {
    const a = 14 + 16 * next(), b = a * (0.55 + 0.35 * next()), turn = next() * Math.PI * 2
    const scale = 1.6 + 1.6 * next(), speed = 1.7 + 1.2 * next(), sign = next() < 0.5 ? -1 : 1
    const u = next(), phase = next(), rank = next(), own = hue()
    // The whole circuit must run over deep water: its shallowest point sets the height.
    // Reuse each ring point's still/bed samples and break early when any point fails depth or headroom.
    const minMantaDepth = MANTA_MIN_DEPTH - 3
    let ceiling = Infinity, bed = -Infinity, ok = depth >= minMantaDepth
    const ct = Math.cos(turn), st = Math.sin(turn)
    for (let k = 0; ok && k < 10; k++) {
      const ex = MANTA_RING_COS[k] * a, ez = MANTA_RING_SIN[k] * b
      const x = cx + ex * ct - ez * st, z = cz + ex * st + ez * ct
      if (!isOceanWaterAt(water, x, z)) { ok = false; break }
      const sH = still(water, x, z), gH = water.heightAt(x, z)
      const dH = sH - gH
      if (!Number.isFinite(dH) || dH < minMantaDepth) { ok = false; break }
      if (sH < ceiling) ceiling = sH
      if (gH > bed) bed = gH
      if ((ceiling - SURFACE_CLEAR - 1) - (bed + 3) < 1) { ok = false; break }
    }
    const top = ceiling - SURFACE_CLEAR - 1, floor = bed + 3
    if (ok && top - floor >= 1) {
      const heave = Math.min(1.5, (top - floor) * 0.4)
      const mantaY = floor + heave + (top - floor - 2 * heave) * u
      if (!water.isInsideCavernAt?.(cx, mantaY, cz)) {
        mantas.push({ ...rest, cx, cz, y: mantaY, a, b, turn, ct, st, rate: sign * speed / ((a + b) / 2), heave, scale, phase, rank, hue: own })
      }
    }
  }
  // Keep the seeded cast intact. Only after counting and sizing the residents
  // do we fit their complete paths, independent of camera, quality and order.
  const manta = mantas[0]
  if (manta) fitCircuit(water, x0, z0, cell, ceilingY, manta)
  if (jellies.length) spaceBells(water, x0, z0, cell, ceilingY, jellies, manta)
  return { jellies, mantas }
}

const inset = (x: number, start: number, width: number, room: number) =>
  Math.max(start + room, Math.min(start + width - room, x))

/** One ray per cell. Leave a wing's reach at the boundary, including across
 * the wrap. Keep its swimming speed if the original ellipse needs shortening. */
function fitCircuit(water: FaunaWater, x0: number, z0: number, cell: number, ceiling: number, m: Manta): void {
  const wing = m.scale + .1
  const rx = Math.hypot(m.a * m.ct, m.b * m.st), rz = Math.hypot(m.a * m.st, m.b * m.ct)
  const fit = Math.min(1, (cell * .5 - wing) / Math.max(rx, rz))
  circuit: for (let scale = fit; scale >= .2; scale *= .8) {
    const cx = inset(m.cx, x0, cell, rx * scale + wing), cz = inset(m.cz, z0, cell, rz * scale + wing)
    const a = m.a * scale, b = m.b * scale
    let floor = -Infinity, top = Infinity
    for (let k = 0; k < 16; k++) {
      const u = k * Math.PI / 8, ex = a * Math.cos(u), ez = b * Math.sin(u)
      const x = cx + ex * m.ct - ez * m.st, z = cz + ex * m.st + ez * m.ct
      const depth = waterDepthAt(water, x, z)
      if (depth < MANTA_MIN_DEPTH - 3) continue circuit
      const sea = still(water, x, z)
      floor = Math.max(floor, sea - depth + 3)
      top = Math.min(top, sea - SURFACE_CLEAR - 1)
    }
    if (!(top - floor >= 1)) continue
    const heave = Math.min(m.heave, .4 * (top - floor))
    const y = Math.max(floor + heave, Math.min(m.y, top - heave, ceiling - heave - .5))
    if (water.isInsideCavernAt?.(cx, y, cz)) continue
    Object.assign(m, { cx, cz, a, b, heave, y, rate: m.rate / scale })
    return
  }
}

/** A swarm rides one current. Keep each bell's own pulse and a small phase
 * difference in the drift. The largest difference in x,z is under 16 cm
 * (the sum of the sine amplitudes times their phase differences). */
function spaceBells(water: FaunaWater, x0: number, z0: number, cell: number, ceiling: number, swarm: Jelly[], m?: Manta): void {
  const phase = swarm[0].phase
  for (let i = 0; i < swarm.length; i++) {
    const j = swarm[i], r = .8 * j.scale
    j.pulse = j.phase
    j.phase = phase + (j.phase - phase) * .0006
    // The two currents can travel 3.5 m per axis. The neighbouring cell
    // keeps the same margin, so its inhabitants need never be generated.
    for (let k = 0; k < 64; k++) {
      const a = k * 2.39996323, d = Math.sqrt(k) * 1.25
      const x = inset(j.x + d * Math.cos(a), x0, cell, 3.5 + r)
      const z = inset(j.z + d * Math.sin(a), z0, cell, 3.5 + r)
      let blocked = false
      for (let h = 0; h < i; h++) {
        const other = swarm[h]
        if (Math.hypot(x - other.x, z - other.z) < r + .8 * other.scale + .17) { blocked = true; break }
      }
      if (blocked) continue
      if (x !== j.x || z !== j.z) {
        if (waterDepthAt(water, x, z) < JELLY_MIN_DEPTH - 1 ||
          DRIFT_RING.some(([dx, dz]) => waterDepthAt(water, x + dx, z + dz) < JELLY_MIN_DEPTH - 1)) continue
      }
      const floor = water.heightAt(x, z) + j.scale * 3 + 1
      const top = still(water, x, z) - SURFACE_CLEAR - j.scale
      if (floor > top) continue
      const sway = Math.min(j.sway, (top - floor) * .5)
      let y = Math.max(floor + sway, Math.min(j.y, ceiling - sway - r, top - sway))
      if (m) {
        // Transform into the ray's unit circle. The shorter radius times
        // the radial gap is a lower bound on distance to the whole orbit.
        const dx = x - m.cx, dz = z - m.cz
        const orbit = Math.hypot((dx * m.ct + dz * m.st) / m.a, (dz * m.ct - dx * m.st) / m.b)
        const gap = m.heave + sway + .5 + r
        if (Math.abs(orbit - 1) * m.b < m.scale + Math.SQRT2 * 3.5 + r && Math.abs(y - m.y) < gap) {
          if (m.y - gap >= floor + sway) y = m.y - gap
          else if (m.y + gap <= top - sway) y = m.y + gap
          else continue
        }
      }
      if (water.isInsideCavernAt?.(x, y, z)) continue
      Object.assign(j, { x, z, y, sway })
      break
    }
  }
}

export interface FaunaResponse { flare: number; x: number; y: number; z: number }
/**
 * What one vehicle does to a creature of `radius` at (px, py, pz): how brightly it flares
 * (0..1, the strongest of the wake, the beam, the hull's nearness and a flash) and which way it
 * is pushed aside, in metres. The wake is the stretch the vehicle has just travelled, stronger
 * the faster it moves. The beam is a cone along its forward, fading with distance. Nearness
 * needs no speed: a hull parked within a few metres wakes a creature faintly, and one that
 * brushes it wakes it fully.
 */
export function stimulusResponse(px: number, py: number, pz: number, radius: number, s: FaunaStimulus, out: FaunaResponse): FaunaResponse {
  const dx = px - s.x, dy = py - s.y, dz = pz - s.z
  const d2 = dx * dx + dy * dy + dz * dz
  const speedSq = s.vx * s.vx + s.vy * s.vy + s.vz * s.vz
  const speed = speedSq > 0 ? Math.sqrt(speedSq) : 0
  // Fast squared-distance reject when outside every possible influence radius (beam, wake, presence, flash, avoid).
  const maxReach = Math.max(
    s.beam > 0 ? BEAM_REACH : 0,
    speed > 0 ? WAKE_REACH + speed * WAKE_SECONDS : 0,
    s.radius > 0 ? s.radius + radius + Math.max((s.presence ?? 1) > 0 ? PRESENCE_REACH : 0, AVOID_MARGIN + speed * 0.35) : 0,
    s.flash ? FLASH_REACH : 0,
  )
  if (d2 >= maxReach * maxReach) {
    out.flare = 0; out.x = 0; out.y = 0; out.z = 0
    return out
  }
  const d = Math.sqrt(d2)
  // Nearest point of the wake: the segment from the vehicle back along where it came from.
  let wake = 0
  if (speed > 0) {
    const wx = -s.vx * WAKE_SECONDS, wy = -s.vy * WAKE_SECONDS, wz = -s.vz * WAKE_SECONDS, w2 = wx * wx + wy * wy + wz * wz
    const along = w2 > 1e-6 ? Math.max(0, Math.min(1, (dx * wx + dy * wy + dz * wz) / w2)) : 0
    const wdx = dx - wx * along, wdy = dy - wy * along, wdz = dz - wz * along
    const wd2 = wdx * wdx + wdy * wdy + wdz * wdz
    if (wd2 < WAKE_REACH * WAKE_REACH) wake = Math.min(1, speed / 8) * (1 - Math.sqrt(wd2) / WAKE_REACH)
  }
  let beam = 0
  if (s.beam > 0 && d > 1e-3 && d < BEAM_REACH) {
    const c = (dx * s.fx + dy * s.fy + dz * s.fz) / d
    const cone = Math.max(0, Math.min(1, (c - BEAM_OUTER) / (BEAM_INNER - BEAM_OUTER)))
    beam = s.beam * cone * cone * (3 - 2 * cone) * (1 - d / BEAM_REACH)
  }
  // The gap of open water between the hull and the creature: 0 is a brush. Pure light flashes (radius <= 0) do not push hulls.
  let touch = 0
  if (s.radius > 0 && (s.presence ?? 1) > 0) {
    const close = Math.max(0, Math.min(1, 1 - (d - s.radius - radius) / PRESENCE_REACH))
    touch = (s.presence ?? 1) * close * (PRESENCE_GLOW + (1 - PRESENCE_GLOW) * close * close)
  }
  const flash = s.flash ? s.flash * Math.max(0, 1 - d / FLASH_REACH) : 0
  out.flare = Math.min(1, Math.max(wake, beam, touch, flash))
  // Aside from where the hull will be in a moment, so a creature starts to move before it arrives.
  if (s.radius > 0) {
    const hx = px - (s.x + s.vx * 0.35), hy = py - (s.y + s.vy * 0.35), hz = pz - (s.z + s.vz * 0.35)
    const keep = s.radius + radius + AVOID_MARGIN
    const r2 = hx * hx + hy * hy + hz * hz
    if (r2 < keep * keep) {
      const r = Math.sqrt(r2)
      const k = (keep - r) / Math.max(r, 1e-3)
      // Dead ahead and dead centre there is no side to pick: sink.
      if (r < 1e-3) { out.x = 0; out.y = -(keep - r); out.z = 0 } else { out.x = hx * k; out.y = hy * k; out.z = hz * k }
    } else { out.x = 0; out.y = 0; out.z = 0 }
  } else { out.x = 0; out.y = 0; out.z = 0 }
  return out
}

const mod = (v: number, n: number) => ((v % n) + n) % n

/**
 * The creatures near the camera, on the CPU: where each is now, how brightly it flares and
 * how far it has drifted aside. No rendering, so tests drive it directly. `at`, `pose` and
 * `tint` are the instance buffers the batches draw from, four numbers a creature:
 * position and size; heading, bank, phase and flare; colour and fade.
 */
export class AbyssalField {
  readonly jellyAt = new Float32Array(JELLY_CAPACITY * 4)
  readonly jellyPose = new Float32Array(JELLY_CAPACITY * 4)
  readonly jellyTint = new Float32Array(JELLY_CAPACITY * 4)
  readonly mantaAt = new Float32Array(MANTA_CAPACITY * 4)
  readonly mantaPose = new Float32Array(MANTA_CAPACITY * 4)
  readonly mantaTint = new Float32Array(MANTA_CAPACITY * 4)
  jellyCount = 0
  mantaCount = 0
  time = 0
  private cells = new Map<number, FaunaCell>()
  /** The cells as they were before a brush stroke, for those who live on in them (`shaped`). */
  private was: Map<number, FaunaCell> | undefined
  /** From a brush stroke until the big swimmers' routes are charted on its ground. The chart before it serves meanwhile. */
  private chartDue = false
  private passages: ReturnType<typeof passagesOf>

  private readPassages(): void {
    const next = passagesOf(this.water.data)
    if (next === this.passages || !next && this.chartDue) return
    const stroke = this.chartDue, same = stroke && sameValue(this.passages, next)
    this.passages = next
    if (!stroke) this.clear()
    else if (!same) this.shaped()
    this.chartDue = false
  }
  private readonly response: FaunaResponse = { flare: 0, x: 0, y: 0, z: 0 }
  private readonly placed = { x: 0, y: 0, z: 0 }
  private stimCap = 0
  private stimSpeed = new Float32Array(0)
  private stimBaseReach = new Float32Array(0)
  private stimWx = new Float32Array(0)
  private stimWy = new Float32Array(0)
  private stimWz = new Float32Array(0)
  private stimW2 = new Float32Array(0)
  private stimInvW2 = new Float32Array(0)
  private stimWakeGain = new Float32Array(0)
  private stimFx = new Float32Array(0)
  private stimFy = new Float32Array(0)
  private stimFz = new Float32Array(0)
  private weights: readonly number[]
  private size = 0
  private perSide = 1
  private cell = CELL
  private invCell = 1 / CELL
  private lastDecayDt = -1
  private cachedFlareUp = 0
  private cachedFlareDown = 0
  private cachedDriftUp = 0
  private cachedDriftDown = 0
  /** Last cell-grid window known to contain zero jellies and zero mantas (dry/shallow land fast-skip). */
  private emptyI0 = NaN
  private emptyI1 = NaN
  private emptyJ0 = NaN
  private emptyJ1 = NaN

  private look: number
  private canonLook: number | undefined

  constructor(private readonly water: FaunaWater, size: number, look?: number) {
    this.look = look ?? 0
    this.canonLook = look
    this.weights = hueWeights(this.look)
    this.resize(size)
  }

  /** Forget every laid-out cell: the world, its sea or its look changed. */
  clear(look?: number): void {
    if (look !== undefined) {
      this.look = look
      this.canonLook = look
    }
    this.weights = hueWeights(this.look)
    this.cells = new Map(); this.jellyCount = 0; this.mantaCount = 0
    this.was = undefined; this.chartDue = false
    this.homes.mantas.length = 0; this.homes.swarms.length = 0; this.surveyed = 0; this.met = undefined
    this.emptyI0 = NaN; this.emptyI1 = NaN; this.emptyJ0 = NaN; this.emptyJ1 = NaN
  }

  /** A brush stroke moved some ground (#1508). They all get their places anew, as a newcomer sees them, and go on with what they were doing. */
  shaped(): void {
    const was = this.was ? new Map([...this.was, ...this.cells]) : this.cells
    this.clear()
    this.was = was; this.chartDue = true
  }

  /** True when the 5x5 cell window round `eye` is already cached as completely empty. */
  isWindowKnownEmpty(eye: { x: number; z: number }, size = this.size): boolean {
    if (size !== this.size || Number.isNaN(this.emptyI0) || !Number.isFinite(eye.x + eye.z) || !Number.isFinite(size) || !(size > 0)) return false
    const half = size * 0.5, invCell = this.invCell
    const i0 = Math.floor((eye.x - FAUNA_REACH + half) * invCell)
    const i1 = Math.floor((eye.x + FAUNA_REACH + half) * invCell)
    const j0 = Math.floor((eye.z - FAUNA_REACH + half) * invCell)
    const j1 = Math.floor((eye.z + FAUNA_REACH + half) * invCell)
    return i0 === this.emptyI0 && i1 === this.emptyI1 && j0 === this.emptyJ0 && j1 === this.emptyJ1
  }

  /** Advance internal animation time on frames where the visible cell window is already known empty. */
  advanceEmpty(dt: number): void {
    if (Number.isFinite(dt) && dt > 0) this.time += Math.min(0.1, dt)
  }

  private resize(size: number): void {
    this.size = size
    this.perSide = Math.max(1, Math.round(size / CELL))
    this.cell = size / this.perSide
    this.invCell = 1 / this.cell
    this.clear()
  }

  /** Every manta and the first jelly of each swarm surveyed so far, for Search (#1155). */
  private readonly homes: { mantas: Manta[]; swarms: Jelly[][] } = { mantas: [], swarms: [] }
  private surveyed = 0

  /**
   * Lay out the next `cells` cells of the whole world for `visitHomes`, however far from the
   * camera, without touching the cells being drawn. Returns true once the world is covered.
   */
  survey(cells: number): boolean {
    this.readPassages()
    const total = this.perSide * this.perSide
    for (const end = Math.min(total, this.surveyed + cells); this.surveyed < end; this.surveyed++) {
      const c = this.layOut(this.surveyed % this.perSide, Math.floor(this.surveyed / this.perSide))
      this.homes.mantas.push(...c.mantas)
      if (c.jellies.length) this.homes.swarms.push(c.jellies)
    }
    return this.surveyed >= total
  }

  /** The manta nearest the landing pad of those that every level draws, for a link (#1065): the cells are looked through from the pad outwards. */
  private met: Manta | null | undefined
  nearest(share: number): Manta | undefined {
    this.readPassages()
    if (this.met === undefined) {
      const pad = this.water.data?.layout.spawns[0], half = this.size / 2, n = this.perSide, wrap = (v: number) => ((v % n) + n) % n
      const i = Math.floor(((pad?.x ?? 0) + half) * this.invCell), j = Math.floor(((pad?.z ?? 0) + half) * this.invCell)
      this.met = null
      search: for (let r = 0; r <= n / 2; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di += Math.abs(dj) === r ? 1 : 2 * r) {
        const one = this.layOut(wrap(i + di), wrap(j + dj)).mantas.find(manta => manta.rank < MANTA_MET)
        if (one) { this.met = one; break search }
      }
    }
    return this.met && this.met.rank < share ? this.met : undefined
  }

  /** Where each surveyed manta and jellyfish swarm is now on its own undisturbed course. */
  visitHomes(share: number, visit: (kind: 'manta' | 'jelly', x: number, y: number, z: number, radius: number) => void): void {
    const t = this.time
    for (const it of this.homes.mantas) {
      if (it.rank >= share) continue
      const th = it.phase * Math.PI * 2 + t * it.rate, ex = Math.cos(th) * it.a, ez = Math.sin(th) * it.b
      visit('manta', it.cx + ex * it.ct - ez * it.st, it.y + Math.sin(t * 0.13 + it.phase * 40) * it.heave, it.cz + ex * it.st + ez * it.ct, it.scale)
    }
    for (const swarm of this.homes.swarms) {
      const it = swarm.find(jelly => jelly.rank < share)
      if (it) visit('jelly', it.x, it.y, it.z, it.scale * JELLY_BODY.radius)
    }
  }

  private layOut(i: number, j: number): FaunaCell {
    // Both Search and drawing can ask for cells while the water field is still pending.
    // Synthetic water-only callers that omit `look` resolve as marine ocean (3); explicit world looks use their canon row.
    const checkLook = this.canonLook ?? 3
    if (
      coldOceanLook(checkLook) ||
      !isFeaturePermitted(resolveBiomeContext({ settings: { look: checkLook }, seaKind: 1, seaFrozen: false }), 'fauna:abyssal-fauna')
    ) {
      return { jellies: [], mantas: [] }
    }
    const key = j * this.perSide + i
    const ceiling = this.passages ? this.passages.sea - this.passages.depth[key] : Infinity
    return layoutCell(this.water, -this.size / 2 + i * this.cell, -this.size / 2 + j * this.cell, this.cell, Math.imul(key + 1, 0x85ebca6b) ^ this.look, this.weights, ceiling)
  }

  /** The residents of canonical cell (i, j), laid out on first use. */
  cellAt(i: number, j: number): FaunaCell {
    this.readPassages()
    const key = j * this.perSide + i
    let c = this.cells.get(key)
    if (!c) {
      // A long flight can visit every cell of a large world: keep only the recent ones.
      if (this.cells.size > 600) this.cells.clear()
      c = this.layOut(i, j)
      const was = this.was?.get(key)
      if (was) {
        this.was!.delete(key)
        goOn(was.jellies, c.jellies)
        // A manta whose circuit had to move swims over to it from where it was seen last.
        for (const [one, it] of goOn(was.mantas, c.mantas)) if (one.lastX !== undefined && one.lastZ !== undefined) {
          const { lastY, lastTime, diving, rejoin } = one
          Object.assign(it, { lastX: one.lastX + one.cx - it.cx, lastY, lastZ: one.lastZ + one.cz - it.cz, lastTime, diving, rejoin })
        }
      }
      this.cells.set(key, c)
    }
    return c
  }

  /**
   * Advance by `dt` and fill the instance buffers with the creatures within reach of `eye`.
   * `share` (0..1) is how much of the population is shown; stimuli are in the eye's image.
   */
  step(dt: number, eye: { x: number; y: number; z: number }, stimuli: readonly FaunaStimulus[], share: number, size = this.size, roomTime?: number): void {
    if (!Number.isFinite(size) || !(size > 0)) return
    if (size !== this.size) this.resize(size)
    dt = Number.isFinite(dt) ? Math.max(0, Math.min(0.1, dt)) : 0
    const previous = this.time
    this.time = roomTime ?? this.time + dt
    this.jellyCount = 0; this.mantaCount = 0
    if (!Number.isFinite(share) || !(share > 0) || !Number.isFinite(eye.x + eye.y + eye.z)) return
    const { cell, perSide, time: t } = this, half = size / 2
    const nStim = stimuli.length
    const hasStim = nStim > 0
    let stimReady = false
    let kFlareUp = 0, kFlareDown = 0, kDriftUp = 0, kDriftDown = 0
    let stimMinX = Infinity, stimMaxX = -Infinity
    let stimMinY = Infinity, stimMaxY = -Infinity
    let stimMinZ = Infinity, stimMaxZ = -Infinity
    const prepareFrame = () => {
      stimReady = true
      // Precompute exponential decay weights (cached across steady dt) and per-stimulus kinematics lazily once at least one
      // nearby cell contains creatures, skipping Math.exp and stimulus AABB setup over dry terrain.
      if (dt !== this.lastDecayDt) {
        this.lastDecayDt = dt
        this.cachedFlareUp = 1 - Math.exp(-dt * 5)
        this.cachedFlareDown = 1 - Math.exp(-dt * 0.7)
        this.cachedDriftUp = 1 - Math.exp(-dt * 4)
        this.cachedDriftDown = 1 - Math.exp(-dt * 0.5)
      }
      kFlareUp = this.cachedFlareUp
      kFlareDown = this.cachedFlareDown
      kDriftUp = this.cachedDriftUp
      kDriftDown = this.cachedDriftDown
      if (nStim > this.stimCap) {
        const cap = Math.max(16, nStim)
        this.stimCap = cap
        this.stimSpeed = new Float32Array(cap)
        this.stimBaseReach = new Float32Array(cap)
        this.stimWx = new Float32Array(cap)
        this.stimWy = new Float32Array(cap)
        this.stimWz = new Float32Array(cap)
        this.stimW2 = new Float32Array(cap)
        this.stimInvW2 = new Float32Array(cap)
        this.stimWakeGain = new Float32Array(cap)
        this.stimFx = new Float32Array(cap)
        this.stimFy = new Float32Array(cap)
        this.stimFz = new Float32Array(cap)
      }
      for (let k = 0; k < nStim; k++) {
        const s = stimuli[k]
        if (!Number.isFinite(s.x + s.y + s.z + s.vx + s.vy + s.vz + s.radius + s.beam + s.fx + s.fy + s.fz)) {
          this.stimBaseReach[k] = -1
          this.stimSpeed[k] = 0
          this.stimWakeGain[k] = 0
          this.stimInvW2[k] = 0
          continue
        }
        const spSq = s.vx * s.vx + s.vy * s.vy + s.vz * s.vz
        const sp = spSq > 0 ? Math.sqrt(spSq) : 0
        this.stimSpeed[k] = sp
        this.stimWakeGain[k] = Math.min(1, sp * 0.125)
        const wx = -s.vx * WAKE_SECONDS, wy = -s.vy * WAKE_SECONDS, wz = -s.vz * WAKE_SECONDS
        this.stimWx[k] = wx; this.stimWy[k] = wy; this.stimWz[k] = wz
        const w2 = wx * wx + wy * wy + wz * wz
        this.stimW2[k] = w2
        this.stimInvW2[k] = w2 > 1e-6 ? 1 / w2 : 0
        this.stimFx[k] = s.x + s.vx * 0.35; this.stimFy[k] = s.y + s.vy * 0.35; this.stimFz[k] = s.z + s.vz * 0.35
        // Tighten reach for stationary or presence-0 stimuli (e.g. camera lens: 6 m instead of 14.5 m).
        const hasPresence = (s.presence ?? 1) > 0
        const baseReach = Math.max(
          s.beam > 0 ? BEAM_REACH : 0,
          sp > 0 ? WAKE_REACH + sp * WAKE_SECONDS : 0,
          s.radius > 0 ? s.radius + Math.max(hasPresence ? PRESENCE_REACH : 0, AVOID_MARGIN + sp * 0.35) : 0,
          s.flash ? FLASH_REACH : 0,
        )
        this.stimBaseReach[k] = baseReach
        // Pad stimulus AABB by max creature body radius + drop (~5 m) for fast per-creature reject.
        const pad = baseReach + 6
        if (s.x - pad < stimMinX) stimMinX = s.x - pad
        if (s.x + pad > stimMaxX) stimMaxX = s.x + pad
        if (s.y - pad < stimMinY) stimMinY = s.y - pad
        if (s.y + pad > stimMaxY) stimMaxY = s.y + pad
        if (s.z - pad < stimMinZ) stimMinZ = s.z - pad
        if (s.z + pad > stimMaxZ) stimMaxZ = s.z + pad
      }
    }
    const invCell = this.invCell
    const i0 = Math.floor((eye.x - FAUNA_REACH + half) * invCell), i1 = Math.floor((eye.x + FAUNA_REACH + half) * invCell)
    const j0 = Math.floor((eye.z - FAUNA_REACH + half) * invCell), j1 = Math.floor((eye.z + FAUNA_REACH + half) * invCell)
    if (i0 === this.emptyI0 && i1 === this.emptyI1 && j0 === this.emptyJ0 && j1 === this.emptyJ1) return
    const t011 = t * 0.11, t047 = t * 0.047, t093 = t * 0.093, t052 = t * 0.052, t09 = t * 0.09, t13 = t * 0.13
    // Reject corner grid cells whose closest point to eye exceeds FAUNA_REACH + max manta orbit radius (24 m).
    const cellCullR2 = (FAUNA_REACH + 24) * (FAUNA_REACH + 24)
    let anyPopulated = false
    for (let j = j0; j <= j1; j++) {
      const cellMinZ = -half + j * cell, cellMaxZ = cellMinZ + cell
      const dzCell = eye.z < cellMinZ ? cellMinZ - eye.z : eye.z > cellMaxZ ? eye.z - cellMaxZ : 0
      const dzCell2 = dzCell * dzCell
      if (dzCell2 >= cellCullR2) continue
      const cj = mod(j, perSide)
      const sz = (j - cj) * cell
      const offZ = sz - eye.z
      for (let i = i0; i <= i1; i++) {
        const cellMinX = -half + i * cell, cellMaxX = cellMinX + cell
        const dxCell = eye.x < cellMinX ? cellMinX - eye.x : eye.x > cellMaxX ? eye.x - cellMaxX : 0
        if (dxCell * dxCell + dzCell2 >= cellCullR2) continue
        const ci = mod(i, perSide), c = this.cellAt(ci, cj)
        const jellies = c.jellies
        const mantas = c.mantas
        if (jellies.length === 0 && mantas.length === 0) continue
        anyPopulated = true
        if (!stimReady) prepareFrame()
        // The image of this cell the eye is in: whole tiles away from its canonical place.
        const sx = (i - ci) * cell
        const offX = sx - eye.x
        for (let ji = 0; ji < jellies.length; ji++) {
          const it = jellies[ji]
          if (it.rank >= share || this.jellyCount >= JELLY_CAPACITY) continue
          const jReach = FAUNA_REACH + 5.0 + it.sway
          const jdy = it.y - eye.y
          if (Math.abs(jdy) >= jReach) { it.flare = 0; continue }
          const jdx = it.x + offX, jdz = it.z + offZ
          if (jdx * jdx + jdy * jdy + jdz * jdz >= jReach * jReach) { it.flare = 0; continue }
          const p = it.phase * 40
          const x = it.x + sx + Math.sin(t011 + p) * 2 + Math.sin(t047 + p * 1.7) * 1.5
          const z = it.z + sz + Math.cos(t093 + p * 1.3) * 2 + Math.sin(t052 + p * 0.6) * 1.5
          const y = it.y + Math.sin(t09 + p * 2.1) * it.sway
          const fade = this.fade(x, y, z, eye)
          if (!(fade > 0)) { it.flare = 0; continue }
          let ax = x, ay = y, az = z
          const inStimBox = hasStim && x >= stimMinX && x <= stimMaxX && y >= stimMinY && y <= stimMaxY && z >= stimMinZ && z <= stimMaxZ
          if (inStimBox || it.flare !== 0 || it.ox !== 0 || it.oy !== 0 || it.oz !== 0) {
            const at = this.react(it, x, y, z, it.scale * JELLY_BODY.radius, stimuli, inStimBox, kFlareUp, kFlareDown, kDriftUp, kDriftDown, it.scale * JELLY_BODY.drop)
            ax = at.x; ay = at.y; az = at.z
          }
          const o = this.jellyCount++ * 4, h = HUES[it.hue]
          this.jellyAt[o] = ax; this.jellyAt[o + 1] = ay; this.jellyAt[o + 2] = az; this.jellyAt[o + 3] = it.scale
          this.jellyPose[o] = 0; this.jellyPose[o + 1] = 0; this.jellyPose[o + 2] = it.pulse ?? it.phase; this.jellyPose[o + 3] = it.flare
          this.jellyTint[o] = h[0]; this.jellyTint[o + 1] = h[1]; this.jellyTint[o + 2] = h[2]; this.jellyTint[o + 3] = fade
        }
        for (let mi = 0; mi < mantas.length; mi++) {
          const it = mantas[mi]
          if (it.rank >= share || this.mantaCount >= MANTA_CAPACITY) continue
          if (Math.abs(it.y - eye.y) >= FAUNA_REACH + it.heave) { it.flare = 0; continue }
          const mdx = it.cx + offX, mdz = it.cz + offZ
          const mReach = FAUNA_REACH + (it.a > it.b ? it.a : it.b)
          if (mdx * mdx + mdz * mdz >= mReach * mReach) { it.flare = 0; continue }
          const th = it.phase * Math.PI * 2 + t * it.rate, ct = it.ct, st = it.st
          const cosTh = Math.cos(th), sinTh = Math.sin(th)
          const ex = cosTh * it.a, ez = sinTh * it.b, tx = -sinTh * it.a * it.rate, tz = cosTh * it.b * it.rate
          const rxLocal = ex * ct - ez * st, rzLocal = ex * st + ez * ct
          const x = it.cx + sx + rxLocal, z = it.cz + sz + rzLocal
          const y = it.y + Math.sin(t13 + it.phase * 40) * it.heave
          const fade = this.fade(x, y, z, eye)
          if (!(fade > 0)) { it.flare = 0; continue }
          // Forward is the model's -z: heading turns it to the direction of travel.
          const vx = tx * ct - tz * st, vz = tx * st + tz * ct, heading = Math.atan2(-vx, -vz)
          const inStimBox = hasStim && x >= stimMinX && x <= stimMaxX && y >= stimMinY && y <= stimMaxY && z >= stimMinZ && z <= stimMaxZ
          if (inStimBox || it.flare !== 0) {
            this.react(it, x, y, z, it.scale, stimuli, inStimBox, kFlareUp, kFlareDown, kDriftUp, kDriftDown, 0, true)
          }
          this.pass(it, it.cx + sx, it.cz + sz, x, y, z, stimuli, previous)
          const ax = x + it.ox, ay = y + it.oy, az = z + it.oz
          // Lean into the circuit's turn, and away from whatever it is drifting round.
          let bank: number
          const vLenSq = vx * vx + vz * vz
          if (it.ox === 0 && it.oz === 0) {
            const inwardRaw = vLenSq > 1e-12 ? rxLocal * vz - rzLocal * vx : -rxLocal
            bank = -Math.sign(inwardRaw) * 0.2
          } else {
            let rx = 1, rz = 0
            if (vLenSq > 1e-12) {
              const invV = 1 / Math.sqrt(vLenSq)
              rx = -vz * invV
              rz = vx * invV
            }
            const inward = -rxLocal * rx - rzLocal * rz, aside = it.ox * rx + it.oz * rz
            bank = -Math.sign(inward) * 0.2 - Math.max(-0.6, Math.min(0.6, aside * 0.14))
          }
          const o = this.mantaCount++ * 4, h = HUES[it.hue]
          this.mantaAt[o] = ax; this.mantaAt[o + 1] = ay; this.mantaAt[o + 2] = az; this.mantaAt[o + 3] = it.scale
          this.mantaPose[o] = heading; this.mantaPose[o + 1] = bank; this.mantaPose[o + 2] = it.phase; this.mantaPose[o + 3] = it.flare
          this.mantaTint[o] = h[0]; this.mantaTint[o + 1] = h[1]; this.mantaTint[o + 2] = h[2]; this.mantaTint[o + 3] = fade
        }
      }
    }
    if (!anyPopulated) {
      this.emptyI0 = i0; this.emptyI1 = i1; this.emptyJ0 = j0; this.emptyJ1 = j1
    } else {
      this.emptyI0 = NaN
    }
  }

  private fade(x: number, y: number, z: number, eye: { x: number; y: number; z: number }): number {
    const dx = x - eye.x, dy = y - eye.y, dz = z - eye.z
    const d2 = dx * dx + dy * dy + dz * dz
    if (d2 >= FAUNA_REACH_SQ) return 0
    if (d2 <= FAUNA_FADE_SQ) return 1
    return (FAUNA_REACH - Math.sqrt(d2)) * INV_FAUNA_BAND
  }

  private onCircuit(m: Manta, t: number) {
    const a = m.phase * Math.PI * 2 + t * m.rate
    const ex = Math.cos(a) * m.a, ez = Math.sin(a) * m.b
    const p = this.placed
    p.x = ex * m.ct - ez * m.st
    p.y = m.y + Math.sin(t * .13 + m.phase * 40) * m.heave
    p.z = ex * m.st + ez * m.ct
    return p
  }

  /** Find the first reachable point once on departure. Since the circuit
   * never outruns the ray, every later point is also reachable. */
  private intercept(m: Manta, start: number, speed2: number): number {
    const x = m.lastX!, y = m.lastY!, z = m.lastZ!
    let lo = 0, hi = (Math.hypot(x, y - m.y, z) + Math.max(m.a, m.b) + m.heave) / Math.sqrt(speed2)
    for (let i = 0; i < 18; i++) {
      const dt = (lo + hi) * .5, p = this.onCircuit(m, start + dt)
      if ((p.x - x) ** 2 + (p.y - y) ** 2 + (p.z - z) ** 2 <= speed2 * dt * dt) hi = dt
      else lo = dt
    }
    return start + hi
  }

  /**
   * Fold the occupied part of the ellipse into a dive. A stationary hull
   * changes only this short arc, so different viewers can evaluate the
   * whole pass from the same room time without remembering a turn.
   */
  private pass(m: Manta, cx: number, cz: number, x: number, y: number, z: number,
    stimuli: readonly FaunaStimulus[], previous: number): void {
    let px = x, py = y, pz = z
    // Keep the camera out of the wings without treating a distant lens as a hull.
    for (const s of stimuli) {
      if (s.presence !== 0 || !(s.radius > 0) || !Number.isFinite(s.radius)) continue
      const dx = x - s.x, dy = y - s.y, dz = z - s.z
      const d2 = dx * dx + dy * dy + dz * dz, clear = s.radius + m.scale
      if (!(d2 < clear * clear)) continue
      if (d2 < 1e-6) { py -= clear; continue }
      const k = clear / Math.sqrt(d2) - 1
      px += k * dx; py += k * dy; pz += k * dz
    }
    let depth = 0, nx = 0, nz = 0, lift = 0
    for (const s of stimuli) {
      if (!(s.radius > 0) || s.presence === 0 || !Number.isFinite(s.x + s.y + s.z + s.radius + s.vx + s.vy + s.vz)) continue
      const clear = s.radius + m.scale + 1
      // Include the part of a landing or departure that crosses this arc,
      // even when the vehicle has already lifted out of the wing's reach.
      const margin = clear + AVOID_MARGIN
      const lead = margin / Math.max(.1, Math.min(m.a, m.b) * Math.abs(m.rate))
      const dy = s.y - m.y
      if (Math.abs(dy) > clear + m.heave + Math.min(margin, Math.abs(s.vy) * lead)) continue
      const hx = s.x - cx, hz = s.z - cz
      // Use the ellipse gradient at the hull. Cutting radially across
      // the tight end of the circuit can catch the tail.
      const u = (hx * m.ct + hz * m.st) / (m.a * m.a), v = (hz * m.ct - hx * m.st) / (m.b * m.b)
      const len = Math.hypot(u, v)
      if (!len) continue
      const dx = (u * m.ct - v * m.st) / len, dz = (u * m.st + v * m.ct) / len
      const span = Math.hypot(u * m.a, v * m.b) / len
      if (Math.abs(hx * dx + hz * dz - span) > clear + Math.min(margin, lead * Math.hypot(s.vx, s.vz))) continue
      const amount = (px - cx) * dx + (pz - cz) * dz - (span - clear)
      const sign = dy < -m.heave ? 1 : -1
      // Resolve equal cuts geometrically, independent of vehicle order.
      const first = dx !== nx ? dx > nx : dz !== nz ? dz > nz : sign < lift
      if (amount > depth || (amount === depth && first)) {
        depth = amount; nx = dx; nz = dz; lift = sign
      }
    }
    const speed2 = (Math.max(m.a, m.b) * m.rate) ** 2 + (.13 * m.heave) ** 2
    if (depth > 0) {
      m.diving = true
      m.rejoin = undefined
      // Round the corner with slope between zero and one.
      depth = depth < .5 ? depth * depth : depth - .25
      px -= depth * nx; pz -= depth * nz; py += depth * lift
    } else if (m.lastTime !== previous) {
      m.diving = false
      m.rejoin = undefined
    } else if (m.diving || m.rejoin !== undefined) {
      // A vehicle can disappear in mid-dive. Do not finish a needless
      // dive or chase the free point for half a lap. Meet it ahead instead.
      const dt = this.time - previous
      if (m.diving && dt > 0) {
        m.diving = false
        const d2 = (px - cx - m.lastX!) ** 2 + (py - m.lastY!) ** 2 + (pz - cz - m.lastZ!) ** 2
        if (d2 > speed2 * dt * dt && speed2 > 0) m.rejoin = this.intercept(m, previous, speed2)
      }
      if (m.rejoin !== undefined && this.time < m.rejoin) {
        const end = this.onCircuit(m, m.rejoin), u = dt / (m.rejoin - previous)
        px = cx + m.lastX! + (end.x - m.lastX!) * u
        py = m.lastY! + (end.y - m.lastY!) * u
        pz = cz + m.lastZ! + (end.z - m.lastZ!) * u
      } else m.rejoin = undefined
    }
    if (px !== x || py !== y || pz !== z) {
      if (!isOceanWaterAt(this.water, px, pz)) { px = x; pz = z }
      const top = (this.water.liquidHeightAt?.(px, pz) ?? Infinity) - m.scale - .6
      py = Math.min(top, Math.max(this.water.heightAt(px, pz) + m.scale + .4, py))
    }

    // At the proposed X,Z, every nearby hull excludes a vertical interval.
    // Find both ends of their union at this point. Moving the ray clear of
    // one hull must never put it back inside another, even off the free orbit.
    let below = py, above = py
    for (let cut = 0; cut < stimuli.length; cut++) {
      const lo = below, hi = above
      for (const s of stimuli) {
        if (!(s.radius > 0) || s.presence === 0 || !Number.isFinite(s.radius)) continue
        const dx = px - s.x, dz = pz - s.z
        const reach2 = (s.radius + m.scale + .1) ** 2 - dx * dx - dz * dz
        if (!(reach2 > 0)) continue
        const height = Math.sqrt(reach2)
        if (Math.abs(lo - s.y) < height) below = Math.min(below, s.y - height)
        if (Math.abs(hi - s.y) < height) above = Math.max(above, s.y + height)
      }
      if (lo === below && hi === above) break
    }
    if (below < above) {
      const top = (this.water.liquidHeightAt?.(px, pz) ?? Infinity) - m.scale - .6
      const bed = this.water.heightAt(px, pz) + m.scale + .4
      const down = above > top || (below >= bed && py - below <= above - py)
      py = Math.min(top, Math.max(bed, down ? below : above))
    }

    // A moving or departing hull can change the chord faster than the ray
    // swims. Limit actual travel in the orbit's frame, even across the wrap.
    // On entry and after culling there is no previous visible step to bound.
    if (m.lastTime === previous && m.lastX !== undefined && m.lastY !== undefined && m.lastZ !== undefined) {
      const dx = px - cx - m.lastX, dy = py - m.lastY, dz = pz - cz - m.lastZ
      // Differentiate the ellipse and its vertical heave. Use the same
      // bound right through the return, including at room-clock precision.
      const dt = this.time - previous, step2 = dx * dx + dy * dy + dz * dz
      const k = strokeFraction(step2, speed2, dt)
      if (k < 1) {
        px = cx + m.lastX + k * dx; py = m.lastY + k * dy; pz = cz + m.lastZ + k * dz
      }
      // Bound the whole step by the separating plane at the previous
      // point. Carry that plane with the hull. Only the ray's displacement
      // can be shortened, since the vehicle still makes its full move.
      let fraction = 1
      const fromX = cx + m.lastX, fromZ = cz + m.lastZ
      const sx = px - fromX, sy = py - m.lastY, sz = pz - fromZ
      for (const s of stimuli) {
        if (!(s.radius > 0) || s.presence === 0 || !Number.isFinite(s.radius)) continue
        const qx = fromX - s.x + dt * s.vx, qy = m.lastY - s.y + dt * s.vy, qz = fromZ - s.z + dt * s.vz
        const approach = -(qx * sx + qy * sy + qz * sz)
        if (!(approach > 0)) continue
        const distance = Math.sqrt(qx * qx + qy * qy + qz * qz)
        const room = distance * (distance - s.radius - m.scale) - dt * (qx * s.vx + qy * s.vy + qz * s.vz)
        fraction = Math.min(fraction, Math.max(0, room / approach))
      }
      if (fraction < 1) {
        px = fromX + fraction * sx; py = m.lastY + fraction * sy; pz = fromZ + fraction * sz
      }
    }
    m.lastX = px - cx; m.lastY = py; m.lastZ = pz - cz; m.lastTime = this.time
    m.ox = px - x; m.oy = py - y; m.oz = pz - z
  }

  /**
   * Ease a creature's flare and drift toward what the vehicles ask, and return where it is drawn.
   * Its body is a ball of `radius` centred `drop` metres under the point it is drawn from.
   */
  private react(
    it: Reactive, x: number, y: number, z: number, radius: number, stimuli: readonly FaunaStimulus[], inStimBox: boolean,
    kFlareUp: number, kFlareDown: number, kDriftUp: number, kDriftDown: number, drop = 0, flareOnly = false,
  ) {
    const cy = y - drop
    let flare = 0, tx = 0, ty = 0, tz = 0
    if (inStimBox) {
      const sSpeed = this.stimSpeed, sBase = this.stimBaseReach
      const sWx = this.stimWx, sWy = this.stimWy, sWz = this.stimWz, sInvW2 = this.stimInvW2, sWakeGain = this.stimWakeGain
      const sFx = this.stimFx, sFy = this.stimFy, sFz = this.stimFz
      for (let i = 0; i < stimuli.length; i++) {
        const baseReach = sBase[i]
        if (!(baseReach >= 0)) continue
        const s = stimuli[i]
        const dx = x - s.x, dy = cy - s.y, dz = z - s.z
        const d2 = dx * dx + dy * dy + dz * dz
        const maxReach = baseReach + radius
        if (!(d2 < maxReach * maxReach)) continue
        const d = Math.sqrt(d2)
        const speed = sSpeed[i]
        let wake = 0
        if (speed > 0) {
          const invW2 = sInvW2[i]
          const wx = sWx[i], wy = sWy[i], wz = sWz[i]
          const along = invW2 > 0 ? Math.max(0, Math.min(1, (dx * wx + dy * wy + dz * wz) * invW2)) : 0
          const wdx = dx - wx * along, wdy = dy - wy * along, wdz = dz - wz * along
          const wd2 = wdx * wdx + wdy * wdy + wdz * wdz
          if (wd2 < WAKE_REACH_SQ) wake = sWakeGain[i] * (1 - Math.sqrt(wd2) * INV_WAKE_REACH)
        }
        let beam = 0
        if (s.beam > 0 && d > 1e-3 && d < BEAM_REACH) {
          const c = (dx * s.fx + dy * s.fy + dz * s.fz) / d
          const cone = Math.max(0, Math.min(1, (c - BEAM_OUTER) * INV_BEAM_RANGE))
          beam = s.beam * cone * cone * (3 - 2 * cone) * (1 - d * INV_BEAM_REACH)
        }
        let touch = 0
        if (s.radius > 0 && (s.presence ?? 1) > 0) {
          const close = Math.max(0, Math.min(1, 1 - (d - s.radius - radius) * INV_PRESENCE_REACH))
          touch = (s.presence ?? 1) * close * (PRESENCE_GLOW + (1 - PRESENCE_GLOW) * close * close)
        }
        const flash = s.flash ? s.flash * Math.max(0, 1 - d * INV_FLASH_REACH) : 0
        const fVal = Math.min(1, Math.max(wake, beam, touch, flash))
        if (fVal > flare) flare = fVal
        if (!flareOnly && s.radius > 0) {
          const hx = x - sFx[i], hy = cy - sFy[i], hz = z - sFz[i]
          const keep = s.radius + radius + AVOID_MARGIN
          const r2 = hx * hx + hy * hy + hz * hz
          if (r2 < keep * keep) {
            const r = Math.sqrt(r2)
            const kPush = (keep - r) / Math.max(r, 1e-3)
            if (r < 1e-3) { ty -= keep - r } else { tx += hx * kPush; ty += hy * kPush; tz += hz * kPush }
          }
        }
      }
    }
    const p = this.placed
    if (flare === 0 && it.flare === 0 && tx === 0 && ty === 0 && tz === 0 && it.ox === 0 && it.oy === 0 && it.oz === 0) {
      p.x = x; p.y = y; p.z = z
      return p
    }
    // Quick to light and to give way, slow to settle: a startle and a long exhale.
    it.flare += (flare - it.flare) * (flare > it.flare ? kFlareUp : kFlareDown)
    if (flare === 0 && it.flare < 1e-4) it.flare = 0
    if (flareOnly) return p
    const growing = tx * tx + ty * ty + tz * tz > it.ox * it.ox + it.oy * it.oy + it.oz * it.oz
    const k = growing ? kDriftUp : kDriftDown
    it.ox += (tx - it.ox) * k; it.oy += (ty - it.oy) * k; it.oz += (tz - it.oz) * k
    p.x = x + it.ox; p.y = cy + it.oy; p.z = z + it.oz
    const driftL1 = Math.abs(it.ox) + Math.abs(it.oy) + Math.abs(it.oz)
    if (driftL1 > 0.02) {
      // However fast the hull came, the creature is never drawn inside it.
      if (inStimBox || driftL1 >= 2.5) {
        for (let i = 0; i < stimuli.length; i++) {
          const s = stimuli[i]
          if (!(s.radius > 0)) continue
          const dx = p.x - s.x, dy = p.y - s.y, dz = p.z - s.z, least = s.radius + radius * 0.6
          const d2 = dx * dx + dy * dy + dz * dz
          if (d2 >= least * least) continue
          const d = Math.sqrt(d2)
          const push = least / Math.max(d, 1e-3)
          if (d < 1e-3) p.y = s.y - least; else { p.x = s.x + dx * push; p.y = s.y + dy * push; p.z = s.z + dz * push }
        }
      }
      // Pushed aside, it still stays in open-ocean water: under the moving surface and off the bed.
      if (!isOceanWaterAt(this.water, p.x, p.z)) { p.x = x; p.z = z }
      const top = (this.water.liquidHeightAt?.(p.x, p.z) ?? Infinity) - radius - 0.6, bed = this.water.heightAt(p.x, p.z) + radius + 0.4
      if (p.y > top) p.y = top
      if (p.y < bed) p.y = Math.min(bed, top)
    } else if (tx === 0 && ty === 0 && tz === 0 && driftL1 < 1e-4) {
      it.ox = 0; it.oy = 0; it.oz = 0
    }
    p.y += drop
    return p
  }
}

/** Positions and the per-vertex part: x and y are the shape's own coordinates, z its kind, w a free value. */
interface Shape { position: number[]; normal: number[]; part: number[]; index: number[] }
const newShape = (): Shape => ({ position: [], normal: [], part: [], index: [] })

/**
 * One jelly of bell radius 1, its crown at the origin's height: a dome that curls in a little
 * past its widest ring, eight thin tentacles from the rim and four broader frilled arms from
 * under the crown. Part: (0 crown to 1 rim or root to tip, turn round the axis 0..1, 0 bell or
 * 1 ribbon, root radius).
 */
export function jellyShape(): Shape {
  const s = newShape(), RINGS = 8, SEGMENTS = 16, SPAN = 100 * Math.PI / 180
  const invR = 1 / RINGS, invS = 1 / SEGMENTS, twoPi = Math.PI * 2
  for (let i = 0; i <= RINGS; i++) {
    const u = i * invR, a = u * SPAN, sinA = Math.sin(a), cosA = Math.cos(a), yPos = cosA * 0.85
    for (let j = 0; j <= SEGMENTS; j++) {
      const v = j * invS, th = v * twoPi, px = sinA * Math.cos(th), pz = sinA * Math.sin(th)
      s.position.push(px, yPos, pz)
      s.normal.push(px, cosA, pz)
      s.part.push(u, v, 0, 0)
    }
  }
  for (let i = 0; i < RINGS; i++) for (let j = 0; j < SEGMENTS; j++) {
    const a = i * (SEGMENTS + 1) + j, b = a + SEGMENTS + 1
    s.index.push(a, b, a + 1, a + 1, b, b + 1)
  }
  const ribbon = (th: number, root: number, y0: number, length: number, width: number, steps: number) => {
    const base = s.position.length / 3, cx = Math.cos(th), cz = Math.sin(th)
    for (let i = 0; i <= steps; i++) for (const side of [-1, 1]) {
      const t = i / steps, w = side * width * (1 - 0.7 * t) * 0.5
      // Laid across the radius, so the ribbon faces outward.
      s.position.push(cx * root - cz * w, y0 - t * length, cz * root + cx * w)
      s.normal.push(cx, 0, cz)
      s.part.push(t, th / (Math.PI * 2), 1, root)
    }
    for (let i = 0; i < steps; i++) { const a = base + i * 2; s.index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3) }
  }
  const rimY = Math.cos(SPAN) * 0.85, rim = Math.sin(SPAN)
  for (let k = 0; k < 8; k++) ribbon((k + 0.5) / 8 * Math.PI * 2, rim * 0.96, rimY, 3.4 + (k % 3) * 0.5, 0.07, 8)
  for (let k = 0; k < 4; k++) ribbon((k + 0.25) / 4 * Math.PI * 2, 0.24, 0.1, 1.7 + (k % 2) * 0.3, 0.3, 6)
  return s
}

/** The back and belly belong to the skin. A rolling fin shows both at once.
 * Only the centre of the disc pays for the eye, gill slits and belly spots. */
function mantaCoat(uv: T.Node<'vec4'>) {
  const span = uv.x.abs(), chord = uv.y, face = uv.w
  return Fn(() => {
    const out = vec3(.043, .072, .12).toVar()
    const pixel = fwidth(uv.xy).length().toVar()
    If(uv.z.lessThan(.5), () => {
      const pale = smoothstep(-.03, .55, face.negate()).mul(float(1).sub(smoothstep(.44, .995, span).mul(.8))).toVar()
      const shoulder = smoothstep(.102, .19, span).mul(float(1).sub(smoothstep(.22, .465, span)))
        .mul(float(1).sub(smoothstep(.026, float(.134).sub(span.mul(.06)), chord.sub(.232).add(span.mul(.17)).abs())))
      out.assign(vec3(.015, .044, .091).add(vec3(.57, .59, .51).mul(pale))
        .add(vec3(.132, .207, .249).mul(shoulder).mul(float(1).sub(pale))))
      If(span.lessThan(.205), () => {
        const detail = float(1).sub(smoothstep(.012, .05, pixel))
        If(chord.lessThan(.065), () => {
          const mouth = float(1).sub(smoothstep(.004, .022, chord)).mul(float(1).sub(smoothstep(.113, .137, span)))
          const eye = vec2(span.sub(.175), chord.sub(.031)).div(vec2(.018, .021)).length()
          const iris = float(1).sub(smoothstep(.78, 1.04, eye)).mul(smoothstep(.02, .126, face))
          const glint = vec2(span.sub(.18), chord.sub(.032)).div(vec2(.005, .003)).length()
          const wet = float(1).sub(smoothstep(.4, 1, glint)).mul(detail).mul(.91).add(.0015)
          out.assign(mix(mix(out, vec3(.005), mouth.mul(.96)), vec3(wet), iris))
        }).ElseIf(face.lessThan(0), () => {
          const g = chord.sub(.105).add(span.sub(.104).mul(span.sub(.104)).mul(7)).toVar()
          const gill = float(1).sub(smoothstep(.06, .18, g.div(.058).fract().sub(.5).abs()))
            .mul(smoothstep(.037, .074, span)).mul(float(1).sub(smoothstep(.114, .16, span)))
            .mul(smoothstep(.005, .02, g)).mul(float(1).sub(smoothstep(.273, .293, g)))
          // Offset the marks on one flank so the two halves do not mirror each other.
          const side = uv.x.lessThan(0).select(1, 0)
          const spot = (x: number, y: number, r: number) => {
            const delta = vec2(span.sub(x).sub(side.mul(.016)), chord.sub(y).sub(side.mul(x * .81 - .049)))
            return float(1).sub(smoothstep(.66 * r, r, delta.length()))
          }
          const spots = spot(.039, .485, .017).add(spot(.062, .521, .008)).add(spot(.018, .517, .01))
            .add(spot(.105, .584, .021)).add(spot(.025, .665, .014)).add(spot(.127, .64, .009))
          out.mulAssign(float(1).sub(gill.mul(.78).add(spots.mul(.86)).mul(pale).mul(detail).clamp()))
        })
      })
    }).ElseIf(uv.z.greaterThan(1.5), () => {
      const tone = smoothstep(-.39, .67, face.negate()).mul(.53).add(.11).add(smoothstep(.75, 1, chord).mul(.079))
      out.assign(vec3(.45, .69, .8).mul(tone))
    })
    return out
  })()
}

type Batch = T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>

function batch(
  shape: Shape | T.InstancedBufferGeometry,
  buffers: readonly [Float32Array, Float32Array, Float32Array],
  material: T.MeshBasicNodeMaterial,
  name: string,
): Batch {
  const g = shape instanceof T.InstancedBufferGeometry ? shape : new T.InstancedBufferGeometry()
  if (!(shape instanceof T.InstancedBufferGeometry)) {
    g.setAttribute('position', new T.Float32BufferAttribute(shape.position, 3))
    g.setAttribute('normal', new T.Float32BufferAttribute(shape.normal, 3))
    g.setAttribute('faunaPart', new T.Float32BufferAttribute(shape.part, 4))
    g.setIndex(shape.index)
  }
  g.setAttribute('faunaAt', new T.InstancedBufferAttribute(buffers[0], 4).setUsage(T.StreamDrawUsage))
  g.setAttribute('faunaPose', new T.InstancedBufferAttribute(buffers[1], 4).setUsage(T.StreamDrawUsage))
  g.setAttribute('faunaTint', new T.InstancedBufferAttribute(buffers[2], 4).setUsage(T.StreamDrawUsage))
  g.instanceCount = 0
  const mesh = new T.Mesh(g, material)
  mesh.name = name
  // Placed by the shader anywhere round the camera: there is no fixed box to cull by.
  mesh.frustumCulled = false
  mesh.castShadow = false
  mesh.receiveShadow = false
  mesh.matrixAutoUpdate = false
  return mesh
}

/** Where the manta a link meets is at room time `t`, the same one for everybody. The lens keeps out of the room she gives to whatever is near. */
export function mantaWhereabouts(field: AbyssalField, share: number, t: number): Whereabouts | undefined {
  const it = field.nearest(share)
  if (!it) return undefined
  const { cx, cz, scale } = it
  return {
    ...mantaCourse(it, waterTime() + t - dayNow()), tall: .4 * scale, long: 2 * scale,
    film: { back: aspect => Math.max(LENS_CLEAR + AVOID_MARGIN + scale + .6, (aspect < 1 ? 4.4 : 2.6) * scale + 1), sides: [.9, -.9, .5, -.5, 1.4, -1.4, 2.2, -2.2], up: .35 * scale, shore: { x: cx, z: cz } },
    about: () => ({ home: cx, hour: 12, way: [] }),
  }
}

/** The two batches and their looks, fed each frame from an AbyssalField. */
export class AbyssalFauna {
  readonly field: AbyssalField
  readonly jellies: Batch
  readonly mantas: Batch
  readonly mantaRig = new MantaRig(MANTA_CAPACITY)
  private readonly unsubscribe: (() => void) | undefined
  private readonly unregisterFocusDepth: () => void
  /** The still water's height near the camera, kept from the last place it stood over water. */
  private level = 0
  private readonly stimuli: FaunaStimulus[] = []
  private readonly lens: FaunaStimulus = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fx: 0, fy: 0, fz: -1, beam: 0, radius: LENS_CLEAR, presence: 0 }
  private sinceKey = 0

  constructor(private readonly scene: T.Scene, private readonly terrain: FaunaTerrain, private readonly camera: T.Camera, covered = false) {
    if (!covered) this.mantaRig.shapeJob.now()
    this.field = new AbyssalField(terrain, terrain.wrapSize ?? terrain.size ?? 2048, terrain.lookIndex?.())
    this.lastMapKey = terrain.mapColourKey?.() ?? ''
    this.lastLookIdx = terrain.lookIndex?.() ?? 0
    this.unsubscribe = terrain.onRegenerate?.(() => {
      if (terrain.regeneratedByReshape?.()) return this.field.shaped()
      clearFaunaFlashes()
      this.field.clear(terrain.lookIndex?.())
    })

    // Precompute frame-constant night smoothstep, base emission, -1/range, and daylight factor on CPU.
    const envVec = new T.Vector3(0.055, -1 / 14, 0.94)
    let envDay = NaN, envGlow = NaN
    const faunaEnv = uniform(envVec).setGroup(renderGroup).onRenderUpdate(() => {
      const day = liquidDaylight.value
      const glowVal = Math.max(0, Math.min(2, waterAbyssalGlow.value))
      if (day !== envDay || glowVal !== envGlow) {
        envDay = day
        envGlow = glowVal
        const t = Math.max(0, Math.min(1, (0.65 - day) * (1 / 0.57)))
        const nightVal = t * t * (3 - 2 * t)
        envVec.set(glowVal * (nightVal * 0.9 + 0.1) * 0.55, -1 / (nightVal * 26 + 14), day * 0.9 + 0.04)
      }
      return envVec
    })
    const emissionBase = faunaEnv.x
    const negInvRange = faunaEnv.y
    const lit = faunaEnv.z
    const at = attribute('faunaAt', 'vec4'), pose = attribute('faunaPose', 'vec4'), tint = attribute('faunaTint', 'vec4'), part = attribute('faunaPart', 'vec4')
    const hue = tint.xyz, flare = pose.w, phase = pose.z.mul(Math.PI * 2).toVar()
    // Two numbers that are the creature's own (0..1), for its tempo and for how often it pulses.
    const own1 = pose.z.mul(7.13).add(0.17).fract(), own2 = pose.z.mul(13.7).add(0.61).fract()
    /** A front at `at` moving along `x`: brightest at the front, with a tail fading behind it. */
    const front = (x: Node, at: Node, tail: number): Node => Fn(() => {
      const out = float(0).toVar()
      const lo = at.sub(tail).toVar()
      If(x.greaterThan(lo).and(x.lessThan(at.add(0.06))), () => {
        If(x.lessThan(at), () => {
          const fade = hermite(x, lo, 1 / tail).toVar()
          out.assign(fade.mul(fade))
        }).Else(() => {
          out.assign(invHermite(x, at, 1 / 0.06))
        })
      })
      return out
    })()
    // A second colour a step round the wheel, for gradients along a tentacle or a wing.
    const hue2 = vec3(hue.z.mul(0.6).add(hue.x.mul(0.45)), hue.x.mul(0.3).add(hue.y.mul(0.5)), hue.y.mul(0.35).add(hue.z.mul(0.75)))
    // Faint by day, alive from dusk. The eye's exposure opens up in the dark, so a little light
    // goes a long way. What a beam or a wake adds is pulses through the body (below), and only
    // a little brightness all over.
    const emission = emissionBase.mul(flare.mul(0.35).add(1))
    // The water's own fog would put out a light at the distance it hides a rock. A thing that
    // shines carries further than a thing that is lit, so the creatures leave the scene fog and
    // fade with distance themselves: soon by day, when they are only glass, far at night.
    // And they thin to nothing in the last metres before the lens, so one drifting past the
    // camera never fills the view. A flared creature can be brighter than white, which bloom
    // turns into a starburst: its light is capped, and dimmed near the lens with its opacity.
    const range = positionWorld.sub(cameraPosition).length().toVar()
    const close = Fn(() => {
      const c = float(1).toVar()
      If(range.lessThan(4), () => {
        If(range.greaterThan(1), () => { c.assign(hermite(range, 1, 1 / 3)) }).Else(() => { c.assign(0) })
      })
      return c
    })().toVar()
    const level = uniform(0).setGroup(renderGroup).onRenderUpdate(() => this.level)
    const wet = cameraInWaterNode
    // Skip both distance and air-view depth exp() when inside the 1 m lens cutout (close == 0) or deep under water.
    const seen = Fn(() => {
      const out = float(0).toVar()
      If(close.greaterThan(0.001), () => {
        const through = range.mul(negInvRange).exp().mul(close).toVar()
        const atten = float(1).toVar()
        If(wet.lessThan(0.999), () => {
          const depth = level.sub(positionWorld.y).max(0).toVar()
          const airAtten = float(0).toVar()
          If(depth.lessThan(63), () => { airAtten.assign(depth.mul(-1 / 4.5).exp().mul(0.7)) })
          atten.assign(wet.add(float(1).sub(wet).mul(airAtten)))
        })
        out.assign(through.mul(atten))
      })
      return out
    })()
    const material = () => { const m = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true }); m.fog = false; return m }

    // Jellies. The bell snaps shut and eases open: the skewed sine spends longer relaxing. Each
    // keeps its own tempo.
    {
      const m = material(), along = part.x, isRibbon = part.z, beat = time.mul(own1.mul(0.7).add(1.15)).add(phase).toVar()
      const squeeze = sin(beat.add(sin(beat).mul(0.7))).mul(0.5).add(0.5).toVar()
      // Branch bell vs ribbon vertex deformation so bell vertices skip radial length/div and 3 ribbon trig waves.
      const bodyPos = Fn(() => {
        const out = vec3(0, 0, 0).toVar()
        If(isRibbon.lessThan(0.5), () => {
          // The rim closes most; the crown lifts as the water is driven out below.
          const bellXZ = positionLocal.xz.mul(float(1).sub(squeeze.mul(0.3).mul(along.mul(along)))).toVar()
          const bellY = positionLocal.y.mul(squeeze.mul(0.14).add(1))
          out.assign(vec3(bellXZ.x, bellY, bellXZ.y))
        }).Else(() => {
          // Ribbons follow the rim in, then trail a wave down their length that lags the beat.
          const radial = positionLocal.xz.mul(inverseSqrt(positionLocal.xz.dot(positionLocal.xz).max(1e-8))).toVar()
          const wave = sin(along.mul(5.5).sub(time.mul(1.7)).add(part.y.mul(17)).add(phase))
          const curl = cos(along.mul(4.1).sub(time.mul(1.3)).add(part.y.mul(11)).add(phase))
          const ribbonXZ = positionLocal.xz.sub(radial.mul(part.w).mul(squeeze.mul(0.3)))
            .add(radial.mul(wave.mul(along).mul(0.3)))
            .add(vec2(radial.y.negate(), radial.x).mul(curl.mul(along).mul(0.22))).toVar()
          const ribbonY = positionLocal.y.mul(sin(beat.sub(along.mul(3))).mul(0.08).add(1))
          out.assign(vec3(ribbonXZ.x, ribbonY, ribbonXZ.y))
        })
        return out
      })().toVar()
      const y = bodyPos.y.add(squeeze.sub(0.5).mul(0.22))
      m.positionNode = vec3(at.x.add(bodyPos.x.mul(at.w)), at.y.add(y.mul(at.w)), at.z.add(bodyPos.z.mul(at.w)))

      // The pulse. Where a point is on the way light travels through the body, 0..1: down the
      // bell from the crown (0) to the margin (0.4), then out along the oral arms under the
      // crown (0.42..0.7) and down the tentacles from the rim (0.45..1).
      const isArm = invHermite(part.w, 0.4, 1 / 0.3).mul(isRibbon).toVar()
      const path = along.mul(0.4).mul(float(1).sub(isRibbon))
        .add(along.mul(0.55).add(0.45).mul(isRibbon.sub(isArm)))
        .add(along.mul(0.28).add(0.42).mul(isArm))
      // Every 9 to 20 seconds, the jelly's own period, a front leaves the crown and takes
      // about three and a half seconds to reach the tips. Between pulses it rests.
      const period = own2.mul(0.06).add(0.05).toVar()
      // Hoist per-instance colour, pulse fronts, emission, and vertex-linear path into packed varyings
      // so fragment pixels skip fract/div/smoothstep setup across every jelly bell and ribbon.
      const vJellyHueEmit = vec4(hue2, emission).toVarying('vJellyHueEmit')
      const vJellyFrontPath = vec4(
        time.mul(period).add(pose.z.mul(5.3)).fract().div(period.mul(3.5)),
        time.mul(0.65).add(pose.z.mul(3.1)).fract().mul(1.5).sub(0.2),
        path,
        isArm,
      ).toVarying('vJellyFrontPath')
      const vJellyHue2 = vJellyHueEmit.xyz
      const vJellyCS = vec2(close, seen.mul(tint.w)).toVarying('vJellyCS')
      const vJellyBase = hue.mul(0.35).add(0.4).mul(lit).mul(0.5).mul(wet).toVarying('vJellyBase')
      // Branch bell vs ribbon shading in the fragment stage so bell pixels skip tentacle sin()
      // waves, ribbon pixels skip bell rim/canal/crown math, and faded jellies skip pulse fronts and all fragment work.
      const jellyOut = Fn(() => {
        const out = vec4(0, 0, 0, 0).toVar()
        If(vJellyCS.y.greaterThan(0.001), () => {
          const pulse = front(vJellyFrontPath.z, vJellyFrontPath.x, 0.4).toVar()
          // Woken, it pulses again and again; calm jellies (~95%) skip the second front completely.
          If(flare.greaterThan(0.001), () => {
            pulse.assign(pulse.max(front(vJellyFrontPath.z, vJellyFrontPath.y, 0.45).mul(flare)))
          })
          // Warmer and paler where the pulse is passing.
          const lit1 = hue.add(vJellyHue2.mul(0.5).add(0.1).sub(hue.mul(0.35)).mul(pulse.mul(0.6)))
          If(isRibbon.lessThan(0.5), () => {
            // The bell: a glassy film that thickens where the eye grazes it, eight canals down it and
            // a margin, all faint at rest. The pulse lights the crown, runs down the canals and
            // flashes round the margin as it arrives there.
            const toCam = cameraPosition.sub(positionWorld).toVar()
            const invDist = inverseSqrt(toCam.dot(toCam).max(1e-8))
            const graze = float(1).sub(attribute('normal', 'vec3').dot(toCam).abs().mul(invDist)).toVar(), rim = graze.mul(graze).toVar()
            out.assign(Fn((_: unknown[], builder: Node) => {
              if (useShaderF16(builder)) {
                enableF16(builder)
                return jellyBellF16({ rim, along, partY: part.y, pulse, lit1, hue2: vJellyHue2 })
              }
              const canalIn = sin(part.y.mul(Math.PI * 16)).abs().toVar()
              const canal = float(0).toVar()
              If(canalIn.greaterThan(0.78), () => { canal.assign(hermite(canalIn, 0.78, 1 / 0.22)) })
              const margin = float(0).toVar()
              const crown = float(0).toVar()
              If(along.lessThan(0.45), () => {
                crown.assign(invHermite(along, 0, 1 / 0.45))
              }).ElseIf(along.greaterThan(0.8), () => {
                margin.assign(hermite(along, 0.8, 1 / 0.2))
              })
              const p95 = pulse.mul(0.95).toVar()
              const bellGlow = lit1.mul(rim.mul(pulse.mul(0.12).add(0.13)).add(canal.mul(p95.add(0.06))).add(margin.mul(p95.add(0.16))).add(0.045))
                .add(vJellyHue2.mul(crown.mul(pulse.mul(0.55).add(0.1))))
              const bellAlpha = rim.mul(0.4).add(canal.mul(0.2)).add(margin.mul(0.3)).add(0.12)
              return vec4(bellGlow, bellAlpha)
            })())
          }).Else(() => {
            // A ribbon slides from the first colour to the second toward its tip. The broad arms
            // light a frilled segment at a time; a tentacle is a faint thread strung with nodes, and
            // each node lights as the pulse reaches it.
            out.assign(Fn((_: unknown[], builder: Node) => {
              if (useShaderF16(builder)) {
                enableF16(builder)
                return jellyRibbonF16({ along, partY: part.y, isArm: vJellyFrontPath.w, pulse, lit1, hue2: vJellyHue2 })
              }
              const tip = float(1).toVar()
              If(along.greaterThan(0.7), () => { tip.assign(invHermite(along, 0.7, 1 / 0.3)) })
              const nodeSin = sin(along.mul(Math.PI * 14).add(part.y.mul(40))).toVar()
              const node = float(0).toVar()
              If(nodeSin.greaterThan(0), () => { node.assign(hermite(nodeSin, 0, 1 / 0.9)) })
              const ribLight = float(0).toVar()
              If(vJellyFrontPath.w.greaterThan(0.5), () => {
                const armLight = sin(along.mul(Math.PI * 5).add(part.y.mul(9))).mul(0.25).add(0.75).mul(pulse.mul(0.75).add(0.07))
                ribLight.assign(armLight)
              }).Else(() => {
                ribLight.assign(node.mul(pulse.mul(1.35).add(0.11)).add(pulse.mul(0.12)).add(0.035))
              })
              const ribbonGlow = lit1.mul(float(1).sub(along)).add(vJellyHue2.mul(along)).mul(ribLight).mul(tip)
              const ribbonAlpha = pulse.mul(0.4).add(node.mul(0.15)).add(0.28).mul(tip)
              return vec4(ribbonGlow, ribbonAlpha)
            })())
          })
        })
        return out
      })().toVar()
      const shine = jellyOut.xyz.mul(vJellyHueEmit.w).toVar()
      const film = jellyOut.w
      m.colorNode = vJellyBase.add(shine.min(1.1)).mul(vJellyCS.x)
      m.opacityNode = film.mul(0.7).mul(wet).add(shine.dot(vec3(0.3, 0.45, 0.25))).clamp(0, 1).mul(vJellyCS.y)
      applyCurve(m)
      this.jellies = batch(jellyShape(), [this.field.jellyAt, this.field.jellyPose, this.field.jellyTint], m, 'abyssal-jellies')
    }

    // The manta's skeleton carries its bank. Turn the entire pose to the heading.
    {
      const m = material()
      m.side = T.FrontSide
      const skin = this.mantaRig.skin.nodes(float(instanceIndex))
      const p = skin.position.mul(at.w).toVar()
      const ch = cos(pose.x).toVar(), sh = sin(pose.x).toVar()
      m.positionNode = at.xyz.add(vec3(p.x.mul(ch).add(p.z.mul(sh)), p.y, p.z.mul(ch).sub(p.x.mul(sh))))
      const uv = part.toVarying('vMantaPart')
      const span = uv.x.abs(), chord = uv.y, isTail = uv.z.min(1)
      const inside = chord.min(float(1).sub(chord)).mul(2).min(float(1).sub(span).mul(3)).mul(float(1).sub(isTail))
      const relief = skin.normal.y.mul(.36).add(.72).toVarying('vMantaRelief')
      const shade = lit.mul(wet).mul(relief).mul(float(1).sub(span.mul(.35)))
      // Light along the outline and down five fin rays, pulsing from the spine to the tips.
      const edge = Fn(() => {
        const e = float(0).toVar()
        If(inside.lessThan(0.16), () => { e.assign(invHermite(inside, 0, 1 / 0.16).mul(float(1).sub(isTail.mul(0.65)))) })
        return e
      })()
      // The pulses keep the manta's own tempo, and swell on two staggered slow periods of its
      // own (30 to 50 s and 65 to 125 s): calm 0.3 resting baseline between swells, full at peak or woken (#188).
      const tide1 = sin(time.mul(own2.mul(0.08).add(0.13)).add(pose.z.mul(19))).mul(0.5).add(0.5)
      const tide2 = sin(time.mul(own1.mul(0.045).add(0.05)).add(pose.z.mul(31))).mul(0.5).add(0.5)
      const tide = tide1.mul(0.6).add(tide2.mul(0.4)).toVar()
      const swell = tide.mul(tide).max(flare).mul(1 - MANTA_REST_FLOOR).add(MANTA_REST_FLOOR)
      // Inside the translucent disc a second layer would leave a dark square
      // at each root. Reach full coverage as the fin or tail clears the skin.
      const emerge = part.z.greaterThan(1.5).select(.45, .17)
      const coverage = part.z.lessThan(.5).select(1, smoothstep(emerge.mul(.6), emerge, part.y))
      const vMantaHueSeen = vec4(hue2, seen.mul(tint.w).mul(coverage)).toVarying('vMantaHueSeen')
      const vMantaWave = vec3(
        emission,
        swell,
        phase.sub(time.mul(own1.mul(0.9).add(1.7))),
      ).toVarying('vMantaWave')
      // Guard manta pulse sin(), edge Hermite, wing fin-ray fract/Hermite, and wash behind visible fade > 0.001.
      const shine = Fn((_: unknown[], builder: Node) => {
        const out = vec3(0, 0, 0).toVar()
        If(vMantaHueSeen.w.greaterThan(0.001), () => {
          if (useShaderF16(builder)) {
            enableF16(builder)
            out.assign(mantaShineF16({
              span, chord, isTail, inside,
              waveZ: vMantaWave.z, waveY: vMantaWave.y, waveX: vMantaWave.x, emissionBase,
              hue1: hue, hue2: vMantaHueSeen.xyz,
            }))
            return
          }
          const pulse = sin(span.add(chord.mul(isTail)).mul(6).add(vMantaWave.z)).mul(0.5).add(0.5).toVar()
          const run = pulse.mul(pulse).mul(vMantaWave.y).toVar()
          const em = hue.mul(edge.mul(run.mul(0.45).add(0.22))).toVar()
          const washOut = vec3(0, 0, 0).toVar()
          If(isTail.lessThan(0.5), () => {
            const ray = float(0).toVar()
            If(span.greaterThan(0.1), () => {
              const rOff = chord.mul(5).fract().sub(0.5).abs().toVar()
              If(rOff.lessThan(0.09), () => {
                const rW = float(1).toVar()
                If(rOff.greaterThan(0.02), () => { rW.assign(invHermite(rOff, 0.02, 1 / 0.07)) })
                const sW = float(1).toVar()
                If(span.lessThan(0.35), () => { sW.assign(hermite(span, 0.1, 1 / 0.25)) })
                ray.assign(rW.mul(sW))
              })
            })
            const wash = hue.mul(float(1).sub(span.mul(0.6))).mul(run.mul(0.05).add(0.035))
            em.addAssign(vMantaHueSeen.xyz.mul(ray.mul(run.mul(0.4).add(0.06))))
            washOut.assign(wash.mul(emissionBase))
          })
          out.assign(em.mul(vMantaWave.x).add(washOut))
        })
        return out
      })().toVar()
      m.colorNode = mantaCoat(uv).mul(shade).add(shine.min(1.1)).mul(close)
      m.opacityNode = float(0.78).mul(wet).add(shine.dot(vec3(0.3, 0.45, 0.25))).clamp(0, 1).mul(vMantaHueSeen.w)
      applyCurve(m)
      this.mantas = batch(this.mantaRig.geometry, [this.field.mantaAt, this.field.mantaPose, this.field.mantaTint], m, 'abyssal-mantas')
    }
    // Preserve the relative order of the two submerged batches on either side of the lens.
    this.mantas.renderOrder = 2
    this.jellies.renderOrder = 3
    this.meshList = [this.mantas, this.jellies]
    this.jellyAttrs = [
      this.jellies.geometry.getAttribute('faunaAt') as T.InstancedBufferAttribute,
      this.jellies.geometry.getAttribute('faunaPose') as T.InstancedBufferAttribute,
      this.jellies.geometry.getAttribute('faunaTint') as T.InstancedBufferAttribute,
    ]
    this.mantaAttrs = [
      this.mantas.geometry.getAttribute('faunaAt') as T.InstancedBufferAttribute,
      this.mantas.geometry.getAttribute('faunaPose') as T.InstancedBufferAttribute,
      this.mantas.geometry.getAttribute('faunaTint') as T.InstancedBufferAttribute,
    ]
    this.mantas.onBeforeRender = () => { this.mantasWarmed = true }
    this.jellies.onBeforeRender = () => { this.jelliesWarmed = true }
    for (const mesh of this.meshList) registerAcrossWater(mesh, 'below')
    scene.add(this.mantas, this.jellies)
    this.unregisterFocusDepth = registerMantaFocusDepth(scene, this.mantas)
  }

  private readonly meshList: readonly Batch[]
  private readonly jellyAttrs: readonly [T.InstancedBufferAttribute, T.InstancedBufferAttribute, T.InstancedBufferAttribute]
  private readonly mantaAttrs: readonly [T.InstancedBufferAttribute, T.InstancedBufferAttribute, T.InstancedBufferAttribute]
  private mantasWarmed = false
  private jelliesWarmed = false
  private lastMapKey = ''
  private lastLookIdx = -1
  private freshWater = false
  private cachedCanonLook = -999
  private cachedCanonAllowed = true

  private isCanonAllowed(checkLook: number): boolean {
    if (checkLook !== this.cachedCanonLook) {
      this.cachedCanonLook = checkLook
      this.cachedCanonAllowed = isFeaturePermitted(
        resolveBiomeContext({ settings: { look: checkLook }, seaKind: 1, seaFrozen: false }),
        'fauna:abyssal-fauna',
      )
    }
    return this.cachedCanonAllowed
  }

  get meshes(): readonly Batch[] { return this.meshList }
  /** How much of the population this device draws; none is drawn, and none is found, at 0. */
  private share = 0
  survey(cells: number): boolean { return this.share <= 0 || this.field.survey(cells) }
  /** Where the manta a link meets is at room time `t` (creatures/meet.ts). */
  whereabouts(animal: string, t: number): Whereabouts | undefined {
    return animal === 'manta' ? mantaWhereabouts(this.field, Math.min(1, waterAbyssalFauna.value * .6 * FAUNA_QUALITY[levelNumber(qualityLevel.value)]), t) : undefined
  }
  visitHomes(visit: Parameters<AbyssalField['visitHomes']>[1]): void { if (this.share > 0) this.field.visitHomes(this.share, visit) }

  /** True when deep-sea fauna will actually run this frame and need vehicle stimuli. */
  needsStimuli(): boolean {
    const checkLook = this.terrain.lookIndex ? this.lastLookIdx : 3
    if (
      this.terrain.isFreshwaterSea?.() ||
      coldOceanLook(checkLook) ||
      !this.isCanonAllowed(checkLook)
    ) return false
    if (!(this.sinceKey <= 0 && waterAbyssalFauna.value > 0 && FAUNA_QUALITY[levelNumber(qualityLevel.value)] > 0)) return false
    if (hasMarsOceans({ look: checkLook, marsOceans: terrainMarsOceans.value })) return false
    return !this.field.isWindowKnownEmpty(this.camera.position, this.terrain.wrapSize ?? this.terrain.size ?? 2048)
  }

  /** Per frame, after the camera is placed. `stimuli` are the vehicles near it, in its image. */
  update(dt: number, stimuli: readonly FaunaStimulus[], knownWaterLevel?: number): void {
    // A slider moving the sea changes the key every frame: lay out again once it has settled.
    const mapKey = this.terrain.mapColourKey?.() ?? ''
    const explicitLook = this.terrain.lookIndex?.()
    const lookIdx = explicitLook ?? 0
    const checkLook = explicitLook ?? 3
    const freshWater = !!this.terrain.isFreshwaterSea?.()
    if (mapKey !== this.lastMapKey || lookIdx !== this.lastLookIdx || freshWater !== this.freshWater) {
      // A brush stroke changes the number of the ground alone, once all of it is in place. Nobody hides for that.
      const besideGround = (key: string) => key.slice(key.indexOf(':'))
      const stroke = !!this.terrain.regeneratedByReshape?.() && lookIdx === this.lastLookIdx && freshWater === this.freshWater && besideGround(mapKey) === besideGround(this.lastMapKey)
      this.lastMapKey = mapKey; this.lastLookIdx = lookIdx
      if (stroke) this.field.shaped()
      else { this.sinceKey = 0.4; this.field.clear(explicitLook) }
      this.freshWater = freshWater
    }
    const canonAllowed = this.isCanonAllowed(checkLook)
    if (freshWater || coldOceanLook(checkLook) || !canonAllowed) {
      this.share = 0
      for (const mesh of this.meshList) {
        mesh.geometry.instanceCount = 0
        mesh.visible = false
      }
      return
    }
    if (!Number.isFinite(dt) || !(dt > 0)) return
    if (this.sinceKey > 0) this.sinceKey -= dt
    // Minimal draws none; Low half. Above that the slider alone decides.
    const quality = FAUNA_QUALITY[levelNumber(qualityLevel.value)]
    const barrenSea = hasMarsOceans({ look: lookIdx, marsOceans: terrainMarsOceans.value })
    const share = this.sinceKey > 0 || barrenSea ? 0 : Math.max(0, Math.min(2, waterAbyssalFauna.value)) * 0.6 * quality
    this.share = share
    if (share <= 0 && this.field.jellyCount === 0 && this.field.mantaCount === 0) {
      if (this.jelliesWarmed) this.jellies.visible = false
      if (this.mantasWarmed) this.mantas.visible = false
      return
    }
    const eye = this.camera.position
    const tileSize = this.terrain.wrapSize ?? this.terrain.size ?? 2048
    // Skip stimulus copying, step() setup, and upload checks when the camera remains in a known-empty window.
    if (
      this.field.jellyCount === 0 &&
      this.field.mantaCount === 0 &&
      this.jellies.geometry.instanceCount === 0 &&
      this.mantas.geometry.instanceCount === 0 &&
      this.field.isWindowKnownEmpty(eye, tileSize)
    ) {
      this.field.time = waterTime()
      if (this.jelliesWarmed) this.jellies.visible = false
      if (this.mantasWarmed) this.mantas.visible = false
      return
    }
    const eyeInOcean = isOceanWaterAt(this.terrain, eye.x, eye.z)
    const level = !eyeInOcean
      ? NaN
      : knownWaterLevel !== undefined
        ? knownWaterLevel
        : (this.terrain.liquidLevelAt?.(eye.x, eye.z) ?? this.terrain.liquidHeightAt?.(eye.x, eye.z) ?? NaN)
    if (Number.isFinite(level)) this.level = level
    // The camera is one more thing to drift round: it wakes nothing, but nothing swims into it.
    const all = this.stimuli, lens = this.lens
    all.length = 0
    for (let i = 0; i < stimuli.length; i++) all.push(stimuli[i])
    lens.x = eye.x; lens.y = eye.y; lens.z = eye.z
    all.push(lens)
    this.field.step(dt, eye, all, Math.min(1, share), tileSize, waterTime())
    this.upload(this.jellies, this.jellyAttrs, this.field.jellyCount, this.jelliesWarmed)
    const job = this.mantaRig.shapeJob
    if (!job.done) void job.sliced()
    this.upload(this.mantas, this.mantaAttrs, job.done ? this.field.mantaCount : 0, this.mantasWarmed)
    this.poseMantas(this.field.time)
  }

  /** Also used by the laboratory, where the population stays in place. */
  poseMantas(seconds: number): void {
    const count = this.mantas.geometry.instanceCount, pose = this.field.mantaPose
    if (count === 0) return
    for (let row = 0; row < count; row++) this.mantaRig.pose(row, seconds, pose[row * 4 + 2], pose[row * 4 + 1])
    this.mantaRig.skin.upload()
  }

  private upload(
    mesh: Batch,
    attrs: readonly [T.InstancedBufferAttribute, T.InstancedBufferAttribute, T.InstancedBufferAttribute],
    count: number, warmed: boolean,
  ): void {
    const g = mesh.geometry
    if (count === 0 && g.instanceCount === 0) {
      if (warmed) mesh.visible = false
      return
    }
    g.instanceCount = count
    if (count === 0) {
      if (warmed) mesh.visible = false
      return
    }
    mesh.visible = true
    const n = count * 4
    this.uploadAttr(attrs[0], n)
    this.uploadAttr(attrs[1], n)
    this.uploadAttr(attrs[2], n)
  }

  private uploadAttr(a: T.InstancedBufferAttribute, n: number): void {
    a.clearUpdateRanges(); a.addUpdateRange(0, n); a.needsUpdate = true
  }

  dispose(): void {
    this.unsubscribe?.()
    this.unregisterFocusDepth()
    this.mantaRig.dispose()
    this.field.clear()
    for (const mesh of this.meshes) { unregisterAcrossWater(mesh); this.scene.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose() }
  }
}

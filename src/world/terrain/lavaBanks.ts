/**
 * Lava banks (issue 401): how a lava river, pool or lake meets the ground beside it.
 *
 * The shipped bank is a bright thread of melt at the contact and untouched ground beside it, so
 * a river reads as a glowing ribbon laid on the land. With lava.bankStyle on:
 *
 *  - the lava's own edge cools to dark crust cut by ember fissures (src/fx/material.ts);
 *  - the ground beside it is sintered black at the contact, charred basalt and ash further out,
 *    and slopes that face the lava take its orange glow (`bankGround`, in the terrain's shader);
 *  - cooled lobes and clinker lie along the bank (LavaBankRocks.ts);
 *  - plants stop short of the hot margin (`bankMargin`, groundcover.ts and flora.ts);
 *  - sparse embers and fumes rise off the bank (LavaBankEmbers.ts).
 *
 * Everything asks one thing, how far the nearest lava is and where, and gets it from here:
 * `bankAt` on the CPU, exact from the rivers' lines and the pools' circles, and in a shader two
 * rolling layers of one texture round the camera (`LavaBankField`: half a metre a texel near, four metres far)
 * that hold the same answer, as RoadField does for roads (terrain/material.ts).
 *
 * It is a look. Nothing here moves the ground, a collider or where lava burns.
 */
import * as THREE from 'three/webgpu'
import { longFrames } from '../../core/longFrames'
import { drain, type SliceStep } from '../../core/sliced'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { Fn, If, Loop, float, floor, fract, max, min, mix, renderGroup, sin, texture, uniform, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, fastNoise3 as mx_noise_float, useShaderF16 } from '../../core/shaderF16'
import { sampleThrough } from '../../core/sharedSampler'
import { landMap } from '../weather/terrainShade'
import { shadeAt } from './seamShift'
import { glowIntensity } from '../../fx/params'
import { lavaBankBounce, lavaBankCrust, lavaBankMargin, lavaBankScorch, lavaBankStyle } from '../../../shared/previewParams'
import { CONTACT_BELOW_REACH, CONTACT_GLOSS_FLOOR, CONTACT_LATERAL, CONTACT_UNDER, lavaContactLocal } from './lavaContact'

type N = any // TSL node; the published types do not compose across calls

const hermite = (x: N, e0: number, invSpan: number): THREE.Node<'float'> => {
  const t = (e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan)).clamp(0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
const invHermite = (x: N, e1: number, invSpan: number): THREE.Node<'float'> =>
  float(1).sub(hermite(x, e1, invSpan))

/** The cooled crust both sides of the contact settle to (the issue's #160c0a, linear): the lava's edge and the sintered ground. */
export const BANK_CRUST_RGB: readonly [number, number, number] = [0.0080, 0.0037, 0.0030]

/**
 * One look: a row of numbers, every one a uniform, so choosing another builds nothing.
 * Distances are metres; the rest are shares or gains.
 */
export interface BankLook {
  /** Depth of lava over its bed, m, under which the surface has skinned over to crust. */
  crustDepth: number
  /** How fully the crust covers the melt under it, 0 to 1. */
  crustCover: number
  /** How far the crust's inner edge wanders, as a share of crustDepth. */
  crustWarp: number
  /** Width of the fissures in the crust, in pattern units, and their light. */
  fissureWidth: number
  fissureGlow: number
  /** Share of the sky's light the crust returns: glassy crust shows the sky. */
  crustSheen: number
  /** Metres of sintered black ground at the contact. */
  sinter: number
  /** Metres over which charred basalt and ash give way to the planet's soil, and how dark it is. */
  scorchReach: number
  scorchDark: number
  /** Share of pale ash in the outer scorch. */
  ash: number
  /** The lava's glow on slopes that face it: strength, and the distance at which it has halved twice. */
  bounce: number
  bounceReach: number
  /** Metres from the lava's edge kept clear of plants. */
  margin: number
  /** Share of the bank that carries lobes and clinker, and embers and fumes, 0 to 1. */
  rocks: number
  embers: number
  fumes: number
  /** Gain on the heat shimmer over glowing lava (post.heat): 1 is the shipped shimmer. */
  shimmer: number
}

export const BANK_LOOKS: readonly BankLook[] = [
  // 1 Pahoehoe Crust: balanced ropy crust, warm amber fissures, natural levees.
  { crustDepth: 0.62, crustCover: 0.9, crustWarp: 0.55, fissureWidth: 0.05, fissureGlow: 0.55, crustSheen: 0.05, sinter: 1.9, scorchReach: 5, scorchDark: 0.9, ash: 0.35, bounce: 0.55, bounceReach: 7.5, margin: 2.8, rocks: 0.6, embers: 0.5, fumes: 0.45, shimmer: 1.15 },
  // 2 Obsidian Scorch: deeper glassy black crust, sharp bright veins, stronger glow on the banks.
  { crustDepth: 0.72, crustCover: 1, crustWarp: 0.4, fissureWidth: 0.032, fissureGlow: 1.0, crustSheen: 0.16, sinter: 2.6, scorchReach: 6, scorchDark: 1, ash: 0.12, bounce: 0.95, bounceReach: 8.5, margin: 3.3, rocks: 0.45, embers: 0.4, fumes: 0.3, shimmer: 1 },
  // 3 Smoldering Caldera: wide warm ember banks, denser clinker, more fumes and shimmer.
  { crustDepth: 0.95, crustCover: 0.78, crustWarp: 0.7, fissureWidth: 0.075, fissureGlow: 0.8, crustSheen: 0.04, sinter: 2.1, scorchReach: 7.5, scorchDark: 0.86, ash: 0.5, bounce: 0.75, bounceReach: 10, margin: 3.8, rocks: 1, embers: 1, fumes: 0.9, shimmer: 1.6 },
]
const OFF: BankLook = { crustDepth: 0, crustCover: 0, crustWarp: 0, fissureWidth: 0.05, fissureGlow: 0, crustSheen: 0, sinter: 0, scorchReach: 1, scorchDark: 0, ash: 0, bounce: 0, bounceReach: 1, margin: 0, rocks: 0, embers: 0, fumes: 0, shimmer: 1 }

/** The setting as a whole number 0 to 3, whatever it holds. */
export function bankStyleNow(): number {
  const v = Number(lavaBankStyle.value)
  return Number.isFinite(v) ? Math.max(0, Math.min(BANK_LOOKS.length, Math.round(v))) : 0
}
const scaled = (v: number) => (Number.isFinite(v) ? Math.max(0, v) : 1)
/** The look in force, with the sliders' scales on it; every number 0 when the setting is 0. */
export function bankLookNow(out: BankLook = { ...OFF }): BankLook {
  const style = bankStyleNow()
  const look = style > 0 ? BANK_LOOKS[style - 1] : OFF
  Object.assign(out, look)
  if (style === 0) return out
  out.crustDepth *= scaled(lavaBankCrust.value)
  const scorch = scaled(lavaBankScorch.value)
  out.sinter *= scorch; out.scorchDark = Math.min(1, out.scorchDark * scorch)
  out.bounce *= scaled(lavaBankBounce.value)
  out.margin *= scaled(lavaBankMargin.value)
  return out
}

/** Gain on the heat shimmer over glowing lava now: 1 with the setting off. */
export function bankShimmerNow(): number {
  const style = bankStyleNow()
  return style > 0 ? BANK_LOOKS[style - 1].shimmer : 1
}

/** Metres from the lava's edge kept clear of plants now: 0 with the setting off. */
export function bankMarginNow(): number {
  const style = bankStyleNow()
  return style > 0 ? BANK_LOOKS[style - 1].margin * scaled(lavaBankMargin.value) : 0
}

// ---- Where the lava is ---------------------------------------------------------------------

/** A river as it is drawn: its line (y the liquid's surface) and half its width. */
export interface BankStrip {
  points: readonly { x: number; y: number; z: number }[]
  half: number
  impacts?: readonly { x: number; y: number; z: number; dx: number; dz: number; half: number }[]
}
/** A pool or the lake. */
export interface BankDisc { x: number; z: number; radius: number; surface: number }
export interface BankSources { strips: readonly BankStrip[]; discs: readonly BankDisc[]; worldSize: number }

/**
 * What `bankAt` found: metres to the lava's edge (0 inside it), the unit direction to it and its
 * surface there. Those four are unchanged by #685.
 *
 * #685, optional to read: inside lava, the level of the body that is seen there (`insideSurface`):
 * the containing body with the highest surface, as lavaSurfaceAt chooses, whatever order the sources
 * come in. `inside` is metres from that body's mapped edge (0 outside every body). The trial contact
 * (lavaContact.ts) takes its level from it; the mapped edge is never the wet line.
 */
export interface BankHit { distance: number; dirX: number; dirZ: number; surface: number; inside?: number; insideSurface?: number }
const NO_HIT = 1e9

/**
 * The nearest lava edge to (x, z) within `reach` metres. Returns false when there is none, and
 * `out.distance` is then large. The world repeats every `worldSize` metres.
 */
export function bankAt(sources: BankSources, x: number, z: number, reach: number, out: BankHit): boolean {
  out.distance = NO_HIT; out.dirX = 0; out.dirZ = 0; out.surface = 0
  out.inside = 0; out.insideSurface = 0
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(reach) || !(reach > 0)) return false
  const size = sources.worldSize, halfSize = size * 0.5, invSize = size > 0 ? 1 / size : 0
  let best = reach
  // The visible containing body (#685): highest surface, then deepest, so the same body whatever the
  // order. Every prune below keeps a containing body (its span is at least its own radius or half
  // width), so none is missed.
  let inside = 0, insideSurface = -Infinity
  const discs = sources.discs
  for (let di = 0; di < discs.length; di++) {
    const disc = discs[di]
    let dx = disc.x - x
    if (invSize > 0 && (dx > halfSize || dx < -halfSize)) dx -= size * Math.round(dx * invSize)
    const span = best + disc.radius
    if (dx >= span || dx <= -span) continue
    let dz = disc.z - z
    if (invSize > 0 && (dz > halfSize || dz < -halfSize)) dz -= size * Math.round(dz * invSize)
    if (dz >= span || dz <= -span) continue
    const c2 = dx * dx + dz * dz
    if (c2 >= span * span) continue
    const centre = Math.sqrt(c2), d = centre > disc.radius ? centre - disc.radius : 0
    if (centre < disc.radius) {
      const depth = disc.radius - centre
      if (disc.surface > insideSurface || (disc.surface === insideSurface && depth > inside)) { inside = depth; insideSurface = disc.surface }
    }
    if (d >= best) continue
    best = d
    const inv = centre > 1e-6 ? 1 / centre : 0
    out.distance = d; out.dirX = dx * inv; out.dirZ = dz * inv; out.surface = disc.surface
  }
  const strips = sources.strips
  for (let si = 0; si < strips.length; si++) {
    const strip = strips[si], pts = strip.points, halfW = strip.half
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], c = pts[i + 1]
      const sx = c.x - a.x, sz = c.z - a.z, len2 = sx * sx + sz * sz
      if (len2 < 1e-12) continue
      let ax = a.x - x
      if (invSize > 0) {
        const mx = ax + sx * 0.5
        if (mx > halfSize || mx < -halfSize) ax -= size * Math.round(mx * invSize)
      }
      const span = best + halfW
      const bx = ax + sx
      if ((ax < bx ? ax : bx) > span || (ax > bx ? ax : bx) < -span) continue
      let az = a.z - z
      if (invSize > 0) {
        const mz = az + sz * 0.5
        if (mz > halfSize || mz < -halfSize) az -= size * Math.round(mz * invSize)
      }
      const bz = az + sz
      if ((az < bz ? az : bz) > span || (az > bz ? az : bz) < -span) continue
      let t = -(ax * sx + az * sz) / len2
      if (t < 0) t = 0
      else if (t > 1) t = 1
      const px = ax + sx * t, pz = az + sz * t
      const c2 = px * px + pz * pz
      if (c2 >= span * span) continue
      const centre = Math.sqrt(c2), d = centre > halfW ? centre - halfW : 0
      if (centre < halfW) {
        const depth = halfW - centre, level = a.y + (c.y - a.y) * t
        if (level > insideSurface || (level === insideSurface && depth > inside)) { inside = depth; insideSurface = level }
      }
      if (d >= best) continue
      best = d
      const inv = centre > 1e-6 ? 1 / centre : 0
      out.distance = d; out.dirX = px * inv; out.dirZ = pz * inv; out.surface = a.y + (c.y - a.y) * t
    }
  }
  if (inside > 0) { out.inside = inside; out.insideSurface = insideSurface }
  return out.distance < NO_HIT
}

/**
 * The plants that stay when a player keeps `margin` metres of bank bare on their own screen. That setting
 * may only hide: each client plans the same plants in the same places first, so friends see the same ones (#1093).
 */
export function clearOfBanks<T extends { x: number; z: number }>(
  plants: readonly T[], radius: (plant: T) => number, margin: number, ...lava: readonly BankSources[]
): T[] {
  const hit: BankHit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
  return plants.filter(p => !lava.some(sources => bankAt(sources, p.x, p.z, margin + radius(p), hit)))
}

/**
 * Whether a plant may stand at (x, z): not within the look's margin of the lava's edge. The
 * margin is ragged (`ragged` is any number in 0..1 that varies over a few metres, a hash of the
 * place) so the bare ground has no drawn outline. With the setting off every place may.
 */
export function bankAllowsPlant(distance: number, margin: number, ragged: number): boolean {
  if (!(margin > 0)) return true
  return distance > margin * (0.62 + 0.6 * Math.min(1, Math.max(0, ragged)))
}

// ---- The rolling field ---------------------------------------------------------------------

const FIELD_N = 256
const FIELD_MASK = FIELD_N - 1
/** Metres a texel, near and far, and the lava's reach each holds. */
export const BANK_NEAR_CELL = 0.5, BANK_FAR_CELL = 4
export const BANK_NEAR_REACH = 12, BANK_FAR_REACH = 28
// Fire ground catches the river over a longer distance. Both layers must
// hold the nearest source out past the end of the inverse square falloff.
const FIRE_BOUNCE = 13
/** The near field is used inside this distance of the camera, the far one out to the second. */
export const BANK_NEAR_RANGE = 52, BANK_FAR_RANGE = 440
/**
 * Roll the toroidal window every 4 texels (2.0 m near, 16.0 m far) and at most one axis per frame
 * during continuous driving (#1350). Keeps >= 61.5 m of valid near field ahead of the camera
 * (well past BANK_NEAR_RANGE = 52 m) while cutting per-update work from 7,936 texels to 1,024.
 */
export const BANK_ROLL_HYSTERESIS = 4
const HYSTERESIS = BANK_ROLL_HYSTERESIS
/** Texels along a tile's side: a window is written a tile at a time. */
const TILE = 16
/** Segments grouped under one AABB slice for fast spatial rejection (#1350). */
const SLICE_SEGS = 16
/** Reusable flat scratch capacities for per-tile disc and segment stamping (zero per-tile allocations). */
const DISC_STRIDE = 4
const SEG_STRIDE = 12

interface BankSlice {
  cx: number
  cz: number
  hx: number
  hz: number
  half: number
  count: number
  /** Stride 8: [ax, az, sx, sz, len2, ay, dy, 0] in continuous coordinates around (cx, cz). */
  segs: Float64Array
}

interface PreparedSources {
  readonly sources: BankSources
  readonly discs: readonly BankDisc[]
  readonly slices: readonly BankSlice[]
  readonly worldSize: number
  /** Largest feature half-extent (disc radius or strip half-width + half segment span), for wrap-safety checks. */
  readonly maxExtent: number
}

const preparedCache = new WeakMap<BankSources, PreparedSources>()

/** A piece of ground, by its middle and half its sides, metres. */
interface Ground { cx: number; cz: number; hx: number; hz: number }

/** The ground under lava that is in one of these and not in the other: what somebody poured, moved or dried up (#542). */
function changedLava(was: BankSources, now: BankSources): Ground[] {
  type Point = BankStrip['points'][number]
  const same = (a: Point | undefined, b: Point | undefined) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z
  const changed: Ground[] = []
  for (const [some, others] of [[was, now], [now, was]]) {
    for (const { x, z, radius, surface } of some.discs) {
      if (!others.discs.some(o => o.x === x && o.z === z && o.radius === radius && o.surface === surface)) changed.push({ cx: x, cz: z, hx: radius, hz: radius })
    }
    for (const { points, half } of some.strips) {
      const twin = others.strips.find(o => o.half === half && same(o.points[0], points[0]))?.points
      for (let i = 0; i + 1 < points.length; i++) {
        const a = points[i], b = points[i + 1]
        if (twin && same(a, twin[i]) && same(b, twin[i + 1])) continue
        changed.push({ cx: (a.x + b.x) / 2, cz: (a.z + b.z) / 2, hx: Math.abs(b.x - a.x) / 2 + half, hz: Math.abs(b.z - a.z) / 2 + half })
      }
    }
  }
  return changed
}

function prepareSources(sources: BankSources): PreparedSources {
  const cached = preparedCache.get(sources)
  if (cached) return cached
  const size = sources.worldSize, wrap = size > 0, halfSize = size * 0.5, invSize = wrap ? 1 / size : 0
  const slices: BankSlice[] = []
  let maxExtent = 0
  for (let i = 0; i < sources.discs.length; i++) {
    if (sources.discs[i].radius > maxExtent) maxExtent = sources.discs[i].radius
  }
  const tmp = new Float64Array(SLICE_SEGS * 8)
  for (let si = 0; si < sources.strips.length; si++) {
    const strip = sources.strips[si], pts = strip.points, halfW = strip.half
    if (halfW > maxExtent) maxExtent = halfW
    let i = 0
    while (i + 1 < pts.length) {
      let count = 0
      let anchorX = 0, anchorZ = 0
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
      while (i + 1 < pts.length && count < SLICE_SEGS) {
        const a = pts[i], c = pts[i + 1]
        i++
        const sx = c.x - a.x, sz = c.z - a.z, len2 = sx * sx + sz * sz
        if (len2 < 1e-12) continue
        const segExt = halfW + Math.max(Math.abs(sx), Math.abs(sz)) * 0.5
        if (segExt > maxExtent) maxExtent = segExt
        let ax = a.x, az = a.z
        if (count === 0) {
          anchorX = ax + sx * 0.5
          anchorZ = az + sz * 0.5
        } else if (wrap) {
          const mx = ax + sx * 0.5 - anchorX
          if (mx > halfSize || mx < -halfSize) ax -= size * Math.round(mx * invSize)
          const mz = az + sz * 0.5 - anchorZ
          if (mz > halfSize || mz < -halfSize) az -= size * Math.round(mz * invSize)
        }
        const bx = ax + sx, bz = az + sz
        if (ax < minX) minX = ax
        if (bx < minX) minX = bx
        if (ax > maxX) maxX = ax
        if (bx > maxX) maxX = bx
        if (az < minZ) minZ = az
        if (bz < minZ) minZ = bz
        if (az > maxZ) maxZ = az
        if (bz > maxZ) maxZ = bz
        const o = count * 8
        tmp[o] = ax; tmp[o + 1] = az; tmp[o + 2] = sx; tmp[o + 3] = sz
        tmp[o + 4] = len2; tmp[o + 5] = a.y; tmp[o + 6] = c.y - a.y; tmp[o + 7] = 0
        count++
      }
      if (count > 0) {
        slices.push({
          cx: (minX + maxX) * 0.5,
          cz: (minZ + maxZ) * 0.5,
          hx: (maxX - minX) * 0.5 + halfW,
          hz: (maxZ - minZ) * 0.5 + halfW,
          half: halfW,
          count,
          segs: tmp.slice(0, count * 8),
        })
      }
    }
  }
  const prepared: PreparedSources = { sources, discs: sources.discs, slices, worldSize: size, maxExtent }
  preparedCache.set(sources, prepared)
  return prepared
}

const half = (v: number) => THREE.DataUtils.toHalfFloat(v)
const BYTE_TO_HALF = Uint16Array.from({ length: 256 }, (_, b) => half(b / 255))
const NEAR_LAYER = 0, FAR_LAYER = 1, HISTORY_LAYER = 2, FISSURE_LAYER = 3, FISSURE_SHEETS = 2, BANK_LAYERS = 5
/** A texel of the fissure layer that knows of no line: nothing to point at, and far from one (#898). */
const NO_FISSURE = 1000

/**
 * Near banks (layer 0), far banks (layer 1), and Fire's eruption history (layer 2, #685) share
 * one fragment texture_2d_array binding so Volcanic Ultra stays within the #772 sampled-texture budget.
 */
function bankTexture(size: number): THREE.DataArrayTexture {
  const tex = new THREE.DataArrayTexture(new Uint16Array(size * size * 4 * BANK_LAYERS), size, size, BANK_LAYERS)
  // A new texture knows of no fissure anywhere.
  writeFissuresIntoLayer(tex.image.data as Uint16Array, size, null)
  tex.type = THREE.HalfFloatType
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = tex.minFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.name = 'Lava bank fields'
  return stampSwappableTexture(tex)
}

function writeHistoryIntoLayer(dst: Uint16Array, dstN: number, texels: Uint8Array | null, srcN: number): void {
  const layerLen = dstN * dstN * 4
  const base = HISTORY_LAYER * layerLen
  if (!texels || srcN <= 0) {
    dst.fill(0, base, base + layerLen)
    return
  }
  if (srcN === dstN) {
    for (let k = 0; k < layerLen; k++) dst[base + k] = BYTE_TO_HALF[texels[k]]
    return
  }
  const scale = srcN / dstN
  for (let j = 0; j < dstN; j++) {
    const sy = (j + 0.5) * scale - 0.5
    const y0 = Math.floor(sy), fy = sy - y0
    const j0 = ((y0 % srcN) + srcN) % srcN, j1 = (j0 + 1) % srcN
    const row0 = j0 * srcN, row1 = j1 * srcN
    for (let i = 0; i < dstN; i++) {
      const sx = (i + 0.5) * scale - 0.5
      const x0 = Math.floor(sx), fx = sx - x0
      const i0 = ((x0 % srcN) + srcN) % srcN, i1 = (i0 + 1) % srcN
      const k00 = (row0 + i0) * 4, k10 = (row0 + i1) * 4, k01 = (row1 + i0) * 4, k11 = (row1 + i1) * 4
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy
      const o = base + (j * dstN + i) * 4
      for (let c = 0; c < 4; c++) {
        const v = (texels[k00 + c] * w00 + texels[k10 + c] * w10 + texels[k01 + c] * w01 + texels[k11 + c] * w11) / 255
        dst[o + c] = half(v)
      }
    }
  }
}

/** Fire's fissures (#898, fireFissures.ts) into layers 3 and 4, a sheet each: the field is already FIELD_N texels a side. */
function writeFissuresIntoLayer(dst: Uint16Array, dstN: number, field: Float32Array | null): void {
  const layerLen = dstN * dstN * 4 * FISSURE_SHEETS, base = FISSURE_LAYER * dstN * dstN * 4
  if (!field || field.length !== layerLen) {
    const far = half(NO_FISSURE)
    for (let k = 0; k < layerLen; k += 4) { dst[base + k] = 0; dst[base + k + 1] = 0; dst[base + k + 2] = 0; dst[base + k + 3] = far }
    return
  }
  for (let k = 0; k < layerLen; k++) dst[base + k] = half(field[k])
}

/** The world's own layers alone, for a world whose banks are not drawn: the history, the fissures or both. */
function makeStandaloneHistoryTexture(texels: Uint8Array | null, n: number): THREE.DataArrayTexture {
  if (fissureSource) n = FIELD_N
  const tex = bankTexture(n)
  const data = tex.image.data as Uint16Array
  const layerLen = n * n * 4
  const farNear = half(BANK_NEAR_REACH), farFar = half(BANK_FAR_REACH)
  for (let k = 0; k < layerLen; k += 4) {
    data[k] = farNear
    data[layerLen + k] = farFar
  }
  writeHistoryIntoLayer(data, n, texels, historySource?.n ?? n)
  writeFissuresIntoLayer(data, n, fissureSource)
  tex.name = 'Fire eruption history'
  tex.needsUpdate = true
  return tex
}

/**
 * One rolling window round the camera: per texel (metres to the lava's edge, direction to it x
 * and z, the lava's surface height there). Toroidal, as RoadField: a texel's place in the
 * texture is its world cell modulo the size, so moving the window writes only the new strips.
 */
const FIELD_ROW_BYTES = FIELD_N * 8
const FIELD_ROW_WORDS = FIELD_N * 2

interface BankTexBackend {
  isWebGPUBackend?: boolean
  device?: {
    queue: {
      writeTexture(
        dest: { texture: unknown; origin: { x: number; y: number; z: number } },
        data: ArrayBufferView,
        layout: { offset: number; bytesPerRow: number; rowsPerImage: number },
        size: { width: number; height: number; depthOrArrayLayers: number },
      ): void
    }
  }
  has?(tex: unknown): boolean
  get?(tex: unknown): { texture?: unknown } | undefined
}

let activeBankUpload: ((renderer: { backend?: unknown }) => void) | null = null

class BankWindow {
  private readonly data: Uint16Array
  private readonly data32: Uint32Array
  private ox = NaN
  private oz = NaN
  private readonly hit: BankHit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
  private far = 0
  private stripDiscs: BankDisc[] = []
  private stripSlices: BankSlice[] = []
  private tileDiscBuf = new Float64Array(16 * DISC_STRIDE)
  private tileSegBuf = new Float64Array(64 * SEG_STRIDE)
  /** Counts the writings begun and the clears: a writing that another overtook stops. */
  private turn = 0
  /** A writing was stopped halfway: the texture has not been told of what it wrote. */
  private halfway = false
  private fullDirty = true
  private dirtyRects = new Int32Array(32)
  private dirtyCount = 0
  private subWrites = false
  /** The #685 trial mode these texels were written in. */
  private local = false
  constructor(readonly cell: number, public reach: number, private readonly texture: THREE.DataArrayTexture, readonly layer: number) {
    const length = FIELD_N * FIELD_N * 4
    this.data = (texture.image.data as Uint16Array).subarray(layer * length, (layer + 1) * length)
    this.data32 = new Uint32Array(this.data.buffer, this.data.byteOffset, this.data.byteLength >>> 2)
    this.clear()
  }
  get span(): number { return FIELD_N * this.cell }
  clear(reach = this.reach): void {
    this.reach = reach
    this.far = half(reach)
    this.turn++
    this.halfway = false
    const d = this.data
    for (let i = 0; i < d.length; i += 4) { d[i] = this.far; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 0 }
    this.ox = NaN; this.oz = NaN
    this.fullDirty = true
    this.dirtyCount = 0
    this.commitDirty()
  }
  private markRect(x: number, y: number, w: number, h: number): void {
    if (this.fullDirty || w <= 0 || h <= 0) return
    if (w >= FIELD_N && h >= FIELD_N) {
      this.fullDirty = true
      this.dirtyCount = 0
      return
    }
    const o = this.dirtyCount * 4
    if (o + 4 > this.dirtyRects.length) {
      const next = new Int32Array(this.dirtyRects.length * 2)
      next.set(this.dirtyRects)
      this.dirtyRects = next
    }
    this.dirtyRects[o] = x
    this.dirtyRects[o + 1] = y
    this.dirtyRects[o + 2] = w
    this.dirtyRects[o + 3] = h
    this.dirtyCount++
  }
  private markWorldRect(ix0: number, iz0: number, ix1: number, iz1: number): void {
    const wTotal = ix1 - ix0 + 1
    const hTotal = iz1 - iz0 + 1
    if (wTotal >= FIELD_N && hTotal >= FIELD_N) {
      this.fullDirty = true
      this.dirtyCount = 0
      return
    }
    const x0 = ix0 & FIELD_MASK
    const z0 = iz0 & FIELD_MASK
    const xCount = wTotal >= FIELD_N ? 1 : (x0 + wTotal <= FIELD_N ? 1 : 2)
    const xStart0 = wTotal >= FIELD_N ? 0 : x0
    const xLen0 = wTotal >= FIELD_N ? FIELD_N : (xCount === 1 ? wTotal : FIELD_N - x0)
    const xLen1 = xCount === 2 ? wTotal - xLen0 : 0
    const zCount = hTotal >= FIELD_N ? 1 : (z0 + hTotal <= FIELD_N ? 1 : 2)
    const zStart0 = hTotal >= FIELD_N ? 0 : z0
    const zLen0 = hTotal >= FIELD_N ? FIELD_N : (zCount === 1 ? hTotal : FIELD_N - z0)
    const zLen1 = zCount === 2 ? hTotal - zLen0 : 0
    this.markRect(xStart0, zStart0, xLen0, zLen0)
    if (xCount === 2) this.markRect(0, zStart0, xLen1, zLen0)
    if (zCount === 2) {
      this.markRect(xStart0, 0, xLen0, zLen1)
      if (xCount === 2) this.markRect(0, 0, xLen1, zLen1)
    }
  }
  private commitDirty(): void {
    if (this.subWrites) return
    this.texture.addLayerUpdate(this.layer)
    this.texture.needsUpdate = true
    this.fullDirty = false
    this.dirtyCount = 0
  }
  markFull(): void {
    this.fullDirty = true
    this.dirtyCount = 0
  }
  flush(
    queue: NonNullable<BankTexBackend['device']>['queue'],
    gpuTex: unknown,
    dest: { texture: unknown; origin: { x: number; y: number; z: number } },
    layout: { offset: number; bytesPerRow: number; rowsPerImage: number },
    size: { width: number; height: number; depthOrArrayLayers: number },
    scratchRef: { buf: Uint32Array },
  ): void {
    this.subWrites = true
    if (!this.fullDirty && this.dirtyCount === 0) return
    dest.texture = gpuTex
    dest.origin.z = this.layer
    size.depthOrArrayLayers = 1
    if (this.fullDirty) {
      dest.origin.x = 0
      dest.origin.y = 0
      layout.offset = 0
      layout.bytesPerRow = FIELD_ROW_BYTES
      layout.rowsPerImage = FIELD_N
      size.width = FIELD_N
      size.height = FIELD_N
      queue.writeTexture(dest, this.data, layout, size)
      this.fullDirty = false
      this.dirtyCount = 0
      return
    }
    const rects = this.dirtyRects
    const src32 = this.data32
    for (let i = 0; i < this.dirtyCount; i++) {
      const o = i * 4
      const x = rects[o], y = rects[o + 1], w = rects[o + 2], h = rects[o + 3]
      dest.origin.x = x
      dest.origin.y = y
      size.width = w
      size.height = h
      layout.rowsPerImage = h
      if (w === FIELD_N) {
        layout.offset = y * FIELD_ROW_BYTES
        layout.bytesPerRow = FIELD_ROW_BYTES
        queue.writeTexture(dest, this.data, layout, size)
      } else {
        const rowWords = w * 2
        const need = rowWords * h
        if (need > scratchRef.buf.length) scratchRef.buf = new Uint32Array(need)
        const scratch = scratchRef.buf
        const xWord = x * 2
        for (let r = 0; r < h; r++) {
          const srcOff = (y + r) * FIELD_ROW_WORDS + xWord
          scratch.set(src32.subarray(srcOff, srcOff + rowWords), r * rowWords)
        }
        layout.offset = 0
        layout.bytesPerRow = w * 8
        queue.writeTexture(dest, scratch.subarray(0, need), layout, size)
      }
    }
    this.dirtyCount = 0
  }
  /**
   * Bring the window round (x, z). Returns the texels written.
   * `local`: the #685 trial (lavaContact.ts), which changes the level a texel holds inside lava. Each
   * window keeps the mode it was written in and rewrites itself whole when that changes.
   */
  update(sources: BankSources, x: number, z: number, local = false, deferIncremental = false): number {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 0
    if (local !== this.local) { this.local = local; this.clear() }
    const nx = Math.floor(x / this.cell) - FIELD_N / 2, nz = Math.floor(z / this.cell) - FIELD_N / 2
    const known = Number.isFinite(this.ox) && Number.isFinite(this.oz)
    const adx = known ? Math.abs(nx - this.ox) : Infinity
    const adz = known ? Math.abs(nz - this.oz) : Infinity
    if (known && adx < HYSTERESIS && adz < HYSTERESIS) return 0
    // During continuous driving (neither axis jumped a full tile), roll one axis per frame so
    // diagonal movement never rasterizes and uploads two strips in the same frame (#1350).
    let tx = nx, tz = nz
    if (known && adx < TILE && adz < TILE) {
      if (deferIncremental) return 0
      if (adx >= adz) tz = this.oz
      else tx = this.ox
    }
    return drain(this.moveSteps(sources, tx, tz))
  }
  /** `update` in pieces of a tile (#1343). Left halfway, or overtaken by an `update`, it counts for nothing and the window is written whole. */
  *fillSteps(sources: BankSources, x: number, z: number, local = false): Generator<SliceStep, void> {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return
    if (local !== this.local) { this.local = local; this.clear() }
    const nx = Math.floor(x / this.cell) - FIELD_N / 2, nz = Math.floor(z / this.cell) - FIELD_N / 2
    if (nx !== this.ox || nz !== this.oz) yield* this.moveSteps(sources, nx, nz)
  }
  private *moveSteps(sources: BankSources, nx: number, nz: number): Generator<SliceStep, number> {
    const turn = ++this.turn, ox = this.ox, oz = this.oz, dx = nx - ox, dz = nz - oz
    // Texels of the old place are written over from here on: until the last is there the window stands nowhere.
    this.ox = NaN; this.oz = NaN
    const untold = this.halfway
    this.halfway = true
    const rects: [number, number, number, number][] = []
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.abs(dx) >= FIELD_N || Math.abs(dz) >= FIELD_N) rects.push([nx, nz, nx + FIELD_N - 1, nz + FIELD_N - 1])
    else {
      if (dx > 0) rects.push([ox + FIELD_N, nz, nx + FIELD_N - 1, nz + FIELD_N - 1])
      else if (dx < 0) rects.push([nx, nz, ox - 1, nz + FIELD_N - 1])
      const x0 = Math.max(nx, ox), x1 = Math.min(nx + FIELD_N - 1, ox + FIELD_N - 1)
      if (x0 <= x1) {
        if (dz > 0) rects.push([x0, oz + FIELD_N, x1, nz + FIELD_N - 1])
        else if (dz < 0) rects.push([x0, nz, x1, oz - 1])
      }
    }
    const prepared = prepareSources(sources)
    let written = 0, changed = false
    for (const [ix0, iz0, ix1, iz1] of rects) {
      this.collectStrip(prepared, ix0, iz0, ix1, iz1)
      let anew = untold
      for (let z0 = iz0; z0 <= iz1; z0 += TILE) for (let x0 = ix0; x0 <= ix1; x0 += TILE) {
        if (this.stamp(prepared, x0, z0, Math.min(ix1, x0 + TILE - 1), Math.min(iz1, z0 + TILE - 1))) anew = true
        yield
        if (turn !== this.turn) return written
      }
      if (anew) { this.markWorldRect(ix0, iz0, ix1, iz1); changed = true }
      written += (ix1 - ix0 + 1) * (iz1 - iz0 + 1)
    }
    this.ox = nx; this.oz = nz
    this.halfway = false
    if (changed) this.commitDirty()
    return written
  }
  /**
   * Write again only the tiles that `changed` lava reaches, where the window stands (#542). Returns the texels written.
   * A new world can fill a mostly new window under cover. During an edit the same camera
   * stays put. Even a small spring can reach over half of Fire's near window with its 28 m
   * bank light. Keep its untouched tiles instead of forcing a full rewrite on the next frame.
   */
  renew(sources: BankSources, changed: readonly Ground[], editing: boolean): number {
    const { cell, reach, ox, oz } = this, size = sources.worldSize, side = FIELD_N / TILE, half = this.span / 2
    const stale = new Uint8Array(side * side)
    let count = 0, whole = !Number.isFinite(ox)
    for (const { cx, cz, hx, hz } of changed) {
      if (whole) break
      // In a world this small more than one copy of it could reach the window.
      if (size > 0 && size <= 2 * (half + reach + Math.max(hx, hz))) { whole = true; break }
      let x = cx - (ox * cell + half), z = cz - (oz * cell + half)
      if (size > 0) { x -= size * Math.round(x / size); z -= size * Math.round(z / size) }
      const tile = (at: number) => Math.floor((at + half) / (cell * TILE))
      const x0 = Math.max(0, tile(x - hx - reach)), x1 = Math.min(side - 1, tile(x + hx + reach))
      const z0 = Math.max(0, tile(z - hz - reach)), z1 = Math.min(side - 1, tile(z + hz + reach))
      for (let tz = z0; tz <= z1; tz++) for (let tx = x0; tx <= x1; tx++) if (!stale[tz * side + tx]) { stale[tz * side + tx] = 1; count++ }
    }
    if (whole || (!editing && count > stale.length / 2)) { this.clear(); return 0 }
    if (!count) return 0
    const prepared = prepareSources(sources)
    let anew = false
    for (let tz = 0; tz < side; tz++) for (let tx = 0; tx < side; tx++) {
      if (!stale[tz * side + tx]) continue
      const ix = ox + tx * TILE, iz = oz + tz * TILE, ix1 = ix + TILE - 1, iz1 = iz + TILE - 1
      this.collectStrip(prepared, ix, iz, ix1, iz1)
      if (!this.stamp(prepared, ix, iz, ix1, iz1)) continue
      this.markWorldRect(ix, iz, ix1, iz1)
      anew = true
    }
    if (anew) this.commitDirty()
    return count * TILE * TILE
  }
  /** Gather discs and pre-sliced river chunks overlapping a strip into reusable scratch arrays. */
  private collectStrip(prepared: PreparedSources, ix0: number, iz0: number, ix1: number, iz1: number): void {
    const { cell, reach } = this
    const cx = (ix0 + ix1 + 1) * 0.5 * cell, cz = (iz0 + iz1 + 1) * 0.5 * cell
    const hx = (ix1 - ix0 + 1) * 0.5 * cell + reach, hz = (iz1 - iz0 + 1) * 0.5 * cell + reach
    const size = prepared.worldSize, wrap = size > 0, halfSize = size * 0.5, invSize = wrap ? 1 / size : 0
    const outDiscs = this.stripDiscs
    outDiscs.length = 0
    const discs = prepared.discs
    for (let i = 0; i < discs.length; i++) {
      const d = discs[i]
      let dx = d.x - cx
      if (wrap && (dx > halfSize || dx < -halfSize)) dx -= size * Math.round(dx * invSize)
      if (Math.abs(dx) >= hx + d.radius) continue
      let dz = d.z - cz
      if (wrap && (dz > halfSize || dz < -halfSize)) dz -= size * Math.round(dz * invSize)
      if (Math.abs(dz) < hz + d.radius) outDiscs.push(d)
    }
    const outSlices = this.stripSlices
    outSlices.length = 0
    const slices = prepared.slices
    for (let i = 0; i < slices.length; i++) {
      const sl = slices[i]
      let dx = sl.cx - cx
      if (wrap && (dx > halfSize || dx < -halfSize)) dx -= size * Math.round(dx * invSize)
      if (Math.abs(dx) >= hx + sl.hx) continue
      let dz = sl.cz - cz
      if (wrap && (dz > halfSize || dz < -halfSize)) dz -= size * Math.round(dz * invSize)
      if (Math.abs(dz) < hz + sl.hz) outSlices.push(sl)
    }
  }
  /** Write one tile using pre-unwrapped flat disc/segment arrays; bit-identical to `bankAt` (#1350). */
  private stamp(prepared: PreparedSources, ix0: number, iz0: number, ix1: number, iz1: number): boolean {
    const cell = this.cell, reach = this.reach, far = this.far
    const d32 = this.data32
    const sDiscs = this.stripDiscs, sSlices = this.stripSlices
    if (sDiscs.length === 0 && sSlices.length === 0) {
      let changed = false
      for (let iz = iz0; iz <= iz1; iz++) {
        const row = (iz & FIELD_MASK) * FIELD_N
        for (let ix = ix0; ix <= ix1; ix++) {
          const w = (row + (ix & FIELD_MASK)) * 2
          if (d32[w] !== far || d32[w + 1] !== 0) { d32[w] = far; d32[w + 1] = 0; changed = true }
        }
      }
      return changed
    }
    const tcx = (ix0 + ix1 + 1) * 0.5 * cell, tcz = (iz0 + iz1 + 1) * 0.5 * cell
    const thx = (ix1 - ix0 + 1) * 0.5 * cell, thz = (iz1 - iz0 + 1) * 0.5 * cell
    const hx = thx + reach, hz = thz + reach
    const size = prepared.worldSize, wrap = size > 0, halfSize = size * 0.5, invSize = wrap ? 1 / size : 0
    // Tiny synthetic wrapping worlds where a feature could wrap differently inside one tile fall back to bankAt.
    if (wrap && size <= 2 * (Math.max(thx, thz) + reach + prepared.maxExtent) + 1) {
      return this.stampFallback(prepared.sources, ix0, iz0, ix1, iz1)
    }
    let discCount = 0
    for (let i = 0; i < sDiscs.length; i++) {
      const disc = sDiscs[i]
      let dx = disc.x - tcx
      const kx = wrap && (dx > halfSize || dx < -halfSize) ? Math.round(dx * invSize) : 0
      dx -= size * kx
      if (Math.abs(dx) >= hx + disc.radius) continue
      let dz = disc.z - tcz
      const kz = wrap && (dz > halfSize || dz < -halfSize) ? Math.round(dz * invSize) : 0
      dz -= size * kz
      if (Math.abs(dz) >= hz + disc.radius) continue
      const o = discCount * DISC_STRIDE
      if (o + DISC_STRIDE > this.tileDiscBuf.length) {
        const next = new Float64Array(this.tileDiscBuf.length * 2)
        next.set(this.tileDiscBuf)
        this.tileDiscBuf = next
      }
      this.tileDiscBuf[o] = disc.x - size * kx
      this.tileDiscBuf[o + 1] = disc.z - size * kz
      this.tileDiscBuf[o + 2] = disc.radius
      this.tileDiscBuf[o + 3] = disc.surface
      discCount++
    }
    let segCount = 0
    for (let i = 0; i < sSlices.length; i++) {
      const sl = sSlices[i]
      let sdx = sl.cx - tcx
      const kx = wrap && (sdx > halfSize || sdx < -halfSize) ? Math.round(sdx * invSize) : 0
      sdx -= size * kx
      if (Math.abs(sdx) >= hx + sl.hx) continue
      let sdz = sl.cz - tcz
      const kz = wrap && (sdz > halfSize || sdz < -halfSize) ? Math.round(sdz * invSize) : 0
      sdz -= size * kz
      if (Math.abs(sdz) >= hz + sl.hz) continue
      const shiftX = -size * kx, shiftZ = -size * kz
      const segs = sl.segs, halfW = sl.half, hxHalf = hx + halfW, hzHalf = hz + halfW
      for (let k = 0; k < sl.count; k++) {
        const so = k * 8
        let ax = segs[so] + shiftX, az = segs[so + 1] + shiftZ
        const sx = segs[so + 2], sz = segs[so + 3]
        if (wrap) {
          const mx = ax + sx * 0.5 - tcx
          if (mx > halfSize || mx < -halfSize) ax -= size * Math.round(mx * invSize)
          const mz = az + sz * 0.5 - tcz
          if (mz > halfSize || mz < -halfSize) az -= size * Math.round(mz * invSize)
        }
        const bx = ax + sx, bz = az + sz
        const minX = ax < bx ? ax : bx, maxX = ax > bx ? ax : bx
        if (minX - tcx >= hxHalf || maxX - tcx <= -hxHalf) continue
        const minZ = az < bz ? az : bz, maxZ = az > bz ? az : bz
        if (minZ - tcz >= hzHalf || maxZ - tcz <= -hzHalf) continue
        const o = segCount * SEG_STRIDE
        if (o + SEG_STRIDE > this.tileSegBuf.length) {
          const next = new Float64Array(this.tileSegBuf.length * 2)
          next.set(this.tileSegBuf)
          this.tileSegBuf = next
        }
        const buf = this.tileSegBuf
        buf[o] = ax; buf[o + 1] = az; buf[o + 2] = sx; buf[o + 3] = sz
        buf[o + 4] = segs[so + 4]; buf[o + 5] = halfW; buf[o + 6] = segs[so + 5]; buf[o + 7] = segs[so + 6]
        buf[o + 8] = minX - halfW; buf[o + 9] = maxX + halfW; buf[o + 10] = minZ - halfW; buf[o + 11] = maxZ + halfW
        segCount++
      }
    }
    if (discCount === 0 && segCount === 0) {
      let changed = false
      for (let iz = iz0; iz <= iz1; iz++) {
        const row = (iz & FIELD_MASK) * FIELD_N
        for (let ix = ix0; ix <= ix1; ix++) {
          const w = (row + (ix & FIELD_MASK)) * 2
          if (d32[w] !== far || d32[w + 1] !== 0) { d32[w] = far; d32[w + 1] = 0; changed = true }
        }
      }
      return changed
    }
    const d = this.data, localMode = this.local
    const discBuf = this.tileDiscBuf, segBuf = this.tileSegBuf
    let changed = false
    for (let iz = iz0; iz <= iz1; iz++) {
      const row = (iz & FIELD_MASK) * FIELD_N, wz = (iz + 0.5) * cell
      for (let ix = ix0; ix <= ix1; ix++) {
        const wx = (ix + 0.5) * cell
        let best = reach, found = false
        let outDirX = 0, outDirZ = 0, outSurface = 0
        let inside = 0, insideSurface = -Infinity
        for (let di = 0; di < discCount; di++) {
          const doff = di * DISC_STRIDE
          const r = discBuf[doff + 2], span = best + r
          const dx = discBuf[doff] - wx
          if (dx >= span || dx <= -span) continue
          const dz = discBuf[doff + 1] - wz
          if (dz >= span || dz <= -span) continue
          const c2 = dx * dx + dz * dz
          if (c2 >= span * span) continue
          const centre = Math.sqrt(c2), dist = centre > r ? centre - r : 0
          const surf = discBuf[doff + 3]
          if (centre < r) {
            const depth = r - centre
            if (surf > insideSurface || (surf === insideSurface && depth > inside)) { inside = depth; insideSurface = surf }
          }
          if (dist >= best) continue
          best = dist; found = true
          const inv = centre > 1e-6 ? 1 / centre : 0
          outDirX = dx * inv; outDirZ = dz * inv; outSurface = surf
        }
        for (let si = 0; si < segCount; si++) {
          const soff = si * SEG_STRIDE
          if (wx < segBuf[soff + 8] - best || wx > segBuf[soff + 9] + best || wz < segBuf[soff + 10] - best || wz > segBuf[soff + 11] + best) continue
          const ax = segBuf[soff] - wx, az = segBuf[soff + 1] - wz
          const sx = segBuf[soff + 2], sz = segBuf[soff + 3]
          let t = -(ax * sx + az * sz) / segBuf[soff + 4]
          if (t < 0) t = 0
          else if (t > 1) t = 1
          const px = ax + sx * t, pz = az + sz * t
          const halfW = segBuf[soff + 5], span = best + halfW
          const c2 = px * px + pz * pz
          if (c2 >= span * span) continue
          const centre = Math.sqrt(c2), dist = centre > halfW ? centre - halfW : 0
          if (centre < halfW) {
            const depth = halfW - centre, level = segBuf[soff + 6] + segBuf[soff + 7] * t
            if (level > insideSurface || (level === insideSurface && depth > inside)) { inside = depth; insideSurface = level }
          }
          if (dist >= best) continue
          best = dist; found = true
          const inv = centre > 1e-6 ? 1 / centre : 0
          outDirX = px * inv; outDirZ = pz * inv; outSurface = segBuf[soff + 6] + segBuf[soff + 7] * t
        }
        const cellIdx = row + (ix & FIELD_MASK)
        if (!found) {
          const w = cellIdx * 2
          if (d32[w] !== far || d32[w + 1] !== 0) { d32[w] = far; d32[w + 1] = 0; changed = true }
          continue
        }
        const o = cellIdx * 4
        const h0 = half(best), h1 = half(outDirX), h2 = half(outDirZ), h3 = half(localMode && inside > 0 ? insideSurface : outSurface)
        if (d[o] !== h0 || d[o + 1] !== h1 || d[o + 2] !== h2 || d[o + 3] !== h3) {
          d[o] = h0; d[o + 1] = h1; d[o + 2] = h2; d[o + 3] = h3
          changed = true
        }
      }
    }
    return changed
  }
  private stampFallback(sources: BankSources, ix0: number, iz0: number, ix1: number, iz1: number): boolean {
    const d = this.data, cell = this.cell, hit = this.hit, reach = this.reach, far = this.far
    let changed = false
    for (let iz = iz0; iz <= iz1; iz++) {
      const row = (iz & FIELD_MASK) * FIELD_N, wz = (iz + 0.5) * cell
      for (let ix = ix0; ix <= ix1; ix++) {
        const o = (row + (ix & FIELD_MASK)) * 4
        if (!bankAt(sources, (ix + 0.5) * cell, wz, reach, hit)) {
          if (d[o] !== far || d[o + 1] !== 0 || d[o + 2] !== 0 || d[o + 3] !== 0) {
            d[o] = far; d[o + 1] = 0; d[o + 2] = 0; d[o + 3] = 0
            changed = true
          }
          continue
        }
        const h0 = half(hit.distance), h1 = half(hit.dirX), h2 = half(hit.dirZ), h3 = half(this.local && hit.inside! > 0 ? hit.insideSurface! : hit.surface)
        if (d[o] !== h0 || d[o + 1] !== h1 || d[o + 2] !== h2 || d[o + 3] !== h3) {
          d[o] = h0; d[o + 1] = h1; d[o + 2] = h2; d[o + 3] = h3
          changed = true
        }
      }
    }
    return changed
  }
  /** What the texture holds at a world point inside the window (nearest texel). For tests. */
  read(x: number, z: number): BankHit {
    const o = ((Math.floor(z / this.cell) & FIELD_MASK) * FIELD_N + (Math.floor(x / this.cell) & FIELD_MASK)) * 4
    const f = THREE.DataUtils.fromHalfFloat
    return { distance: f(this.data[o]), dirX: f(this.data[o + 1]), dirZ: f(this.data[o + 2]), surface: f(this.data[o + 3]) }
  }
}

// What shaders read. One world is drawn at a time: its field publishes itself here, so the
// terrain, the bank's rocks and anything else can ask without being handed the volcanic system.
const blank = bankTexture(1)
blank.image.data!.set([half(BANK_NEAR_REACH), 0, 0, 0, half(BANK_FAR_REACH), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, half(NO_FISSURE), 0, 0, 0, half(NO_FISSURE)])
blank.name = 'Lava bank stand-in'
blank.needsUpdate = true
const bankMap = texture(blank) as N
/** The only way a shader reads the fields: they bind no sampler, so a read of another kind would not be smooth. */
const bankRead = (at: N, layer: number): N => sampleThrough(bankMap, landMap, at, layer)
let historySource: { texels: Uint8Array; n: number } | null = null
/** Fire's fissure field (#898), FIELD_N texels a side, or null on a world without one. */
let fissureSource: Float32Array | null = null
let historyVersion = 0
/** The world has a layer of its own to show, so a texture must stand even without banks. */
const ownLayers = (): boolean => historySource !== null || fissureSource !== null
const standaloneTexture = (): THREE.DataArrayTexture => makeStandaloneHistoryTexture(historySource?.texels ?? null, historySource?.n ?? FIELD_N)
let standaloneHistoryTex: THREE.DataArrayTexture | null = null
let activeBankField: LavaBankField | null = null

/** Publish Fire's eruption history into layer 2 of the shared bank array texture (#685, #772). */
export function setBankHistoryData(texels: Uint8Array | null, n: number): void {
  historySource = texels && n > 0 ? { texels, n } : null
  republishOwnLayers()
}

/** Publish Fire's fissures into layers 3 and 4 of the same texture (#898): no binding of their own (#772, #1262). */
export function setBankFissureData(field: Float32Array | null): void {
  fissureSource = field && field.length === FIELD_N * FIELD_N * 4 * FISSURE_SHEETS ? field : null
  republishOwnLayers()
}

function republishOwnLayers(): void {
  historyVersion++
  if (standaloneHistoryTex) {
    const old = standaloneHistoryTex
    standaloneHistoryTex = null
    if (bankMap.value === old) bankMap.value = activeBankField ? activeBankField.texture : blank
    deferTextureDispose(old)
  }
  if (activeBankField) {
    activeBankField.syncHistory()
  } else if (ownLayers()) {
    standaloneHistoryTex = standaloneTexture()
    bankMap.value = standaloneHistoryTex
  } else {
    bankMap.value = blank
  }
}

/** Fire's fissures at `uv` (the tile, 0..1) on one of their two sheets: xy the vector to the nearest line, z its heat, w metres to it. */
export function bankFissureSample(uv: N, sheet: 0 | 1): N {
  return bankRead(uv, FISSURE_LAYER + sheet)
}

/** Sample Fire's eruption history from layer 2 of `bankMap` without adding a fragment texture binding (#685, #772). */
export function bankHistorySample(uv: N): N {
  return bankRead(uv, HISTORY_LAYER)
}

/** The currently bound bank/history array texture (for tests and diagnostics). */
export function bankHistoryTexture(): THREE.Texture {
  return bankMap.value as THREE.Texture
}

const published = { on: 0, dim: 1, light: new THREE.Vector3(0.2, 0.2, 0.2), look: { ...OFF } }
const live = <T,>(value: T, read: () => T): N => (uniform(value as never) as N).setGroup(renderGroup).onRenderUpdate(read)
const groundA = new THREE.Vector4(), groundB = new THREE.Vector4()
/**
 * The light a level dark surface returns now (the sun on it and the sky), so the lava's unlit
 * crust and the lit ground it meets are one colour at the contact. Set by the volcanic system.
 */
export function setBankLight(r: number, g: number, b: number): void { published.light.set(r, g, b) }
export function bankLightNow(): Readonly<THREE.Vector3> { return published.light }

/** 1 while the #685 local contact trial is on (lavaContact.ts). */
const contactOn: N = live(0, () => (lavaContactLocal.value === true ? 1 : 0))

/** 1 while a world with lava rivers, pools or a lake is drawn and lava.bankStyle is on. */
export const bankOn: N = (uniform(0) as N).setGroup(renderGroup).onRenderUpdate((frame: { renderer?: { backend?: unknown } }) => {
  if (activeBankUpload && frame?.renderer) activeBankUpload(frame.renderer)
  return published.on
})
/** (sinter m, 1 / scorch reach, scorch darkness, ash share). */
const groundLookA: N = live(groundA, () => groundA.set(published.look.sinter, 1 / Math.max(0.1, published.look.scorchReach), published.look.scorchDark, published.look.ash))
/** (bounce strength as a share of the lava's own radiance now, 1 / bounce reach, fissure glow, 1 / sinter). */
const groundLookB: N = live(groundB, () => {
  const glow = Math.max(0, Number(glowIntensity.value) || 0) * published.dim
  return groundB.set(
    published.look.bounce * glow,
    1 / Math.max(0.1, published.look.bounceReach),
    published.look.fissureGlow * glow,
    1 / Math.max(0.05, published.look.sinter),
  )
})
/** Tightest horizontal reach (m) where either scorch (1.3 * scorchReach) or slope bounce (2 * bounceReach) can be non-zero. */
const maxBankReach: N = live(20, () =>
  Math.min(BANK_FAR_REACH - 0.5, Math.max(1.3 * published.look.scorchReach, published.look.bounce > 0 ? 2 * published.look.bounceReach : 0)),
)
const INV_NEAR_SPAN = 1 / (FIELD_N * BANK_NEAR_CELL), INV_FAR_SPAN = 1 / (FIELD_N * BANK_FAR_CELL)

/**
 * Distance to the nearest seam of a field of plates (cells one unit across): 0 on a seam, about
 * half a unit in a plate's middle. Nine hashes; call it only where the cracks can show.
 */
const crackle = Fn(([at]: [N]) => {
  const cell = floor(at).toVar(), f = fract(at).toVar()
  const nearest = float(8).toVar(), second = float(8).toVar()
  Loop(
    { start: -1, end: 2, type: 'int', condition: '<' },
    { start: -1, end: 2, type: 'int', condition: '<' },
    ({ i, j }: { i: N; j: N }) => {
      const o = vec2(float(i), float(j))
      const id = cell.add(o)
      const site = fract(sin(vec2(id.dot(vec2(127.1, 311.7)), id.dot(vec2(269.5, 183.3)))).mul(43758.5453))
      const d = o.add(site).sub(f).toVar()
      const d2 = d.dot(d).toVar()
      If(d2.lessThan(nearest), () => { second.assign(nearest); nearest.assign(d2) }).ElseIf(d2.lessThan(second), () => { second.assign(d2) })
    },
  )
  return min(second.sqrt().sub(nearest.sqrt()), 1)
}) as unknown as (at: N) => N

const bankScorchF16 = wgslFn(`
fn bankScorchF16(colour : vec3<f32>, roughness : f32, shares : vec4<f32>) -> vec4<f32> {
  if (shares.x + shares.y <= 0.001) {
    return vec4<f32>(colour, roughness);
  }
  let sx = f16(shares.x);
  let sy = f16(shares.y);
  let sz = f16(shares.z);
  let sw = f16(shares.w);
  let basalt = vec3<f16>(0.021h, 0.017h, 0.016h) * (sw * 0.7h + 0.3h);
  let ashen = mix(basalt, vec3<f16>(0.05h, 0.044h, 0.041h), sz);
  let crust = vec3<f16>(${BANK_CRUST_RGB[0].toFixed(4)}h, ${BANK_CRUST_RGB[1].toFixed(4)}h, ${BANK_CRUST_RGB[2].toFixed(4)}h) * (sw * 0.5h + 0.55h);
  let outCol = mix(mix(vec3<f16>(colour), ashen, sx), crust, sy);
  let outRough = mix(mix(f16(roughness), 0.82h, sx), 0.55h, sy);
  return vec4<f32>(vec3<f32>(outCol), f32(outRough));
}
`)

const bankSlopeGlowF16 = wgslFn(`
fn bankSlopeGlowF16(
  scorched : vec3<f32>, normal : vec3<f32>, bankHit : vec4<f32>,
  tIn : f32, strength : f32, fade : f32
) -> vec3<f32> {
  let ty = max(-0.35h - f16(min(bankHit.w, 100.0)) * 0.08h, -0.9h);
  let toward = normalize(vec3<f16>(f16(bankHit.y), ty, f16(bankHit.z)));
  let facing = max(dot(vec3<f16>(normal), toward), 0.0h) * 0.75h + 0.25h;
  let t = f16(tIn);
  var glow = 1.0h / (t * t * 4.0h + 1.0h);
  if (t > 1.2h) {
    let u = clamp((t - 1.2h) * 1.25h, 0.0h, 1.0h);
    glow = glow * (1.0h - u * u * (3.0h - u * 2.0h));
  }
  let gain = glow * facing * f16(strength) * f16(fade) * 0.7h;
  return vec3<f32>(vec3<f16>(1.0h, 0.27h, 0.035h) * (vec3<f16>(scorched) + vec3<f16>(0.045h)) * gain);
}
`)

/** The glow of molten rock on what is beside it. */
const BANK_GLOW: N = vec3(1.0, 0.27, 0.035)

/**
 * The field at a point of the flat world: (metres to the lava's edge, direction x, direction z,
 * the lava's surface height). Call under `If(bankOn)` and inside the far range.
 */
export function bankSample(worldXZ: N, cameraDistance: N): N {
  return Fn(() => {
    const out = vec4(BANK_FAR_REACH, 0, 0, 0).toVar()
    If(cameraDistance.lessThan(BANK_NEAR_RANGE), () => {
      out.assign(bankRead(worldXZ.mul(INV_NEAR_SPAN), NEAR_LAYER))
      // The near window ends in a square; hand over to the far one before its edge.
      If(cameraDistance.greaterThan(BANK_NEAR_RANGE - 10), () => {
        out.assign(mix(out, bankRead(worldXZ.mul(INV_FAR_SPAN), FAR_LAYER), hermite(cameraDistance, BANK_NEAR_RANGE - 10, 0.1)))
      })
    }).Else(() => {
      out.assign(bankRead(worldXZ.mul(INV_FAR_SPAN), FAR_LAYER))
    })
    return out
  })()
}

/**
 * The bank on the ground: `colour` and `roughness` are the terrain's own at world point `p` with
 * normal `normal`, `cameraDistance` the eye's. Returns the scorched colour and roughness and the
 * light to add (the lava's glow on facing slopes and the fissures in the sintered contact).
 * With `bankOn` at 0 it returns what it was given and reads nothing.
 */
export function bankGround(
  p: N, normal: N, cameraDistance: N, colour: N, roughness: N, clock: N,
  /** #685 trial: how much glossier the ground is at (height over the local level, weight); 0 when not given. */
  contactGloss?: (h: N, weight: N) => N,
  fireGround = false,
  facetReturn?: N,
): { colour: N; roughness: N; light: N; contact: N; exposed: N } {
  // The crust's noise and plates are read where the seam shift puts them (seamShift.ts, #784).
  const pN = shadeAt(p)
  // Share one guarded bankSample + away/height calculation across both scorch/sinter colour and emissive light.
  // Sentinel x = -1 marks pixels with bankOn off, beyond BANK_FAR_RANGE, or outside the active look's maxBankReach.
  // w is the height over the lava's level, signed (#685); every use below the contact clamps it at 0.
  const bankHit = Fn(() => {
    const out = vec4(-1, 0, 0, 0).toVar()
    If(bankOn.greaterThan(0.5).and(cameraDistance.lessThan(BANK_FAR_RANGE)), () => {
      const s = bankSample(p.xz, cameraDistance).toVar()
      If(s.x.lessThan(fireGround ? 2 * FIRE_BOUNCE : maxBankReach), () => {
        const h = p.y.sub(s.w).toVar()
        const away = vec2(s.x, max(h, 0).mul(0.6)).length()
        out.assign(vec4(away, s.y, s.z, h))
      })
    })
    return out
  })().toVar()
  // Share one far-distance fade Hermite between scorch shares and slope bounce light.
  const bankFade = Fn(() => {
    const fade = float(1).toVar()
    If(bankHit.x.greaterThanEqual(0).and(cameraDistance.greaterThan(BANK_FAR_RANGE * 0.7)), () => {
      fade.assign(invHermite(cameraDistance, BANK_FAR_RANGE * 0.7, 1 / (BANK_FAR_RANGE * 0.3)))
    })
    return fade
  })().toVar()
  // The #685 trial contact: (height over the local lava's level, weight, extra gloss), all 0 with the
  // trial off. Mirrors lavaContact.ts contactWeight: gone CONTACT_LATERAL past the mapped edge, and
  // below the level within CONTACT_UNDER under the lava or CONTACT_BELOW_REACH beside it.
  const contact = Fn(() => {
    const out = vec3(0, 0, 0).toVar()
    If(contactOn.greaterThan(0.5).and(bankHit.x.greaterThanEqual(0)).and(bankHit.x.lessThan(CONTACT_LATERAL)), () => {
      const away = bankHit.x, h = bankHit.w
      const weight = invHermite(away, 0, 1 / CONTACT_LATERAL).mul(bankFade).toVar()
      If(h.lessThan(0), () => {
        const reach = mix(float(CONTACT_UNDER), float(CONTACT_BELOW_REACH), hermite(away, 0, 1))
        weight.mulAssign(invHermite(h.negate().div(reach), 0, 1))
      })
      out.assign(vec3(h, weight, contactGloss ? contactGloss(h, weight) : float(0)))
    })
    return out
  })().toVar()
  // The trial's gloss goes on before the scorch, as the sea's does in the terrain's own roughness. It
  // never takes the ground below CONTACT_GLOSS_FLOOR (the sea's own lowest, 0.52 - 0.12), and never
  // touches ground already smoother than that (obsidian, glass), so it cannot go negative.
  const roughIn: N = contactGloss ? max(float(roughness).sub(contact.z), min(float(roughness), CONTACT_GLOSS_FLOOR)) : roughness
  // (scorch share, sinter share, ash share, pitted) and the light, each a variable of the fragment stage.
  const shares = Fn(() => {
    const out = vec4(0, 0, 0, 1).toVar()
    If(bankHit.x.greaterThanEqual(0), () => {
      const away = bankHit.x
      const scorchT = away.mul(groundLookA.y).toVar()
      If(scorchT.lessThan(1.3), () => {
        const fade = bankFade
        const n1 = mx_noise_float(vec3(pN.x.mul(0.31), p.y.mul(0.2), pN.z.mul(0.31)))
        const n2 = mx_noise_float(vec3(pN.x.mul(1.3), p.y.mul(0.9), pN.z.mul(1.3)).add(17.3)).toVar()
        const ragged = n1.mul(0.34).add(n2.mul(0.14)).toVar()
        const scorchAt = scorchT.add(ragged).toVar()
        const charH = float(0).toVar()
        If(scorchAt.lessThan(1.0), () => {
          If(scorchAt.greaterThan(0.34), () => { charH.assign(invHermite(scorchAt, 0.34, 1 / 0.66)) })
            .Else(() => { charH.assign(1) })
        })
        const char: N = charH.mul(groundLookA.z).mul(fade)
        const sinterT: N = away.mul(groundLookB.w).add(ragged.mul(0.9)).toVar()
        const sinterH = float(0).toVar()
        If(sinterT.lessThan(1.05), () => {
          If(sinterT.greaterThan(0.45), () => { sinterH.assign(invHermite(sinterT, 0.45, 1 / 0.6)) })
            .Else(() => { sinterH.assign(1) })
        })
        const sinter: N = sinterH.mul(fade)
        const ashH = float(0).toVar()
        If(scorchAt.greaterThan(0.5), () => {
          If(scorchAt.lessThan(0.95), () => { ashH.assign(hermite(scorchAt, 0.5, 1 / 0.45)) })
            .Else(() => { ashH.assign(1) })
        })
        const ash: N = ashH.mul(groundLookA.w)
        out.assign(vec4(char, sinter, ash, n2.mul(0.5).add(0.5)))
      })
    })
    return out
  })().toVar()
  // Skip scorch/crust colour and roughness blending across the ~98% of terrain pixels with no lava bank effect.
  const scorchSurface = (Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return bankScorchF16({ colour: vec3(colour), roughness: float(roughIn), shares })
    }
    const out = vec4(vec3(colour), float(roughIn)).toVar()
    If(shares.x.add(shares.y).greaterThan(0.001), () => {
      const basalt = vec3(0.021, 0.017, 0.016).mul(shares.w.mul(0.7).add(0.3))
      const ashen = mix(basalt, vec3(0.05, 0.044, 0.041), shares.z)
      const crust = vec3(...BANK_CRUST_RGB).mul(shares.w.mul(0.5).add(0.55))
      out.xyz.assign(mix(mix(vec3(colour), ashen, shares.x), crust, shares.y))
      out.w.assign(mix(mix(float(roughIn), float(0.82), shares.x), float(0.55), shares.y))
    })
    return out
  })() as N).toVar()
  const scorched: N = scorchSurface.xyz
  const light = Fn((_: unknown[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const out = vec3(0).toVar()
    If(bankHit.x.greaterThanEqual(0), () => {
      const away = bankHit.x
      const above = max(bankHit.w, 0)
      const fade = bankFade
      // The lava's glow on slopes that face it: inverse square with distance, gone by twice the reach.
      const t: N = away.mul(fireGround ? 1 / FIRE_BOUNCE : groundLookB.y).toVar()
      // Strengthen the facing bank through ten metres. The outer reach stays at 26 m.
      const bounce = fireGround ? groundLookB.x.mul(invHermite(away, 10, .1).mul(2.9).add(1.7)) : groundLookB.x
      If(t.lessThan(2).and(groundLookB.x.greaterThan(0.001)), () => {
        const strength = facetReturn ? bounce.mul(facetReturn) : bounce
        if (useF16) {
          out.assign(bankSlopeGlowF16({ scorched, normal, bankHit: vec4(bankHit.xyz, above), tIn: t, strength, fade }))
        } else {
          const toward = vec3(bankHit.y, float(-0.35).sub(above.mul(0.08)).max(-0.9), bankHit.z).normalize()
          const facing = max(normal.dot(toward), 0).mul(0.75).add(0.25)
          const glow = float(1).div(t.mul(t).mul(4).add(1)).toVar()
          If(t.greaterThan(1.2), () => { glow.mulAssign(invHermite(t, 1.2, 1.25)) })
          // Even black crust returns some of so strong a light, so the contact glows too.
          out.assign(BANK_GLOW.mul(scorched.add(0.045)).mul(glow.mul(facing).mul(strength).mul(fade).mul(0.7)))
        }
      })
      // Hairline cooling fissures in the sintered contact, pulsing slowly: only close, where a pixel can hold one.
      If(shares.y.greaterThan(0.02).and(cameraDistance.lessThan(38)).and(groundLookB.z.greaterThan(0.001)), () => {
        // Cooling cracks: the seams between plates of crust a hand or two across, lit only in the
        // stretches still parting, so most of the contact is dark. Check parting first to skip 9-tap Voronoi crackle.
        const partN = mx_noise_float(vec3(pN.x.mul(0.6), p.y.mul(0.4), pN.z.mul(0.6)).add(7.9)).toVar()
        If(partN.greaterThan(0.1), () => {
          const parting = float(1).toVar()
          If(partN.lessThan(0.5), () => { parting.assign(hermite(partN, 0.1, 2.5)) })
          const seam = crackle(pN.xz.mul(2.1).add(vec2(mx_noise_float(vec3(pN.x.mul(0.9), 3.1, pN.z.mul(0.9))), mx_noise_float(vec3(pN.x.mul(0.9), 8.7, pN.z.mul(0.9)))).mul(0.35))).toVar()
          // Skip fissure Hermite, pulse sin(), and distance Hermite outside hairline cracks (seam >= 0.05).
          If(seam.lessThan(0.05), () => {
            const fissure = invHermite(seam, 0.012, 1 / 0.038).mul(parting).mul(shares.y).mul(shares.y)
            const pulse = sin(clock.mul(0.7).add(p.x.mul(0.37)).add(p.z.mul(0.29))).mul(0.3).add(0.7)
            const distFade = float(1).toVar()
            If(cameraDistance.greaterThan(24), () => { distFade.assign(invHermite(cameraDistance, 24, 1 / 14)) })
            out.addAssign(BANK_GLOW.mul(fissure.mul(pulse).mul(groundLookB.z).mul(distFade).mul(0.55)))
          })
        })
      })
    })
    return out
  })()
  return {
    colour: scorched,
    roughness: scorchSurface.w,
    // Fraction of the original rock left by the two sequential surface mixes.
    exposed: shares.x.oneMinus().mul(shares.y.oneMinus()),
    light,
    contact,
  }
}

/**
 * The fields and what they publish, owned by the volcanic system. `setSources` after a world is
 * built, `update` each frame with the camera and the lava's own dimming.
 */
export class LavaBankField {
  readonly texture = bankTexture(FIELD_N)
  readonly near = new BankWindow(BANK_NEAR_CELL, BANK_NEAR_REACH, this.texture, NEAR_LAYER)
  readonly far = new BankWindow(BANK_FAR_CELL, BANK_FAR_REACH, this.texture, FAR_LAYER)
  private sources: BankSources = { strips: [], discs: [], worldSize: 0 }
  private lastGpuTex: unknown = null
  private historySyncedVer = ownLayers() ? -1 : historyVersion
  private historyDirty = false
  private subWrites = false
  private readonly uploadDest = { texture: null as unknown, origin: { x: 0, y: 0, z: 0 } }
  private readonly uploadLayout = { offset: 0, bytesPerRow: FIELD_ROW_BYTES, rowsPerImage: FIELD_N }
  private readonly uploadSize = { width: FIELD_N, height: FIELD_N, depthOrArrayLayers: 1 }
  private readonly scratchRef = { buf: new Uint32Array(FIELD_N * HYSTERESIS * 2) }
  private readonly boundUpload = (renderer: { backend?: unknown }) => this.upload(renderer)
  get active(): boolean { return this.sources.strips.length + this.sources.discs.length > 0 }
  get current(): BankSources { return this.sources }
  /** What lies round the camera is kept, but for the ground near lava that changed: a brush stroke far from any costs nothing (#542). Returns the texels written. */
  setSources(sources: BankSources, fireGround = false, editing = false): number {
    const was = this.sources
    this.sources = sources
    prepareSources(sources)
    const reach = fireGround ? BANK_FAR_REACH : BANK_NEAR_REACH
    if (was.worldSize !== sources.worldSize || this.near.reach !== reach) {
      this.near.clear(reach)
      this.far.clear()
      return 0
    }
    const start = longFrames.start(), changed = changedLava(was, sources)
    if (!changed.length) return 0
    const written = this.near.renew(sources, changed, editing) + this.far.renew(sources, changed, editing)
    if (written > 0) longFrames.end('terrain.lavaBanks', start)
    return written
  }
  /** Sync layer 2 (Fire's eruption history, #685) whenever the loaded history changes. */
  syncHistory(): void {
    if (this.historySyncedVer === historyVersion) return
    this.historySyncedVer = historyVersion
    writeHistoryIntoLayer(this.texture.image.data as Uint16Array, FIELD_N, historySource?.texels ?? null, historySource?.n ?? 0)
    writeFissuresIntoLayer(this.texture.image.data as Uint16Array, FIELD_N, fissureSource)
    if (this.subWrites) {
      this.historyDirty = true
    } else {
      this.texture.addLayerUpdate(HISTORY_LAYER)
      for (let sheet = 0; sheet < FISSURE_SHEETS; sheet++) this.texture.addLayerUpdate(FISSURE_LAYER + sheet)
      this.texture.needsUpdate = true
      this.historyDirty = false
    }
  }
  /** Flush only the modified toroidal strips (and layer 2 history when dirty) straight into the WebGPU 2D-array texture. */
  upload(renderer: { backend?: unknown }): void {
    const backend = renderer.backend as BankTexBackend | undefined
    const queue = backend?.isWebGPUBackend ? backend.device?.queue : undefined
    if (!queue || !backend?.has?.(this.texture)) return
    const gpuTex = backend.get?.(this.texture)?.texture
    if (!gpuTex) return
    if (this.lastGpuTex && this.lastGpuTex !== gpuTex) {
      this.near.markFull()
      this.far.markFull()
      this.historyDirty = true
    }
    this.lastGpuTex = gpuTex
    this.subWrites = true
    this.near.flush(queue, gpuTex, this.uploadDest, this.uploadLayout, this.uploadSize, this.scratchRef)
    this.far.flush(queue, gpuTex, this.uploadDest, this.uploadLayout, this.uploadSize, this.scratchRef)
    if (this.historyDirty) {
      const layerLen = FIELD_N * FIELD_N * 4
      // The history and the fissures are neighbours: one write carries all their layers.
      const layerData = (this.texture.image.data as Uint16Array).subarray(HISTORY_LAYER * layerLen, (FISSURE_LAYER + FISSURE_SHEETS) * layerLen)
      this.uploadDest.texture = gpuTex
      this.uploadDest.origin.x = 0; this.uploadDest.origin.y = 0; this.uploadDest.origin.z = HISTORY_LAYER
      this.uploadLayout.offset = 0; this.uploadLayout.bytesPerRow = FIELD_ROW_BYTES; this.uploadLayout.rowsPerImage = FIELD_N
      this.uploadSize.width = FIELD_N; this.uploadSize.height = FIELD_N; this.uploadSize.depthOrArrayLayers = 1 + FISSURE_SHEETS
      queue.writeTexture(this.uploadDest, layerData, this.uploadLayout, this.uploadSize)
      this.uploadSize.depthOrArrayLayers = 1
      this.historyDirty = false
    }
  }
  /** Write both windows round (x, z) ahead of the first `update`, a tile at a time (#1343). */
  *fillSteps(x: number, z: number): Generator<SliceStep, void> {
    if (!this.active || bankStyleNow() === 0) return
    const local = lavaContactLocal.value === true
    yield* this.near.fillSteps(this.sources, x, z, local)
    yield* this.far.fillSteps(this.sources, x, z, local)
  }
  /** Returns the texels written this call (0 on most frames). */
  update(cameraX: number, cameraZ: number, dim: number): number {
    const on = this.active && bankStyleNow() > 0
    published.on = on ? 1 : 0
    if (!on) {
      if (activeBankField === this) activeBankField = null
      if (bankMap.value === this.texture) {
        if (ownLayers()) {
          standaloneHistoryTex ??= standaloneTexture()
          bankMap.value = standaloneHistoryTex
        } else {
          bankMap.value = blank
        }
      }
      if (activeBankUpload === this.boundUpload) activeBankUpload = null
      return 0
    }
    activeBankField = this
    if (standaloneHistoryTex) {
      const old = standaloneHistoryTex
      standaloneHistoryTex = null
      if (bankMap.value === old) bankMap.value = this.texture
      deferTextureDispose(old)
    }
    this.syncHistory()
    published.dim = Number.isFinite(dim) ? Math.max(0, dim) : 1
    bankLookNow(published.look)
    bankMap.value = this.texture
    activeBankUpload = this.boundUpload
    const local = lavaContactLocal.value === true
    const start = longFrames.start()
    const nearWritten = this.near.update(this.sources, cameraX, cameraZ, local)
    // If near just performed an incremental driving strip roll, let far roll on the next frame
    // (16 ms later, well inside its 72 m margin) so both layers never stack in one frame (#1350).
    const farWritten = this.far.update(this.sources, cameraX, cameraZ, local, nearWritten > 0 && nearWritten < FIELD_N * TILE)
    const written = nearWritten + farWritten
    if (written > 0) longFrames.end('terrain.lavaBanks', start)
    return written
  }
  dispose(): void {
    if (activeBankField === this) activeBankField = null
    if (bankMap.value === this.texture) {
      if (ownLayers()) {
        standaloneHistoryTex ??= standaloneTexture()
        bankMap.value = standaloneHistoryTex
      } else {
        bankMap.value = blank
      }
    }
    if (activeBankUpload === this.boundUpload) activeBankUpload = null
    published.on = 0
    deferTextureDispose(this.texture)
  }
}

/**
 * Sunken structures on the beds of ocean worlds: where they lie and what they are, as plain
 * data. No Three.js, DOM or Rapier imports, so placement and shapes are the same in a
 * headless test, a worker and the game; SunkenStructureSystem.ts only wraps the result.
 *
 *   0 Starship hull   lost-fleet fuselage sheared in two; the rear half is an open drive-through tunnel
 *   1 Ring gate       ancient alien monolith gate tuned to the biome, giving a gentle current boost
 *   2 Beacon tower    lost-fleet coastal/abyssal signal tower on a braced plinth with Fresnel lamp
 *   3 Hull ribs       lost-fleet sister hull ribs forming a wide-open drivable nave
 *   4 Sunken colonnade carved biome-stone colonnade archway with inlaid glyph lintels
 *   5 Deep observatory elevated tripod research dome with glowing panoramic viewport
 *   6 Bioluminescent sanctuary arching coral-basalt ribs cradling a suspended spore lantern crown
 *
 * Local units are metres before `site.scale`; +Y is up, 0 is the seabed at the site and +Z
 * is the way the site faces. Masses run below 0 so they read as settled into the bed, and
 * the bed stays the only floor: where a hull dips under it, a vehicle drives on the ground.
 */
import { defineParam } from '../../../shared/params'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { TerrainData } from './generate'
import { MONUMENT_ACCENT_HEX } from './monumentShapes'
import { hash2, rng, smoothstep, subSeed } from './noise'
import { paletteFor } from './palettes'
import {
  SolidBuilder, add, cross, dice, frameFor, lathe, lerp3, mixc, mul, pathRings, rgb, ringPoints, sub, unit,
  type LathePoint, type Paint, type RGB, type Ring, type SolidMesh, type V3,
} from './reefShapes'
import { HeightSampler } from './sampler'

export const worldSunkenGateBoost = defineParam({
  id: 'world.sunkenGateBoost',
  label: 'Sunken gate current',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

export const worldSunkenGlow = defineParam({
  id: 'world.sunkenGlow',
  label: 'Sunken beacon glow',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

export const SUNKEN_KIND = {
  starship: 0,
  ringGate: 1,
  beacon: 2,
  ribs: 3,
  sunkenTemple: 4,
  hydroObservatory: 5,
  sporeSpire: 6,
} as const
export const SUNKEN_KIND_COUNT = 7
export const SUNKEN_KIND_NAMES = [
  'Starship hull',
  'Alien ring gate',
  'Beacon tower',
  'Hull ribs',
  'Sunken colonnade',
  'Deep observatory',
  'Bioluminescent sanctuary',
] as const
/** Footprint radius of each design, metres before scale. The reef keeps clear of it. */
export const SUNKEN_KIND_RADIUS: readonly number[] = [40, 28, 17, 28, 26, 24, 24]
/** Top of each design above the bed, metres before scale. Submerged placement keeps it under the sea. */
export const SUNKEN_KIND_HEIGHT: readonly number[] = [15.5, 22, 25, 12.5, 17.5, 18, 21]

/** Biome-curated structure set for each world look (`terrain.look` 0..8). */
export function biomeSunkenKinds(look: number): readonly number[] {
  if (look === 3) return [0, 1, 2, 3, 4]
  if (look === 8) return [6, 4, 1, 3, 2]
  if (look === 2 || look === 4) return [5, 2, 1, 0, 4]
  return [5, 6, 0, 1, 2]
}
/** Water kept over the top of every submerged structure, metres. */
export const SUNKEN_HEADROOM = 2.5
/** Minimum crown height above sea level for the single breaching coastal landmark, metres. */
export const SUNKEN_BREACH_MIN = 2.5
/** Map marker colour for creators (Minimap 'landmark'): sea cyan against the monument's gold. */
export const SUNKEN_MARKER_COLOR = '#5fe3ff'

export interface SunkenSite {
  x: number
  y: number
  z: number
  /** Unit facing vector in XZ. */
  dirX: number
  dirZ: number
  kind: number
  /** World biome `terrain.look` (0..8), used to style ancient alien gates. */
  look: number
  /** True for the single shallow-shelf coastal landmark whose crown breaks above the sea. */
  breaching: boolean
  /** Footprint radius, metres, scale applied. */
  radius: number
  scale: number
  /** Per-site seed: it shapes the design. */
  seed: number
}

const unit01 = (bits: number): number => (bits >>> 0) / 4294967296
const TAU = Math.PI * 2

const layouts = new WeakMap<TerrainData, Map<number, SunkenSite[]>>()

/**
 * Where this world's sunken structures lie for a sea level: deterministic, one coastal landmark
 * breaching the surface on a shallow shelf plus submerged fleet wrecks and alien gates spread a
 * fifth of the world apart. One of each design appears before any repeats. Dry worlds get none.
 */
export function buildSunkenLayout(data: TerrainData, sea: number): readonly SunkenSite[] {
  if (data.settings.dry > 0 || !Number.isFinite(sea)) return []
  let bySea = layouts.get(data)
  if (!bySea) layouts.set(data, (bySea = new Map()))
  const cached = bySea.get(sea)
  if (cached) return cached

  const s = new HeightSampler(data)
  const seed = subSeed(data.seed, 87)
  const next = rng(seed)
  const size = data.size, half = size / 2
  const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
  const want = Math.max(5, Math.min(8, Math.round(size / 460)))
  // The biome-curated order designs are handed out in: a seeded shuffle per world seed.
  const order = [...biomeSunkenKinds(look)]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    const t = order[i]; order[i] = order[j]; order[j] = t
  }

  const n = { x: 0, y: 0, z: 0 }
  const grid = 36
  interface Candidate { x: number; y: number; z: number; depth: number; ny: number; tie: number }
  const deep: Candidate[] = []
  const coastal: Candidate[] = []
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const x = wrapCoord(-half + ((gx + next()) / grid) * size, size)
      const z = wrapCoord(-half + ((gz + next()) / grid) * size, size)
      const tie = next()
      const y = s.heightAt(x, z)
      const depth = sea - y
      const ny = s.normalAt(x, z, n).y
      if (depth >= 6.0 && depth <= 21.5 && ny >= 0.85) coastal.push({ x, y, z, depth, ny, tie })
      if (depth >= 12 && ny >= 0.9) deep.push({ x, y, z, depth, ny, tie })
    }
  }

  const clearOfMonument = (x: number, z: number, radius: number): boolean => {
    const m = data.monument
    if (!m) return true
    return Math.hypot(wrapDelta(x, m.x, size), wrapDelta(z, m.z, size)) >= m.radius + radius + 24
  }
  const clearOfSpawns = (x: number, z: number, minPad0: number, minOther: number): boolean => {
    const spawns = data.layout.spawns
    for (let i = 0; i < spawns.length; i++) {
      const sp = spawns[i]
      const d = Math.hypot(wrapDelta(x, sp.x, size), wrapDelta(z, sp.z, size))
      if (d < (i === 0 ? minPad0 : minOther)) return false
    }
    return true
  }
  const footprintLevel = (x: number, z: number, y: number, radius: number, maxDiff: number, minSubmerged: number): boolean => {
    for (let k = 0; k < 12; k++) {
      const a = (k / (k < 8 ? 8 : 4)) * TAU, rr = k < 8 ? radius : radius * 0.5
      const h = s.heightAt(x + Math.cos(a) * rr, z + Math.sin(a) * rr)
      if (Math.abs(h - y) >= maxDiff) return false
      if (minSubmerged > 0 && sea - h < minSubmerged) return false
    }
    return true
  }

  const spacing = size * 0.18
  const sites: SunkenSite[] = []

  // Slot 0: one coastal landmark whose submerged base sits on a shallow shelf while its crown breaks above sea.
  let coastalKind = -1
  for (const candKind of [SUNKEN_KIND.beacon, SUNKEN_KIND.starship, SUNKEN_KIND.ringGate]) {
    const H = SUNKEN_KIND_HEIGHT[candKind]
    let best: SunkenSite | null = null
    let bestScore = -Infinity
    for (const c of coastal) {
      const targetScale = Math.max(0.84, Math.min(1.16, (c.depth + 7.5) / H))
      const topAboveSea = targetScale * H - c.depth
      if (topAboveSea < SUNKEN_BREACH_MIN + 0.8 || topAboveSea > 15.0) continue
      const radius = SUNKEN_KIND_RADIUS[candKind] * targetScale
      if (!clearOfMonument(c.x, c.z, radius)) continue
      if (!clearOfSpawns(c.x, c.z, 110, 75)) continue
      if (!footprintLevel(c.x, c.z, c.y, radius, 3.6 + radius * 0.08, 2.5)) continue
      const heightScore = 1 - Math.min(1, Math.abs(topAboveSea - 7.5) / 8)
      const flatScore = (c.ny - 0.85) * 4
      const score = heightScore * 3 + flatScore + c.tie * 0.6
      if (score <= bestScore) continue
      const turn = unit01(hash2(99, 5, seed)) * TAU
      bestScore = score
      best = {
        x: c.x, y: c.y, z: c.z,
        dirX: Math.sin(turn), dirZ: Math.cos(turn),
        kind: candKind, look, breaching: true, radius, scale: targetScale,
        seed: hash2(99, 7, seed) >>> 0,
      }
    }
    if (best) {
      sites.push(best)
      coastalKind = candKind
      break
    }
  }

  const deepOrder = coastalKind >= 0
    ? [...order.filter(k => k !== coastalKind), coastalKind]
    : order

  const slotsLeft = want - sites.length
  for (let slot = 0; slot < slotsLeft; slot++) {
    const kind = deepOrder[slot % deepOrder.length]
    const wish = 0.9 + 0.25 * unit01(hash2(slot, 3, seed))
    let best: SunkenSite | null = null
    let bestScore = -Infinity
    for (const c of deep) {
      const scale = Math.min(wish, (c.depth - SUNKEN_HEADROOM) / SUNKEN_KIND_HEIGHT[kind])
      if (scale < 0.7) continue
      // Shallower beds catch more daylight; deep ones still invite exploration by glow beams.
      const light = 1 - Math.min(1, Math.max(0, (c.depth - 22) / 36))
      const score = scale * 2 + light * 3 + c.tie * 0.8
      if (score <= bestScore) continue
      if (sites.some(o => Math.hypot(wrapDelta(c.x, o.x, size), wrapDelta(c.z, o.z, size)) < spacing)) continue
      const radius = SUNKEN_KIND_RADIUS[kind] * scale
      if (!clearOfMonument(c.x, c.z, radius)) continue
      if (!clearOfSpawns(c.x, c.z, radius + 35, radius + 30)) continue
      if (!footprintLevel(c.x, c.z, c.y, radius, 2.5 + radius * 0.05, SUNKEN_HEADROOM)) continue
      const turn = unit01(hash2(slot, 5, seed)) * TAU
      bestScore = score
      best = {
        x: c.x, y: c.y, z: c.z,
        dirX: Math.sin(turn), dirZ: Math.cos(turn),
        kind, look, breaching: false, radius, scale,
        seed: hash2(slot, 7, seed) >>> 0,
      }
    }
    if (best) sites.push(best)
  }
  bySea.set(sea, sites)
  return sites
}

// ---------------------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------------------

// Shared lost-fleet livery palette (starship hull, beacon tower, hull ribs).
const CERAMIC = rgb(0xcad3db), ALLOY = rgb(0x8a97a4), PLATE = rgb(0x5d6975), DARK = rgb(0x2d353e), SCORCH = rgb(0x16191e)
const LIVERY = rgb(0xff5c1a), TRIM = rgb(0xffb84d), CYAN = rgb(0x4ef2ff), AMBER = rgb(0xffb84d)
type Dice = ReturnType<typeof dice>

interface ShapeContext {
  look: number
  breaching: boolean
}

/** Hull plating: lost-fleet alloy panels with weathered gloss variation. */
const plating = (i: number, k: number, salt: number): Paint => {
  const h = unit01(hash2(i, k, salt))
  return { c: mixc(PLATE, h > 0.68 ? CERAMIC : ALLOY, 0.35 + 0.55 * h), gloss: 0.35 + 0.4 * h }
}

const pointOn = (g: Ring, a: number, r: number): V3 => add(g.o, add(mul(g.u, Math.cos(a) * r), mul(g.v, Math.sin(a) * r)))
/** A wrap is worth making only if some of it stands clear of the bed. */
const clearOfBed = (pts: readonly V3[]): boolean => pts.some(p => p[1] > -1.5)

/** One convex wrap per `step` spans of a solid loft. */
function wrapSpans(b: SolidBuilder, rings: readonly Ring[], count: number, step = 1, turn = 0, from = 0, to = rings.length - 1): void {
  for (let i = from; i < to; i += step) {
    const pts: V3[] = []
    for (let j = i; j <= Math.min(to, i + step); j++) pts.push(...ringPoints(rings[j], count, 1, turn))
    if (clearOfBed(pts)) b.hull(pts)
  }
}

/**
 * A hollow shell: the outer rings, then the same rings back at `wall` less radius, joined
 * into one closed skin, so both the hull and the room inside it are faces of one solid.
 * The physics gets one wrap per wall panel, which leaves the inside open to drive through.
 */
function pipe(b: SolidBuilder, outer: readonly Ring[], wall: number, seg: number, paint: (i: number, k: number, inner: boolean) => Paint | undefined, panels = 8): void {
  const n = outer.length
  const inner = outer.map(g => ({ ...g, r: g.r - wall })).reverse()
  b.loft([...outer, ...inner], seg, {
    loop: true, flat: true,
    paint: (i, k) => (i < n ? paint(i, k, false) : paint(Math.max(0, 2 * n - 2 - i), k, true)),
  })
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < panels; k++) {
      const a0 = (k / panels) * TAU, a1 = ((k + 1) / panels) * TAU
      const pts: V3[] = []
      for (const g of [outer[i], outer[i + 1]]) for (const a of [a0, a1]) pts.push(pointOn(g, a, g.r), pointOn(g, a, g.r - wall))
      if (clearOfBed(pts)) b.hull(pts)
    }
  }
}

/** A box beam along a path: `hu` half its width along `ref`, `hv` half its thickness. */
function beam(b: SolidBuilder, pts: readonly V3[], hu: (t: number) => number, hv: number, ref: V3, paint: (t: number, i: number) => { c: RGB; glow?: number; gloss?: number }, wrapStep = 1): Ring[] {
  const rings = pathRings(pts, (t, i) => ({ r: hu(t) * Math.SQRT2, ...paint(t, i) }), 1, ref).map((g, i) => {
    const t = pts.length > 1 ? i / (pts.length - 1) : 0
    return { ...g, v: mul(g.v, hv / Math.max(1e-3, hu(t))) }
  })
  b.loft(rings, 4, { flat: true, turn: Math.PI / 4 })
  if (wrapStep > 0) wrapSpans(b, rings, 4, wrapStep, Math.PI / 4)
  return rings
}

interface StarshipRearSpec {
  breakX: number
  shear: number
  side: number
  yaw: number
  from: V3
  along: V3
  rearPts: V3[]
}

function starshipSpec(d: Dice): StarshipRearSpec {
  const breakX = d.f(-1, 1)
  const shear = d.f(0.3, 0.5) * d.sign()
  const side = d.sign()
  const yaw = d.f(0.1, 0.2) * side
  const from: V3 = [side * d.f(2.5, 4), 1.6, -5.5]
  const along: V3 = unit([Math.sin(yaw), 0.03, -Math.cos(yaw)])
  const rearT = [0, 5, 11, 17, 23, 27]
  const rearPts = rearT.map(t => add(from, mul(along, t))).reverse()
  return { breakX, shear, side, yaw, from, along, rearPts }
}

/** Local (pre-scale, pre-site-yaw) centerline entry/exit of the starship's open rear cargo tunnel. */
export function starshipRearTunnel(site: Pick<SunkenSite, 'seed'>): { center: V3; along: V3 } {
  const d = dice(hash2(SUNKEN_KIND.starship, 101, site.seed >>> 0))
  const spec = starshipSpec(d)
  const mid = add(spec.from, mul(spec.along, 13.5))
  return { center: [mid[0], mid[1], mid[2]], along: spec.along }
}

/**
 * 0 Starship hull (Lost Fleet). The bow ploughed into the bed and sheared off; the rear half settled
 * beside it, open at both ends, a 10 m cargo tunnel with lit emergency cyan ceiling strips. One
 * wing and its engine pod stand; the other pod lies where it fell.
 */
function starship(b: SolidBuilder, d: Dice, salt: number): void {
  const seg = 20
  const spec = starshipSpec(d)
  // Bow: closed nose opening at the shear break, with a recessed scorched bulkhead inside.
  const nose: V3 = [0, -3.2, 31], breakAt: V3 = [spec.breakX, 2.6, 1.5]
  const bowT = [0, 0.05, 0.13, 0.26, 0.42, 0.62, 0.82, 1]
  const bowR = [0.7, 2.3, 3.7, 5.0, 5.8, 6.2, 6.3, 6.3]
  const bowAxis = unit(sub(breakAt, nose))
  const bow = pathRings(bowT.map(t => lerp3(nose, breakAt, t)), (_, i) => ({ r: bowR[i], c: PLATE }), 1, [0, 1, 0])
  const lean = (g: Ring, k: number): Ring => ({ ...g, v: add(g.v, mul(bowAxis, k)) })
  bow[7] = lean(bow[7], spec.shear)
  const inside = (g: Ring): Ring => ({ ...g, r: g.r - 0.8 })
  const bowRings = [...bow, inside(bow[7]), inside(bow[6]), inside(bow[5])]
  b.loft(bowRings, seg, {
    flat: true,
    paint: (i, k) => {
      if (i >= 8 && (k === 0 || k === seg - 1)) return { c: CYAN, glow: 0.7, gloss: 0.7 }
      if (i >= 7) return { c: i === 7 ? SCORCH : DARK, gloss: 0.1 }
      // Twin illuminated bridge viewport slit along upper flanks of nose.
      if (i === 2 && (k === 1 || k === 2 || k === 3 || k === seg - 2 || k === seg - 3 || k === seg - 4)) return { c: CYAN, glow: 0.8, gloss: 0.9 }
      if (i === 4) return { c: LIVERY, gloss: 0.45 }
      if (i === 5 && k % 2 === 0) return { c: mixc(CERAMIC, TRIM, 0.35), gloss: 0.4 }
      const p = plating(i, k, salt)
      return i === 6 ? { c: mixc(p.c!, SCORCH, 0.55), gloss: 0.15 } : p
    },
  })
  wrapSpans(b, bow, 8, 1, 0, 0, 5)
  for (let i = 5; i < 7; i++) {
    for (let k = 0; k < 8; k++) {
      const pts: V3[] = []
      for (const g of [bow[i], bow[i + 1]]) for (const a of [(k / 8) * TAU, ((k + 1) / 8) * TAU]) pts.push(pointOn(g, a, g.r), pointOn(g, a, g.r - 0.8))
      if (clearOfBed(pts)) b.hull(pts)
    }
  }

  // Rear half: knocked aside and settled level, open front-to-back as a clear drive-through bay.
  const rearR = [6.3, 6.3, 6.2, 5.9, 5.4, 5.0]
  const rear = pathRings(spec.rearPts, (_, i) => ({ r: [...rearR].reverse()[i], c: PLATE }), 1, [0, 1, 0])
  rear[5] = lean(rear[5], -spec.shear)
  pipe(b, rear, 0.8, seg, (i, k, inner) => {
    if (inner) {
      if (k === 0 || k === seg - 1) return { c: CYAN, glow: i % 2 ? 0.9 : 0.45, gloss: 0.7 }
      if (k === 3 || k === seg - 4) return { c: AMBER, glow: i === 2 || i === 4 ? 0.55 : 0.1, gloss: 0.5 }
      return { c: i % 2 ? DARK : mixc(DARK, CERAMIC, 0.25), gloss: 0.18 }
    }
    if (i === 3) return { c: LIVERY, gloss: 0.45 }
    if (i === 2 && k % 3 === 0) return { c: TRIM, gloss: 0.5 }
    const p = plating(i, k, salt + 1)
    return i === 4 ? { c: mixc(p.c!, SCORCH, 0.5), gloss: 0.15 } : p
  })

  // Dorsal fin and wings on the rear half, anchored in the outer hull cleanly above the inner ceiling.
  const mid = add(spec.from, mul(spec.along, 15)), right = unit(cross(spec.along, [0, 1, 0]))
  beam(b, [add(mid, [0, 7.5, 0]), add(add(mid, [0, 9.7, 0]), mul(spec.along, 2.5)), add(add(mid, [0, 11.4, 0]), mul(spec.along, 5.5))],
    t => 2.5 - 1.4 * t, 0.35, spec.along, t => ({ c: t > 0.65 ? LIVERY : CERAMIC, gloss: 0.45 }))
  const pod = (at: V3, axis: V3, lit: number): void => {
    const f = frameFor(axis, [0, 1, 0])
    const profile: LathePoint[] = [
      { r: 0.8, y: 1.6, c: AMBER, glow: lit, gloss: 0.2 },
      { r: 1.45, y: 0.3, c: SCORCH, glow: lit * 0.35 },
      { r: 1.75, y: 0, c: DARK, gloss: 0.5 },
      { r: 1.9, y: 0.7, c: PLATE, gloss: 0.5 },
      { r: 1.9, y: 7.5, c: CERAMIC, gloss: 0.6 },
      { r: 1.45, y: 9.6, c: LIVERY, gloss: 0.5 },
      { r: 0.35, y: 11.6, c: LIVERY, gloss: 0.5 },
    ]
    const rings = lathe(profile, at, f.u, f.v)
    b.loft(rings, 14, { creases: [1, 2, 3, 5] })
    b.hull([...ringPoints(rings[2], 8), ...ringPoints(rings[4], 8), ...ringPoints(rings[5], 6), rings[6].o])
  }
  const fore = mul(spec.along, -1)
  const wingRoot = add(mid, mul(right, 5.6 * spec.side))
  const wingTip = add(add(mid, mul(right, 15 * spec.side)), [0, 1.8, 0] as V3)
  beam(b, [wingRoot, lerp3(wingRoot, wingTip, 0.5), wingTip], t => 4.4 - 2.2 * t, 0.4, spec.along, t => ({ c: t > 0.7 ? LIVERY : CERAMIC, gloss: 0.45 }))
  pod(add(add(wingTip, mul(spec.along, 5)), [0, -0.3, 0] as V3), fore, 0.65)
  // The other wing: a torn stub, and its pod lying on the bed.
  const stubRoot = add(mid, mul(right, -5.6 * spec.side))
  beam(b, [stubRoot, add(stubRoot, add(mul(right, -3.4 * spec.side), [0, -0.8, 0] as V3))], t => 4.2 - 1.2 * t, 0.4, spec.along, t => ({ c: mixc(PLATE, SCORCH, t), gloss: 0.3 }))
  const fallen = add(mid, add(mul(right, -19 * spec.side), [0, 0.9, d.f(-6, 6)] as V3))
  pod(fallen, unit([Math.sin(spec.yaw + 0.9 * spec.side), 0.12, -Math.cos(spec.yaw + 0.9 * spec.side)]), 0.12)
}

/** Rings of a circular arc of a torus: centre `c`, in the plane (e1, e2), from `a0` to `a1`. */
function arcRings(c: V3, e1: V3, e2: V3, R: number, a0: number, a1: number, count: number, paint: (i: number) => { r: number; c: RGB; glow?: number; gloss?: number }): Ring[] {
  const normal = unit(cross(e1, e2))
  const rings: Ring[] = []
  for (let i = 0; i <= count; i++) {
    const a = a0 + (a1 - a0) * (i / count)
    const out = add(mul(e1, Math.cos(a)), mul(e2, Math.sin(a)))
    // `out x -normal` runs along the arc, so the skin faces outward.
    rings.push({ o: add(c, mul(out, R)), u: out, v: mul(normal, -1), ...paint(i) })
  }
  return rings
}

/**
 * 1 Ring gate (Ancient Alien Monolith). Kin to the world's monument (`paletteFor(look)` &
 * `MONUMENT_ACCENT_HEX[look]`): smooth carved dark basalt stone, polished obsidian spines, and a
 * continuous biome-accent inlay conduit tracing the open central bore. A fractured shard lies
 * beside it on the bed.
 */
function ringGate(b: SolidBuilder, d: Dice, _salt: number, ctx: ShapeContext): void {
  const pal = paletteFor(ctx.look)
  const ink = rgb(0x14151a)
  const stone = mixc(rgb(pal.darkRockA), ink, 0.82)
  const pale = mixc(rgb(pal.rockLight), rgb(0xece6d8), 0.3)
  const obsidian = mixc(ink, rgb(pal.darkRockA), 0.12)
  const inlay = rgb(MONUMENT_ACCENT_HEX[ctx.look] ?? 0x48e8d8)

  const R = 15, tilt = d.f(0.1, 0.2) * d.sign()
  const e1: V3 = [1, 0, 0], e2: V3 = [0, Math.cos(tilt), Math.sin(tilt)]
  const centre: V3 = [0, 4.6, 0]
  const gapAt = d.sign() > 0 ? d.f(0.75, 1.15) : d.f(2.0, 2.4), gap = d.f(0.32, 0.44)
  const count = 56
  const paint = (i: number): { r: number; c: RGB; gloss?: number } => ({
    r: i % 8 === 0 ? 2.18 : 1.88,
    c: i % 8 === 0 ? mixc(stone, pale, 0.14) : stone,
    gloss: 0.28,
  })
  const skin = (glowScale: number) => (i: number, k: number): Paint => {
    // Inner facets (k = 5, 6 of 12 when turn = 0; let's check angle!).
    // Wait: on arcRings, `u = out` (radially outward from ring centre!), `v = -normal`.
    // k/12 * TAU: k = 6 is angle PI = `-u` (facing the centre of the gate!), k = 5..6..7 straddle `-u`.
    // k = 0, 1, 11 face radially outward (`+u`). k = 3, 9 face axially along `±normal`.
    if (k === 6) return { c: inlay, glow: 0.95 * glowScale, gloss: 0.55 }
    if (k === 5 || k === 7) return { c: obsidian, gloss: 0.9 }
    if (k === 0 || k === 3 || k === 9) return { c: obsidian, gloss: 0.85 }
    if (i % 8 === 0) return { c: mixc(stone, pale, 0.16), gloss: 0.35 }
    return { c: mixc(stone, pale, 0.05), gloss: 0.26 }
  }
  const main = arcRings(centre, e1, e2, R, gapAt + gap / 2, gapAt - gap / 2 + TAU, count, paint)
  main[0] = { ...main[0], r: 1.45, c: obsidian, gloss: 0.6 }
  main[count] = { ...main[count], r: 1.45, c: inlay, glow: 1.0, gloss: 0.7 }
  b.loft(main, 12, { paint: skin(1) })
  wrapSpans(b, main, 8, 2, 0)

  // Fallen fractured alien arc resting on the bed beside the gap.
  const fx = Math.cos(gapAt) > 0 ? 1 : -1
  const lieC: V3 = [fx * d.f(4.5, 7.2), 0.7, d.f(-6, -3)]
  const turn = Math.atan2(lieC[2], lieC[0]) + d.f(-0.45, 0.1)
  const g1: V3 = [Math.cos(turn), 0.05, Math.sin(turn)], g2: V3 = unit([-Math.sin(turn), 0, Math.cos(turn)])
  const piece = arcRings(lieC, unit(g1), g2, R, 0.2, 0.2 + gap * 0.8, 10, i => ({
    r: i % 4 === 0 ? 2.15 : 1.85,
    c: stone,
    gloss: 0.3,
  }))
  piece[0] = { ...piece[0], r: 1.45, c: obsidian }
  piece[10] = { ...piece[10], r: 1.45, c: obsidian }
  b.loft(piece, 12, { paint: skin(0.32) })
  wrapSpans(b, piece, 8, 2, 0)

  // Stepped obsidian-inlaid monolith footings where the arch meets the bed.
  for (const sx of [-1, 1]) {
    const x = sx * Math.sqrt(R * R - centre[1] * centre[1])
    beam(b, [[x, -1.5, -4.8], [x, -1.5, 4.8]], () => 3.5, 2.5, [1, 0, 0], t => ({
      c: Math.abs(t - 0.5) < 0.15 ? inlay : obsidian,
      glow: Math.abs(t - 0.5) < 0.15 ? 0.55 : 0,
      gloss: 0.65,
    }))
  }
}

/**
 * 2 Beacon tower (Lost Fleet). Stepped braced plinth with 4 buttress ribs, weathered ceramic &
 * vermilion tower shaft, 6-post lantern gallery (1 broken), bright amber Fresnel beacon, and
 * toppled parabolic dish. Serves as coastal breaching landmark or abyssal guide.
 */
function beacon(b: SolidBuilder, d: Dice, salt: number, ctx: ShapeContext): void {
  const steps: LathePoint[] = [
    { r: 10, y: -4, c: DARK }, { r: 10, y: 0.9, c: PLATE },
    { r: 8.2, y: 0.9, c: PLATE }, { r: 8.2, y: 1.8, c: ALLOY, gloss: 0.35 },
    { r: 6.4, y: 1.8, c: PLATE }, { r: 6.4, y: 2.7, c: CERAMIC, gloss: 0.4 },
    { r: 3.3, y: 2.7, c: DARK },
  ]
  const plinth = lathe(steps)
  b.loft(plinth, 8, { flat: true, turn: Math.PI / 8, paint: (i, k) => (i % 2 ? { c: mixc(PLATE, DARK, 0.4), gloss: 0.15 } : plating(i, k, salt)) })
  for (let i = 0; i < 6; i += 2) b.hull([...ringPoints(plinth[i], 8, 1, Math.PI / 8), ...ringPoints(plinth[i + 1], 8, 1, Math.PI / 8)])

  const leanTo = d.f(0, TAU)
  const lean = ctx.breaching ? d.f(0.06, 0.13) : d.f(0.15, 0.25)
  const axis = unit([Math.cos(leanTo) * Math.sin(lean), Math.cos(lean), Math.sin(leanTo) * Math.sin(lean)])
  const f = frameFor(axis, [0, 0, 1])
  const foot: V3 = [0, 2.2, 0]
  const up = (y: number): V3 => add(foot, mul(axis, y))

  // Four diagonal structural buttress ribs bracing the tower shaft squarely into the stepped plinth.
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU + Math.PI / 4
    const radOut = add(mul(f.u, Math.cos(a)), mul(f.v, Math.sin(a)))
    const pLow = add(up(-0.7), mul(radOut, 6.2))
    const pHigh = add(up(5.6), mul(radOut, 1.85))
    beam(b, [pLow, pHigh], () => 0.48, 0.48, radOut, t => ({ c: t > 0.65 ? LIVERY : DARK, gloss: 0.4 }))
  }

  const shaft: LathePoint[] = [
    { r: 3.05, y: 0, c: DARK },
    { r: 2.75, y: 1.0, c: CERAMIC, gloss: 0.45 },
    { r: 2.52, y: 6.2, c: ALLOY, gloss: 0.55 },
    { r: 2.56, y: 6.8, c: LIVERY, gloss: 0.45 },
    { r: 2.48, y: 7.5, c: TRIM, gloss: 0.5 },
    { r: 2.40, y: 8.2, c: CERAMIC, gloss: 0.55 },
    { r: 2.22, y: 13.0, c: CERAMIC, gloss: 0.5 },
    { r: 3.9, y: 13.5, c: DARK, gloss: 0.3 },
    { r: 3.9, y: 14.1, c: LIVERY, gloss: 0.35 },
    { r: 1.2, y: 14.1, c: DARK },
  ]
  const tower = lathe(shaft, foot, f.u, f.v)
  b.loft(tower, 16, { creases: [1, 3, 5, 6, 7, 8] })
  wrapSpans(b, tower, 8, 1, 0, 0, 7)
  b.hull([...ringPoints(tower[7], 8), ...ringPoints(tower[8], 8)])

  // Fresnel lamp lens inside a 6-post cage with one post sheared away.
  b.loft(lathe([
    { r: 0.5, y: 14.0, c: AMBER, glow: 0.7 },
    { r: 1.55, y: 14.8, c: AMBER, glow: 1 },
    { r: 1.8, y: 15.7, c: AMBER, glow: 1 },
    { r: 1.55, y: 16.6, c: AMBER, glow: 1 },
    { r: 0.5, y: 17.3, c: AMBER, glow: 0.7 },
  ], foot, f.u, f.v), 14)
  const missing = d.i(0, 5)
  for (let k = 0; k < 6; k++) {
    if (k === missing) continue
    const a = (k / 6) * TAU, out = add(mul(f.u, Math.cos(a) * 3.3), mul(f.v, Math.sin(a) * 3.3))
    beam(b, [add(up(14.0), out), add(up(17.5), out)], () => 0.24, 0.24, f.u, () => ({ c: DARK, gloss: 0.45 }), 0)
  }
  const dome = lathe([
    { r: 3.7, y: 17.3, c: DARK }, { r: 3.8, y: 17.7, c: LIVERY, gloss: 0.45 }, { r: 3.0, y: 18.9, c: CERAMIC, gloss: 0.6 },
    { r: 1.45, y: 19.7, c: ALLOY, gloss: 0.6 }, { r: 0.3, y: 20.1, c: DARK }, { r: 0.16, y: 22.8, c: AMBER, glow: 0.7 },
  ], foot, f.u, f.v)
  b.loft(dome, 16, { creases: [1, 4] })
  b.hull([...ringPoints(tower[8], 8, 0.9), ...ringPoints(dome[1], 8), ...ringPoints(dome[3], 6), dome[5].o])

  // Toppled comms dish against the plinth: shallow concave reflector with livery rim and feed spike.
  const at = leanTo + Math.PI + d.f(-0.6, 0.6)
  const dishAxis = unit([Math.cos(at) * 0.8, 0.55, Math.sin(at) * 0.8])
  const df = frameFor(dishAxis, [0, 1, 0])
  const dishOrigin: V3 = [Math.cos(at) * 10.5, 2.4, Math.sin(at) * 10.5]
  const dish = lathe([
    { r: 0.7, y: 0, c: DARK }, { r: 3.3, y: 0.9, c: PLATE, gloss: 0.4 }, { r: 4.5, y: 2.0, c: CERAMIC, gloss: 0.55 },
    { r: 4.65, y: 2.2, c: LIVERY, gloss: 0.45 }, { r: 4.4, y: 2.26, c: ALLOY, gloss: 0.75 },
    { r: 3.2, y: 1.25, c: CERAMIC, gloss: 0.8 }, { r: 0.7, y: 0.5, c: DARK, gloss: 0.6 },
  ], dishOrigin, df.u, df.v)
  b.loft(dish, 16, { creases: [2, 3, 4] })
  b.hull([...ringPoints(dish[0], 6), ...ringPoints(dish[2], 10), ...ringPoints(dish[4], 10)])
}

/**
 * 3 Hull ribs (Lost Fleet sister ship). Nine ribs under a keel beam, a nave 15 m wide to drive
 * down, with lost-fleet orange-and-ceramic plating still clinging to one flank and a lit cyan
 * emergency keel conduit overhead.
 */
function ribs(b: SolidBuilder, d: Dice, salt: number): void {
  const zs = [-20, -15, -10, -5, 0, 5, 10, 15, 20]
  const taper = (z: number): number => 1 - 0.22 * (z / 22) ** 2
  const onRib = (z: number, t: number): V3 => {
    const th = t * Math.PI, k = taper(z)
    return [-8.2 * k * Math.cos(th), -2.5 + (10.6 * k + 2.5) * Math.sin(th) ** 0.7, z]
  }
  const whole = d.i(5, 6)
  const sideOfPlates = d.sign() > 0 ? 0 : 1
  zs.forEach((z, zi) => {
    const span = (t0: number, t1: number, count: number): void => {
      const pts: V3[] = []
      for (let i = 0; i <= count; i++) pts.push(onRib(z, t0 + (t1 - t0) * (i / count)))
      const rings = pathRings(pts, t => ({ r: 0.85 - 0.25 * Math.sin((t0 + (t1 - t0) * t) * Math.PI), c: PLATE }), 0.62, [0, 0, 1])
      b.loft(rings, 6, { flat: true, paint: (i, k) => ({ c: mixc(DARK, ALLOY, 0.25 + 0.5 * unit01(hash2(zi * 31 + i, k, salt))), gloss: 0.35 }) })
      wrapSpans(b, rings, 6, 2)
    }
    if (zi < whole) span(0, 1, 14)
    else {
      span(0, d.f(0.14, 0.36), 4)
      span(1 - d.f(0.14, 0.36), 1, 4)
    }
  })
  const lastZ = zs[whole - 1]
  const keel: V3[] = zs.slice(0, whole).map(z => add(onRib(z, 0.5), [0, 0.5, 0] as V3))
  keel.unshift(add(keel[0], [0, -0.4, -3.5] as V3))
  const fall = d.sign()
  keel.push([fall * d.f(0.5, 1.5), 6.5, lastZ + 5], [fall * d.f(4.5, 6.5), 0.4, lastZ + 10.5])
  beam(b, keel, () => 0.95, 0.75, [1, 0, 0], t => ({ c: t < 0.7 ? mixc(CERAMIC, PLATE, t) : SCORCH, gloss: 0.35 }))
  for (const t of [0.24, 0.76]) {
    beam(b, zs.slice(0, whole).map(z => onRib(z, t)), () => 0.5, 0.35, [0, 1, 0], () => ({ c: DARK, gloss: 0.35 }), 2)
  }
  beam(b, zs.slice(0, whole).map(z => add(onRib(z, 0.5), [0, -0.75, 0] as V3)), () => 0.3, 0.14, [1, 0, 0], () => ({ c: CYAN, glow: 0.9 }), 0)

  const t0 = sideOfPlates ? 0.7 : 0.05, t1 = sideOfPlates ? 0.95 : 0.3
  const sheet = zs.slice(0, d.i(3, 4)).map((z): Ring => {
    const lo = onRib(z, t0), hi = onRib(z, t1)
    const chord = mul(sub(hi, lo), 0.5)
    const o = add(lerp3(lo, hi, 0.5), mul(unit([lo[0] + hi[0], 0, 0]), 0.9))
    const thin = mul(unit(cross([0, 0, 1], chord)), 0.22)
    return { o, u: chord, v: thin, r: Math.SQRT2, c: CERAMIC, gloss: 0.5 }
  })
  b.loft(sheet, 4, {
    flat: true, turn: Math.PI / 4,
    paint: (i, k) => (k === 1 ? { c: LIVERY, gloss: 0.45 } : k === 3 ? { c: TRIM, gloss: 0.4 } : plating(i, k, salt + 9)),
  })
  wrapSpans(b, sheet, 4, 1, Math.PI / 4)
}

/**
 * 4 Sunken colonnade (Biome Ruin). Twin dark-stone plinth rails flanking a wide open avenue,
 * fluted biome-accented monolith columns, overhead arched lintels with inlaid conduits, and a
 * fallen drum beside the colonnade.
 */
function sunkenTemple(b: SolidBuilder, d: Dice, _salt: number, ctx: ShapeContext): void {
  const pal = paletteFor(ctx.look)
  const stone = mixc(rgb(pal.darkRockA), rgb(0x181c22), 0.65)
  const trim = mixc(rgb(pal.rockLight), stone, 0.45)
  const inlay = rgb(MONUMENT_ACCENT_HEX[ctx.look] ?? 0x48e8d8)

  // Parallel plinth rails leaving |x| < 5 open down the central axis.
  for (const sx of [-1, 1] as const) {
    beam(b, [[sx * 7.5, -0.5, -14.5], [sx * 7.5, -0.5, 14.5]], () => 2.2, 1.5, [1, 0, 0], t => ({
      c: Math.abs(t - 0.5) < 0.08 ? trim : stone,
      gloss: 0.22,
    }))
  }

  const colZ = [-10, 0, 10]
  const brokenColSide = d.sign()
  const brokenColIdx = d.i(0, 2)
  for (const sx of [-1, 1] as const) {
    for (let zi = 0; zi < colZ.length; zi++) {
      const broken = sx === brokenColSide && zi === brokenColIdx && zi !== 1
      const topH = broken ? d.f(5.2, 7.6) : 11.4
      const profile: LathePoint[] = [
        { r: 1.45, y: -1.6, c: stone },
        { r: 1.45, y: 0.9, c: stone },
        { r: 1.12, y: 1.4, c: trim, gloss: 0.28 },
        { r: 1.0, y: topH * 0.52, c: stone, gloss: 0.24 },
        { r: 0.92, y: topH - 0.6, c: trim, glow: 0.28, gloss: 0.35 },
        { r: 1.32, y: topH, c: broken ? stone : inlay, glow: broken ? 0.15 : 0.72, gloss: 0.45 },
        { r: 1.24, y: topH + 0.5, c: trim, gloss: 0.35 },
      ]
      const rings = lathe(profile, [sx * 7.5, 0, colZ[zi]])
      b.loft(rings, 12, {
        creases: [1, 2, 5, 6],
        radial: (a, idx) => (idx >= 2 && idx <= 4 ? 1 + 0.08 * Math.cos(6 * a) : 1),
      })
      b.hull([...ringPoints(rings[0], 8, 1.05), ...ringPoints(rings[3], 8, 1.05)])
      b.hull([...ringPoints(rings[3], 8, 1.05), ...ringPoints(rings[5], 8, 1.08), ...ringPoints(rings[6], 6, 1.05)])
    }

    // Overhead longitudinal architrave linking the row of columns.
    beam(b, [[sx * 7.5, 12.4, -11.8], [sx * 7.5, 12.4, 11.8]], () => 1.35, 0.72, [1, 0, 0], t => ({
      c: Math.abs(Math.sin(t * Math.PI * 3)) < 0.35 ? inlay : stone,
      glow: Math.abs(Math.sin(t * Math.PI * 3)) < 0.35 ? 0.65 : 0.08,
      gloss: 0.38,
    }))
  }

  // Two high overhead arched lintels keeping > 12 m headroom above the bed.
  for (const az of [0, brokenColSide === 1 ? -10 : 10]) {
    const pts: V3[] = [-7.5, -4.8, -2.2, 0, 2.2, 4.8, 7.5].map((x) => [
      x, 12.6 + 2.4 * Math.cos((x / 7.5) * (Math.PI * 0.45)), az,
    ])
    beam(b, pts, t => 1.15 - 0.2 * Math.sin(t * Math.PI), 0.7, [0, 0, 1], t => ({
      c: Math.abs(t - 0.5) < 0.16 ? inlay : trim,
      glow: Math.abs(t - 0.5) < 0.16 ? 0.85 : 0.12,
      gloss: 0.45,
    }))
  }

  // Crown rune spire on top of the central archway (kept <= 17 m).
  const crest = lathe([
    { r: 1.8, y: 14.4, c: stone, gloss: 0.35 },
    { r: 1.5, y: 15.6, c: inlay, glow: 0.92, gloss: 0.65 },
    { r: 0.75, y: 16.5, c: inlay, glow: 0.78, gloss: 0.65 },
    { r: 0.25, y: 17.0, c: trim, gloss: 0.45 },
  ])
  b.loft(crest, 6, { creases: [1, 2] })
  b.hull([...ringPoints(crest[0], 6, 1.06), ...ringPoints(crest[1], 6, 1.06), ...ringPoints(crest[2], 6, 1.06), crest[3].o])

  // Toppled drum resting outside the corridor.
  const drumSide = brokenColSide
  const dYaw = d.f(0.2, 0.8) * drumSide
  const f = frameFor(unit([Math.sin(dYaw), 0.05, Math.cos(dYaw)]), [0, 1, 0])
  const drum = lathe([
    { r: 1.05, y: 0, c: stone },
    { r: 1.15, y: 0.5, c: trim },
    { r: 1.05, y: 3.4, c: stone },
    { r: 1.1, y: 3.9, c: inlay, glow: 0.4 },
  ], [drumSide * 13.8, 0.8, d.f(-4.5, 4.5)], f.u, f.v)
  b.loft(drum, 10, { creases: [1, 2] })
  b.hull([...ringPoints(drum[0], 6), ...ringPoints(drum[3], 6)])
}

/**
 * 5 Deep observatory (Lost Fleet Benthic Lab). Elevated octagonal deck carried on four angled
 * tripod legs, with an open 9 m central drive-through underpass and a glowing sapphire cupola.
 */
function hydroObservatory(b: SolidBuilder, d: Dice, salt: number, ctx: ShapeContext): void {
  const accent = rgb(MONUMENT_ACCENT_HEX[ctx.look] ?? 0x4ef2ff)
  const yawOff = d.f(-0.18, 0.18)

  // Four diagonal legs at 45 deg intervals so both X=0 and Z=0 avenues stay clear underneath.
  for (let k = 0; k < 4; k++) {
    const a = yawOff + (k / 4) * TAU + Math.PI / 4
    const ca = Math.cos(a), sa = Math.sin(a)
    const pts: V3[] = [
      [ca * 13.5, -2.2, sa * 13.5],
      [ca * 9.0, 4.4, sa * 9.0],
      [ca * 4.4, 9.8, sa * 4.4],
    ]
    const ref: V3 = [-sa, 0, ca]
    beam(b, pts, t => 1.05 - 0.25 * t, 0.85, ref, t => ({
      c: t > 0.72 ? TRIM : t > 0.35 ? ALLOY : DARK,
      glow: t > 0.42 && t < 0.58 ? 0.55 : 0,
      gloss: 0.5,
    }))
    const foot = lathe([
      { r: 2.3, y: -2.2, c: DARK },
      { r: 2.1, y: 0.4, c: PLATE, gloss: 0.35 },
      { r: 1.35, y: 1.2, c: ALLOY, gloss: 0.45 },
    ], [ca * 13.5, 0, sa * 13.5])
    b.loft(foot, 8, { creases: [1] })
    b.hull([...ringPoints(foot[0], 8, 1.05), ...ringPoints(foot[1], 8, 1.05), ...ringPoints(foot[2], 6, 1.05)])
  }

  // Elevated observation ring & faceted dome with luminous viewport slit.
  const dome = lathe([
    { r: 4.8, y: 9.0, c: DARK, gloss: 0.35 },
    { r: 7.2, y: 10.1, c: plating(1, 0, salt).c!, gloss: 0.45 },
    { r: 7.2, y: 11.4, c: CERAMIC, gloss: 0.55 },
    { r: 6.2, y: 12.1, c: accent, glow: 0.95, gloss: 0.85 },
    { r: 6.2, y: 13.2, c: accent, glow: 0.95, gloss: 0.85 },
    { r: 5.5, y: 13.8, c: CERAMIC, gloss: 0.55 },
    { r: 3.6, y: 15.6, c: ALLOY, gloss: 0.6 },
    { r: 1.2, y: 16.4, c: LIVERY, gloss: 0.5 },
    { r: 0.48, y: 16.5, c: DARK, gloss: 0.4 },
    { r: 0.28, y: 17.6, c: CYAN, glow: 0.85, gloss: 0.7 },
  ])
  b.loft(dome, 16, {
    creases: [1, 2, 3, 4, 5, 7, 8],
    paint: (i, k) => (i === 3 || i === 4 ? { c: k % 2 === 0 ? accent : CYAN, glow: k % 2 === 0 ? 0.96 : 0.78, gloss: 0.85 } : undefined),
  })
  b.hull([...ringPoints(dome[0], 8, 1.05), ...ringPoints(dome[1], 8, 1.05), ...ringPoints(dome[2], 8, 1.05)])
  b.hull([...ringPoints(dome[2], 8, 1.05), ...ringPoints(dome[4], 8, 1.05), ...ringPoints(dome[5], 8, 1.05)])
  b.hull([...ringPoints(dome[5], 8, 1.05), ...ringPoints(dome[6], 8, 1.05), ...ringPoints(dome[7], 6, 1.06), dome[9].o])
}

/**
 * 6 Bioluminescent sanctuary (Reef Architecture). Three sweeping coral-basalt ribs arcing overhead
 * around a suspended crystalline spore-lantern heart, leaving an open central drive-through bowl.
 */
function sporeSpire(b: SolidBuilder, d: Dice, _salt: number, ctx: ShapeContext): void {
  const pal = paletteFor(ctx.look)
  const rock = mixc(rgb(pal.darkRockA), rgb(0x161c20), 0.55)
  const coral = mixc(rgb(pal.rockLight), rock, 0.35)
  const bio = rgb(MONUMENT_ACCENT_HEX[ctx.look] ?? 0x52ff9a)
  const phase = d.f(-0.12, 0.12)

  // Three curved organic arch ribs starting at r = 11.8 m, keeping the X=0 central avenue open.
  for (let i = 0; i < 3; i++) {
    const a = phase + (i / 3) * TAU
    const ca = Math.cos(a), sa = Math.sin(a)
    const sweep: V3[] = [
      [ca * 11.8, -2.0, sa * 11.8],
      [ca * 10.2, 3.2, sa * 10.2],
      [ca * 7.8, 8.6, sa * 7.8],
      [ca * 4.8, 13.8, sa * 4.8],
      [ca * 3.1, 17.6, sa * 3.1],
      [ca * 4.2, 19.6, sa * 4.2],
    ]
    const ref: V3 = [-sa, 0, ca]
    const rib = pathRings(sweep, (t, idx) => ({
      r: (1.55 - 0.95 * t) * (idx === 4 ? 1.15 : 1),
      c: t > 0.7 ? bio : idx % 2 ? coral : rock,
      glow: t > 0.65 ? 0.85 : t > 0.35 ? 0.25 : 0.05,
      gloss: 0.28,
    }), 1, ref)
    b.loft(rib, 10, {
      radial: (ang) => 1 + 0.1 * Math.cos(4 * ang + i),
    })
    wrapSpans(b, rib, 6, 1)

    // Root cluster of glowing basal spore bulbs outside the arch legs and central corridor.
    const ba = a + (i === 0 ? d.f(-0.22, 0.22) : i === 1 ? 0.08 : -0.08)
    const bulb = lathe([
      { r: 1.75, y: -1.4, c: rock },
      { r: 1.95, y: 0.8, c: coral, glow: 0.32 },
      { r: 1.45, y: 2.3, c: bio, glow: 0.88, gloss: 0.45 },
      { r: 0.55, y: 3.1, c: bio, glow: 0.96, gloss: 0.5 },
    ], [Math.cos(ba) * 12.6, 0, Math.sin(ba) * 12.6])
    b.loft(bulb, 10, { creases: [1] })
    b.hull([...ringPoints(bulb[0], 6, 1.06), ...ringPoints(bulb[1], 6, 1.06), ...ringPoints(bulb[2], 6, 1.06), ...ringPoints(bulb[3], 6, 1.06)])
  }

  // Suspended spore-heart crystal lantern hanging high at y = 11.4..16.2 m.
  const heart = lathe([
    { r: 0.36, y: 11.4, c: bio, glow: 0.95, gloss: 0.65 },
    { r: 1.95, y: 12.6, c: bio, glow: 0.92, gloss: 0.6 },
    { r: 2.75, y: 14.0, c: coral, glow: 0.68, gloss: 0.45 },
    { r: 1.8, y: 15.4, c: bio, glow: 0.95, gloss: 0.65 },
    { r: 0.42, y: 16.4, c: bio, glow: 0.85, gloss: 0.5 },
  ])
  b.loft(heart, 8, {
    creases: [1, 2, 3],
    radial: (ang, idx) => (idx === 2 ? 1 + 0.14 * Math.cos(4 * ang) : 1),
  })
  b.hull([heart[0].o, ...ringPoints(heart[1], 6, 1.06), ...ringPoints(heart[2], 6, 1.08), ...ringPoints(heart[3], 6, 1.06), heart[4].o])
}

const SUNKEN_BUILDERS: readonly ((b: SolidBuilder, d: Dice, salt: number, ctx: ShapeContext) => void)[] = [
  starship, ringGate, beacon, ribs, sunkenTemple, hydroObservatory, sporeSpire,
]

/** The structure at `site`, in local metres before its scale. The same seed gives the same wreck. */
export function buildSunkenShape(site: Pick<SunkenSite, 'kind' | 'seed'> & Partial<Pick<SunkenSite, 'look' | 'breaching'>>): SolidMesh {
  const k = Math.max(0, Math.min(SUNKEN_KIND_COUNT - 1, site.kind | 0))
  const ctx: ShapeContext = {
    look: Math.max(0, Math.min(8, Math.round(site.look ?? 3))),
    breaching: !!site.breaching,
  }
  const b = new SolidBuilder()
  SUNKEN_BUILDERS[k](b, dice(hash2(k, 101, site.seed >>> 0)), site.seed >>> 0, ctx)
  return b.build()
}

/**
 * Gentle underwater ocean current & buoyant push through ancient alien ring gates. Continuous finite
 * acceleration (m/s^2) written to `out`; bi-directional along the driver's crossing direction.
 */
export function sunkenGateForceAt(
  data: TerrainData,
  sea: number,
  seaKind: number,
  clockSec: number,
  x: number,
  y: number,
  z: number,
  out: { x: number; y: number; z: number },
  vx = 0,
  vz = 0,
  strength: number = worldSunkenGateBoost.value,
): boolean {
  if (data.settings.dry > 0 || seaKind !== 1 || !(strength > 0) || !Number.isFinite(clockSec) || !Number.isFinite(sea)) return false
  const sites = buildSunkenLayout(data, sea)
  let applied = false
  const sClamped = Math.min(2, strength)
  for (const site of sites) {
    if (site.kind !== SUNKEN_KIND.ringGate) continue
    const wx = nearestImage(x, site.x, data.size)
    const wz = nearestImage(z, site.z, data.size)
    const dx = wx - site.x
    const dz = wz - site.z
    const along = dx * site.dirX + dz * site.dirZ
    const across = dx * site.dirZ - dz * site.dirX
    const cy = site.y + 4.6 * site.scale
    const dy = y - cy
    const radial = Math.hypot(across, dy)
    const maxAlong = 14 * site.scale
    const maxRadial = 12.5 * site.scale
    if (Math.abs(along) >= maxAlong || radial >= maxRadial || y < site.y - 1.0) continue

    const axialFall = smoothstep(maxAlong, maxAlong * 0.2, Math.abs(along))
    const radFall = smoothstep(maxRadial, maxRadial * 0.3, radial)
    const env = axialFall * radFall * sClamped
    if (env <= 0) continue

    const phase = (site.seed & 1023) * 0.006 + clockSec * 1.9
    const pulse = 0.78 + 0.22 * Math.sin(phase)
    const vAlong = (Number.isFinite(vx) ? vx : 0) * site.dirX + (Number.isFinite(vz) ? vz : 0) * site.dirZ
    const push = Math.abs(vAlong) >= 0.5
      ? 6.5 * env * pulse * (vAlong >= 0 ? 1 : -1)
      : 3.0 * env * pulse

    out.x += site.dirX * push
    out.z += site.dirZ * push
    out.y += 2.2 * env * pulse

    // Gentle radial centering inside the bore.
    const center = 1.2 * env
    out.x += -site.dirZ * (across / Math.max(1, maxRadial)) * center
    out.z += site.dirX * (across / Math.max(1, maxRadial)) * center
    out.y += (-dy / Math.max(1, maxRadial)) * center * 0.6
    applied = true
  }
  return applied
}

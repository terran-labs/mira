/**
 * Sunken structures on the beds of ocean worlds: where they lie and what they are, as plain
 * data. No Three.js, DOM or Rapier imports, so placement and shapes are the same in a
 * headless test, a worker and the game; SunkenStructureSystem.ts only wraps the result.
 *
 * PROTOTYPE (issue #145): four designs for the owner to steer. Nothing here is a stored
 * mesh: each wreck is built from its site's seed with the reef's loft builder
 * (reefShapes.ts), and its colliders are convex wraps laid along the same rings its skin is.
 *
 *   0 Starship hull   a fuselage broken in two; the rear half is a tunnel to drive through
 *   1 Ring gate       a 30 m ring standing half buried, a piece of it fallen beside it
 *   2 Beacon tower    a leaning signal tower on a stepped plinth, its lamp still lit
 *   3 Hull ribs       the frames of a ship's hull, a nave to drive down
 *
 * Local units are metres before `site.scale`; +Y is up, 0 is the seabed at the site and +Z
 * is the way the site faces. Masses run below 0 so they read as settled into the bed, and
 * the bed stays the only floor: where a hull dips under it, a vehicle drives on the ground.
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { TerrainData } from './generate'
import { hash2, rng, subSeed } from './noise'
import {
  SolidBuilder, add, cross, dice, frameFor, lathe, lerp3, mixc, mul, pathRings, rgb, ringPoints, sub, unit,
  type LathePoint, type Paint, type RGB, type Ring, type SolidMesh, type V3,
} from './reefShapes'
import { HeightSampler } from './sampler'

export const SUNKEN_KIND = { starship: 0, ringGate: 1, beacon: 2, ribs: 3 } as const
export const SUNKEN_KIND_COUNT = 4
export const SUNKEN_KIND_NAMES = ['Starship hull', 'Ring gate', 'Beacon tower', 'Hull ribs'] as const
/** Footprint radius of each design, metres before scale. The reef keeps clear of it. */
export const SUNKEN_KIND_RADIUS: readonly number[] = [40, 28, 17, 28]
/** Top of each design above the bed, metres before scale. Placement keeps it under the sea. */
export const SUNKEN_KIND_HEIGHT: readonly number[] = [15.5, 22, 25, 12.5]
/** Water kept over the top of every structure, metres. */
export const SUNKEN_HEADROOM = 2.5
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
 * Where this world's sunken structures lie for a sea level: deterministic, deep enough to
 * stay under water, on level bed, and spread a fifth of the world apart. A world with room
 * gets one of each design before any repeats. Dry worlds get none.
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
  const want = Math.max(4, Math.min(8, Math.round(size / 512)))
  // The order designs are handed out in: a seeded shuffle, so worlds differ in which comes first.
  const order = [0, 1, 2, 3]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    const t = order[i]; order[i] = order[j]; order[j] = t
  }
  const n = { x: 0, y: 0, z: 0 }
  const grid = 30
  const candidates: { x: number; y: number; z: number; depth: number; tie: number }[] = []
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const x = wrapCoord(-half + ((gx + next()) / grid) * size, size)
      const z = wrapCoord(-half + ((gz + next()) / grid) * size, size)
      const tie = next()
      const y = s.heightAt(x, z)
      const depth = sea - y
      if (depth < 12 || s.normalAt(x, z, n).y < 0.9) continue
      candidates.push({ x, y, z, depth, tie })
    }
  }
  const spacing = size * 0.2
  const sites: SunkenSite[] = []
  for (let slot = 0; slot < want; slot++) {
    const kind = order[slot % order.length]
    const wish = 0.9 + 0.25 * unit01(hash2(slot, 3, seed))
    let best: SunkenSite | null = null
    let bestScore = -Infinity
    for (const c of candidates) {
      const scale = Math.min(wish, (c.depth - SUNKEN_HEADROOM) / SUNKEN_KIND_HEIGHT[kind])
      if (scale < 0.7) continue
      // Shallower beds are better lit, so a wreck there is found and seen; deep ones still count.
      const light = 1 - Math.min(1, Math.max(0, (c.depth - 24) / 34))
      const score = scale * 2 + light * 3 + c.tie * 0.8
      if (score <= bestScore) continue
      if (sites.some(o => Math.hypot(wrapDelta(c.x, o.x, size), wrapDelta(c.z, o.z, size)) < spacing)) continue
      const radius = SUNKEN_KIND_RADIUS[kind] * scale
      // Level bed under the whole footprint, and all of it deep enough.
      let ok = true
      for (let k = 0; k < 12 && ok; k++) {
        const a = (k / (k < 8 ? 8 : 4)) * TAU, rr = k < 8 ? radius : radius * 0.5
        const h = s.heightAt(c.x + Math.cos(a) * rr, c.z + Math.sin(a) * rr)
        ok = Math.abs(h - c.y) < 2.5 + radius * 0.05
      }
      if (!ok) continue
      const turn = unit01(hash2(slot, 5, seed)) * TAU
      bestScore = score
      best = { x: c.x, y: c.y, z: c.z, dirX: Math.sin(turn), dirZ: Math.cos(turn), kind, radius, scale, seed: hash2(slot, 7, seed) >>> 0 }
    }
    if (best) sites.push(best)
  }
  bySea.set(sea, sites)
  return sites
}

// ---------------------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------------------

const ALLOY = rgb(0xb4bec6), PLATE = rgb(0x7c8892), DARK = rgb(0x3a424a), SCORCH = rgb(0x1a1c20)
const LIVERY = rgb(0xff6a1a), CYAN = rgb(0x5fe3ff), AMBER = rgb(0xffb04a)
type Dice = ReturnType<typeof dice>

/** Hull plating: each facet its own shade of alloy, polished where the silt has not settled. */
const plating = (i: number, k: number, salt: number): Paint => {
  const h = unit01(hash2(i, k, salt))
  return { c: mixc(PLATE, ALLOY, 0.3 + 0.45 * h), gloss: 0.35 + 0.4 * h }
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

/**
 * 0 Starship hull. The bow ploughed into the bed and sheared off; the rear half settled
 * beside it, open at both ends, a tunnel 10 m across with its ceiling strip still lit. One
 * wing and its engine pod stand; the other pod lies where it fell.
 */
function starship(b: SolidBuilder, d: Dice, salt: number): void {
  const seg = 16
  // Bow: a closed nose that opens at the break, with a bulkhead 12 m inside.
  const nose: V3 = [0, -3.2, 31], breakAt: V3 = [d.f(-1, 1), 2.6, 1.5]
  const bowT = [0, 0.05, 0.13, 0.26, 0.42, 0.62, 0.82, 1]
  const bowR = [0.7, 2.3, 3.7, 5.0, 5.8, 6.2, 6.3, 6.3]
  const bowAxis = unit(sub(breakAt, nose))
  const bow = pathRings(bowT.map(t => lerp3(nose, breakAt, t)), (_, i) => ({ r: bowR[i], c: PLATE }), 1, [0, 1, 0])
  // The break is a shear, not a clean cut: the last ring leans along the hull.
  const shear = d.f(0.3, 0.5) * d.sign()
  const lean = (g: Ring, k: number): Ring => ({ ...g, v: add(g.v, mul(bowAxis, k)) })
  bow[7] = lean(bow[7], shear)
  const inside = (g: Ring): Ring => ({ ...g, r: g.r - 0.8 })
  const bowRings = [...bow, inside(bow[7]), inside(bow[6]), inside(bow[5])]
  b.loft(bowRings, seg, {
    flat: true,
    paint: (i, k) => {
      // Facets 0 and 15 of 16 are the ceiling: its light strip still runs.
      if (i >= 8 && (k === 0 || k === 15)) return { c: CYAN, glow: 0.5, gloss: 0.6 }
      if (i >= 7) return { c: i === 7 ? SCORCH : DARK, gloss: 0.1 }
      // Bridge ports high on both sides of the nose, a livery band, then plating scorched toward the break.
      if (i === 2 && (k === 1 || k === 2 || k === 13 || k === 14)) return { c: CYAN, glow: 0.55, gloss: 0.9 }
      if (i === 4) return { c: mixc(LIVERY, PLATE, 0.25 * unit01(hash2(i, k, salt))), gloss: 0.4 }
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

  // Rear half: knocked aside and settled level, so the bed runs through it as its floor.
  const side = d.sign(), yaw = d.f(0.1, 0.2) * side
  const from: V3 = [side * d.f(2.5, 4), 1.6, -5.5]
  const along: V3 = unit([Math.sin(yaw), 0.03, -Math.cos(yaw)])
  const rearT = [0, 5, 11, 17, 23, 27], rearR = [6.3, 6.3, 6.2, 5.9, 5.4, 5.0]
  // Built tail to break, so the loft advances along its own frames.
  const rearPts = rearT.map(t => add(from, mul(along, t))).reverse()
  const rear = pathRings(rearPts, (_, i) => ({ r: [...rearR].reverse()[i], c: PLATE }), 1, [0, 1, 0])
  rear[5] = lean(rear[5], -shear)
  pipe(b, rear, 0.8, seg, (i, k, inner) => {
    if (inner) return k === 0 || k === 15 ? { c: CYAN, glow: i % 2 ? 0.75 : 0.3, gloss: 0.6 } : { c: i % 2 ? DARK : mixc(DARK, PLATE, 0.35), gloss: 0.12 }
    if (i === 3) return { c: mixc(LIVERY, PLATE, 0.25 * unit01(hash2(i, k, salt + 1))), gloss: 0.4 }
    const p = plating(i, k, salt + 1)
    return i === 4 ? { c: mixc(p.c!, SCORCH, 0.5), gloss: 0.15 } : p
  })

  // Dorsal fin and wings on the rear half.
  const mid = add(from, mul(along, 15)), right = unit(cross(along, [0, 1, 0]))
  beam(b, [add(mid, [0, 5.4, 0]), add(add(mid, [0, 8.4, 0]), mul(along, 3)), add(add(mid, [0, 11, 0]), mul(along, 7))],
    t => 4.2 - 2.6 * t, 0.35, along, () => ({ c: PLATE, gloss: 0.45 }))
  /** An engine pod: a closed body whose rear is a recessed, faintly lit exhaust cup. */
  const pod = (at: V3, axis: V3, lit: number): void => {
    const f = frameFor(axis, [0, 1, 0])
    const profile: LathePoint[] = [
      { r: 0.8, y: 1.6, c: AMBER, glow: lit, gloss: 0.2 },
      { r: 1.45, y: 0.3, c: SCORCH, glow: lit * 0.3 },
      { r: 1.75, y: 0, c: DARK, gloss: 0.5 },
      { r: 1.9, y: 0.7, c: PLATE, gloss: 0.5 },
      { r: 1.9, y: 7.5, c: ALLOY, gloss: 0.6 },
      { r: 1.3, y: 10.2, c: PLATE, gloss: 0.5 },
      { r: 0.35, y: 11.6, c: LIVERY, gloss: 0.5 },
    ]
    const rings = lathe(profile, at, f.u, f.v)
    b.loft(rings, 12, { creases: [1, 2, 3, 5] })
    b.hull([...ringPoints(rings[2], 8), ...ringPoints(rings[4], 8), ...ringPoints(rings[5], 6), rings[6].o])
  }
  const fore = mul(along, -1)
  const wingRoot = add(mid, mul(right, 5.6 * side))
  const wingTip = add(add(mid, mul(right, 15 * side)), [0, 1.8, 0] as V3)
  beam(b, [wingRoot, lerp3(wingRoot, wingTip, 0.5), wingTip], t => 4.4 - 2.2 * t, 0.4, along, () => ({ c: PLATE, gloss: 0.45 }))
  pod(add(add(wingTip, mul(along, 5)), [0, -0.3, 0] as V3), fore, 0.45)
  // The other wing: a torn stub, and its pod on the bed.
  const stubRoot = add(mid, mul(right, -5.6 * side))
  beam(b, [stubRoot, add(stubRoot, add(mul(right, -3.4 * side), [0, -0.8, 0] as V3))], t => 4.2 - 1.2 * t, 0.4, along, t => ({ c: mixc(PLATE, SCORCH, t), gloss: 0.3 }))
  const fallen = add(mid, add(mul(right, -19 * side), [0, 0.9, d.f(-6, 6)] as V3))
  pod(fallen, unit([Math.sin(yaw + 0.9 * side), 0.12, -Math.cos(yaw + 0.9 * side)]), 0)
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
 * 1 Ring gate. A 30 m ring standing in the bed, leaning, its conduit still lit on the inner
 * face; a stretch of it has fallen away and lies alongside. Drive through it.
 */
function ringGate(b: SolidBuilder, d: Dice, salt: number): void {
  const R = 15, tilt = d.f(0.12, 0.24) * d.sign()
  const e1: V3 = [1, 0, 0], e2: V3 = [0, Math.cos(tilt), Math.sin(tilt)]
  const centre: V3 = [0, 4.6, 0]
  const gapAt = d.sign() > 0 ? d.f(0.75, 1.15) : d.f(2.0, 2.4), gap = d.f(0.34, 0.46)
  const count = 44
  const paint = (i: number): { r: number; c: RGB; gloss?: number } => ({ r: i % 4 === 0 ? 2.3 : 1.9, c: PLATE, gloss: 0.4 })
  const skin = (salt2: number) => (i: number, k: number): Paint => {
    // Collars: a shade darker than the plating, one in four in the livery.
    if (i % 4 === 0 || i % 4 === 3) return { c: i % 16 < 2 || i % 16 === 15 ? mixc(LIVERY, PLATE, 0.3) : mixc(PLATE, DARK, 0.45), gloss: 0.3 }
    // Facet 3 of 8 faces the ring's centre: the conduit.
    if (k === 3) return { c: CYAN, glow: 0.7, gloss: 0.8 }
    return plating(i, k, salt2)
  }
  const main = arcRings(centre, e1, e2, R, gapAt + gap / 2, gapAt - gap / 2 + TAU, count, paint)
  // Torn ends: the core shows, dark at one and still arcing at the other.
  main[0] = { ...main[0], r: 1.5, c: SCORCH }
  main[count] = { ...main[count], r: 1.5, c: CYAN, glow: 0.9 }
  b.loft(main, 8, { flat: true, turn: Math.PI / 8, paint: skin(salt) })
  wrapSpans(b, main, 8, 2, Math.PI / 8)
  // The fallen stretch, flat on the bed beside the gap.
  const fx = Math.cos(gapAt) > 0 ? 1 : -1
  const lieC: V3 = [fx * d.f(4, 7), 0.7, d.f(-6, -3)]
  // The arc bows away from the gate, so the piece lies 12 to 25 m off its foot.
  const turn = Math.atan2(lieC[2], lieC[0]) + d.f(-0.5, 0.1)
  const g1: V3 = [Math.cos(turn), 0.05, Math.sin(turn)], g2: V3 = unit([-Math.sin(turn), 0, Math.cos(turn)])
  const piece = arcRings(lieC, unit(g1), g2, R, 0.2, 0.2 + gap * 0.8, 6, i => ({ r: i % 4 === 0 ? 2.3 : 1.9, c: PLATE, gloss: 0.3 }))
  piece[0] = { ...piece[0], r: 1.5, c: SCORCH }
  piece[6] = { ...piece[6], r: 1.5, c: SCORCH }
  b.loft(piece, 8, { flat: true, turn: Math.PI / 8, paint: (i, k) => (k === 3 ? { c: mixc(CYAN, DARK, 0.7), glow: 0.08 } : plating(i, k, salt + 3)) })
  wrapSpans(b, piece, 8, 2, Math.PI / 8)
  // Footings where the ring meets the bed.
  for (const sx of [-1, 1]) {
    const x = sx * Math.sqrt(R * R - centre[1] * centre[1])
    beam(b, [[x, -1.3, -4.5], [x, -1.3, 4.5]], () => 3.4, 2.4, [1, 0, 0], () => ({ c: DARK, gloss: 0.2 }))
  }
}

/**
 * 2 Beacon tower. A signal tower leaning on a stepped plinth; its lamp still burns inside a
 * cage that has lost a post, and its dish lies toppled against the steps.
 */
function beacon(b: SolidBuilder, d: Dice, salt: number): void {
  const steps: LathePoint[] = [
    { r: 10, y: -4, c: DARK }, { r: 10, y: 0.9, c: PLATE },
    { r: 8.2, y: 0.9, c: PLATE }, { r: 8.2, y: 1.8, c: ALLOY, gloss: 0.3 },
    { r: 6.4, y: 1.8, c: PLATE }, { r: 6.4, y: 2.7, c: ALLOY, gloss: 0.3 },
    { r: 3.2, y: 2.7, c: DARK },
  ]
  const plinth = lathe(steps)
  b.loft(plinth, 8, { flat: true, turn: Math.PI / 8, paint: (i, k) => (i % 2 ? { c: mixc(PLATE, DARK, 0.4), gloss: 0.15 } : plating(i, k, salt)) })
  for (let i = 0; i < 6; i += 2) b.hull([...ringPoints(plinth[i], 8, 1, Math.PI / 8), ...ringPoints(plinth[i + 1], 8, 1, Math.PI / 8)])

  const leanTo = d.f(0, TAU), lean = d.f(0.16, 0.27)
  const axis = unit([Math.cos(leanTo) * Math.sin(lean), Math.cos(lean), Math.sin(leanTo) * Math.sin(lean)])
  const f = frameFor(axis, [0, 0, 1])
  const foot: V3 = [0, 2.2, 0]
  const shaft: LathePoint[] = [
    { r: 3.0, y: 0, c: DARK }, { r: 2.7, y: 0.9, c: PLATE, gloss: 0.4 },
    { r: 2.45, y: 6.5, c: ALLOY, gloss: 0.55 }, { r: 2.5, y: 6.9, c: LIVERY, gloss: 0.4 }, { r: 2.4, y: 7.6, c: ALLOY, gloss: 0.55 },
    { r: 2.2, y: 13.0, c: PLATE, gloss: 0.45 },
    { r: 3.8, y: 13.5, c: DARK, gloss: 0.3 }, { r: 3.8, y: 14.1, c: PLATE, gloss: 0.3 }, { r: 1.2, y: 14.1, c: DARK },
  ]
  const tower = lathe(shaft, foot, f.u, f.v)
  b.loft(tower, 14, { creases: [1, 3, 4, 5, 6, 7] })
  wrapSpans(b, tower, 8, 1, 0, 0, 6)
  b.hull([...ringPoints(tower[6], 8), ...ringPoints(tower[7], 8)])
  const up = (y: number): V3 => add(foot, mul(axis, y))
  // The lamp: a lit lens, and the cage round it with one post gone.
  b.loft(lathe([
    { r: 0.5, y: 14.0, c: AMBER, glow: 0.6 }, { r: 1.5, y: 14.8, c: AMBER, glow: 1 }, { r: 1.75, y: 15.7, c: AMBER, glow: 1 },
    { r: 1.5, y: 16.6, c: AMBER, glow: 1 }, { r: 0.5, y: 17.3, c: AMBER, glow: 0.6 },
  ], foot, f.u, f.v), 12)
  const missing = d.i(0, 5)
  for (let k = 0; k < 6; k++) {
    if (k === missing) continue
    const a = (k / 6) * TAU, out = add(mul(f.u, Math.cos(a) * 3.2), mul(f.v, Math.sin(a) * 3.2))
    beam(b, [add(up(14.0), out), add(up(17.5), out)], () => 0.22, 0.22, f.u, () => ({ c: DARK, gloss: 0.4 }), 0)
  }
  const dome = lathe([
    { r: 3.6, y: 17.3, c: DARK }, { r: 3.7, y: 17.7, c: PLATE, gloss: 0.5 }, { r: 2.9, y: 18.9, c: ALLOY, gloss: 0.6 },
    { r: 1.4, y: 19.7, c: ALLOY, gloss: 0.6 }, { r: 0.3, y: 20.1, c: PLATE }, { r: 0.16, y: 22.6, c: LIVERY, glow: 0.3 },
  ], foot, f.u, f.v)
  b.loft(dome, 14, { creases: [1, 4] })
  b.hull([...ringPoints(tower[7], 8, 0.9), ...ringPoints(dome[1], 8), ...ringPoints(dome[3], 6), dome[5].o])

  // The dish, toppled against the plinth: a shallow bowl with a rolled edge.
  const at = leanTo + Math.PI + d.f(-0.6, 0.6)
  const dishAxis = unit([Math.cos(at) * 0.8, 0.55, Math.sin(at) * 0.8])
  const df = frameFor(dishAxis, [0, 1, 0])
  const dish = lathe([
    { r: 0.7, y: 0, c: DARK }, { r: 3.3, y: 0.9, c: PLATE, gloss: 0.4 }, { r: 4.5, y: 2.0, c: ALLOY, gloss: 0.5 },
    { r: 4.62, y: 2.2, c: LIVERY, gloss: 0.4 }, { r: 4.4, y: 2.26, c: ALLOY, gloss: 0.7 },
    { r: 3.2, y: 1.25, c: ALLOY, gloss: 0.8 }, { r: 0.7, y: 0.5, c: PLATE, gloss: 0.8 },
  ], [Math.cos(at) * 10.5, 2.4, Math.sin(at) * 10.5], df.u, df.v)
  b.loft(dish, 16, { creases: [2, 3, 4] })
  b.hull([...ringPoints(dish[0], 6), ...ringPoints(dish[2], 10), ...ringPoints(dish[4], 10)])
}

/**
 * 3 Hull ribs. What is left of a hull's frames: nine arches under a keel beam, a nave 15 m
 * wide to drive down. Toward the bow the keel has dropped and the frames are stumps; some
 * plating still hangs on one flank.
 */
function ribs(b: SolidBuilder, d: Dice, salt: number): void {
  const zs = [-20, -15, -10, -5, 0, 5, 10, 15, 20]
  const taper = (z: number): number => 1 - 0.22 * (z / 22) ** 2
  /** A point of the frame at `z`, `t` of the way from the port foot over the crown to starboard. */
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
      b.loft(rings, 6, { flat: true, paint: (i, k) => ({ c: mixc(DARK, ALLOY, 0.25 + 0.5 * unit01(hash2(zi * 31 + i, k, salt))), gloss: 0.3 }) })
      wrapSpans(b, rings, 6, 2)
    }
    if (zi < whole) span(0, 1, 14)
    else {
      // Stumps: each flank stands to its own height.
      span(0, d.f(0.14, 0.36), 4)
      span(1 - d.f(0.14, 0.36), 1, 4)
    }
  })
  // The keel beam along the crowns, dropping to the bed past the last whole frame.
  const lastZ = zs[whole - 1]
  const keel: V3[] = zs.slice(0, whole).map(z => add(onRib(z, 0.5), [0, 0.5, 0] as V3))
  keel.unshift(add(keel[0], [0, -0.4, -3.5] as V3))
  // It falls to one flank, so the nave stays open to drive out of.
  const fall = d.sign()
  keel.push([fall * d.f(0.5, 1.5), 6.5, lastZ + 5], [fall * d.f(4.5, 6.5), 0.4, lastZ + 10.5])
  beam(b, keel, () => 0.95, 0.75, [1, 0, 0], t => ({ c: mixc(PLATE, DARK, t), gloss: 0.35 }))
  // Stringers along each flank, and a lit conduit under the keel.
  for (const t of [0.24, 0.76]) {
    beam(b, zs.slice(0, whole).map(z => onRib(z, t)), () => 0.5, 0.35, [0, 1, 0], () => ({ c: DARK, gloss: 0.3 }), 2)
  }
  beam(b, zs.slice(0, whole).map(z => add(onRib(z, 0.5), [0, -0.75, 0] as V3)), () => 0.28, 0.14, [1, 0, 0], () => ({ c: CYAN, glow: 0.75 }), 0)
  // Plating still hanging between the first frames on one flank.
  const t0 = sideOfPlates ? 0.7 : 0.05, t1 = sideOfPlates ? 0.95 : 0.3
  const sheet = zs.slice(0, d.i(3, 4)).map((z): Ring => {
    const lo = onRib(z, t0), hi = onRib(z, t1)
    const chord = mul(sub(hi, lo), 0.5)
    const o = add(lerp3(lo, hi, 0.5), mul(unit([lo[0] + hi[0], 0, 0]), 0.9))
    // `chord x (z x chord)` is +Z: the sheet's skin advances along the nave.
    const thin = mul(unit(cross([0, 0, 1], chord)), 0.22)
    return { o, u: chord, v: thin, r: Math.SQRT2, c: PLATE, gloss: 0.5 }
  })
  b.loft(sheet, 4, { flat: true, turn: Math.PI / 4, paint: (i, k) => (k % 2 ? plating(i, k, salt + 9) : { c: mixc(LIVERY, PLATE, 0.5), gloss: 0.4 }) })
  wrapSpans(b, sheet, 4, 1, Math.PI / 4)
}

const SUNKEN_BUILDERS: readonly ((b: SolidBuilder, d: Dice, salt: number) => void)[] = [starship, ringGate, beacon, ribs]

/** The structure at `site`, in local metres before its scale. The same seed gives the same wreck. */
export function buildSunkenShape(site: Pick<SunkenSite, 'kind' | 'seed'>): SolidMesh {
  const k = Math.max(0, Math.min(SUNKEN_KIND_COUNT - 1, site.kind | 0))
  const b = new SolidBuilder()
  SUNKEN_BUILDERS[k](b, dice(hash2(k, 101, site.seed >>> 0)), site.seed >>> 0)
  return b.build()
}

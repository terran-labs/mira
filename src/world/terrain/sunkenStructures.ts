/**
 * Sunken structures on the beds of ocean worlds: where they lie and what they are, as plain
 * data. No Three.js, DOM or Rapier imports, so placement and shapes are the same in a
 * headless test, a worker and the game; SunkenStructureSystem.ts only wraps the result.
 *
 *   0 Starship hull   lost-fleet fuselage sheared in two; the rear half is an open drive-through tunnel
 *   1 Ring gate       ancient alien monolith gate tuned to the biome, giving a gentle current boost
 *   2 Beacon tower    lost-fleet abyssal signal tower on a braced plinth with Fresnel lamp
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
import { hasMarineEcosystem } from './worldTraits'
import { nearCavern } from './caves/cavernLayout'
import { madeGround } from './madeGround'
import { MONUMENT_ACCENT_HEX } from './monumentShapes'
import { hash2, rng, smoothstep, subSeed } from './noise'
import { paletteFor } from './palettes'
import {
  SolidBuilder, add, cross, dice, frameFor, lathe, lerp3, mixc, mul, pathRings, rgb, ringPoints, sub, unit,
  type LathePoint, type Paint, type RGB, type Ring, type SolidMesh, type V3,
} from './reefShapes'
import { HeightSampler } from './sampler'
import { starshipFairing, starshipFoil, starshipHull } from './starshipSkin'
import { hasMarsOceans } from './settings'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'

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
/** Water kept over the top of every structure, metres. None breaks the surface (#228). */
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
  /** World biome `terrain.look` (0..8), used to style ancient alien gates. */
  look: number
  /** Footprint radius, metres, scale applied. */
  radius: number
  scale: number
  /** Per-site seed: it shapes the design. */
  seed: number
}

const unit01 = (bits: number): number => (bits >>> 0) / 4294967296
const TAU = Math.PI * 2
const FOOTPRINT_X = Float64Array.from({ length: 12 }, (_, k) => Math.cos((k / (k < 8 ? 8 : 4)) * TAU) * (k < 8 ? 1 : 0.5))
const FOOTPRINT_Z = Float64Array.from({ length: 12 }, (_, k) => Math.sin((k / (k < 8 ? 8 : 4)) * TAU) * (k < 8 ? 1 : 0.5))
const STARSHIP_REAR_R_REV = [5.0, 5.4, 5.9, 6.2, 6.3, 6.3] as const

const layouts = new WeakMap<TerrainData, Map<number, SunkenSite[]>>()
const ringGatesByLayout = new WeakMap<readonly SunkenSite[], { gates: SunkenSite[]; maxY: number }>()

/** Whether the bed under a wreck is near enough level, and far enough down. */
function liesLevel(bed: HeightSampler, sea: number, x: number, z: number, y: number, radius: number): boolean {
  for (let k = 0; k < 12; k++) {
    const h = bed.heightAt(x + FOOTPRINT_X[k] * radius, z + FOOTPRINT_Z[k] * radius)
    if (Math.abs(h - y) >= 2.5 + radius * 0.05 || sea - h < SUNKEN_HEADROOM) return false
  }
  return true
}

/**
 * Where this world's sunken structures lie for a sea level: deterministic, fleet wrecks and
 * alien gates spread a fifth of the world apart, every one whole under the sea with
 * `SUNKEN_HEADROOM` of water over its top. One of each design appears before any repeats. Dry
 * worlds get none.
 */
export function buildSunkenLayout(data: TerrainData, sea: number): readonly SunkenSite[] {
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings, sea, seaKind: 1 }), 'geology:sunken-structures')) return []
  if (data.settings.dry > 0 || hasMarsOceans(data.settings) || !hasMarineEcosystem(data) || !Number.isFinite(sea)) return []
  let bySea = layouts.get(data)
  if (!bySea) layouts.set(data, (bySea = new Map()))
  const cached = bySea.get(sea)
  if (cached) return cached

  if (data.made) {
    // Chosen on the world as it was made (madeGround.ts): one whose bed was shaped since stays while it still lies whole under the sea.
    const now = new HeightSampler(data), made = madeGround(now)
    const kept = buildSunkenLayout(data.made, sea).flatMap(w => {
      const y = w.y + now.heightAt(w.x, w.z) - made.heightAt(w.x, w.z)
      if (sea - y < SUNKEN_KIND_HEIGHT[w.kind] * w.scale + SUNKEN_HEADROOM || !liesLevel(now, sea, w.x, w.z, y, w.radius)) return []
      return [y === w.y ? w : { ...w, y }]
    })
    bySea.set(sea, kept)
    return kept
  }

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
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const x = wrapCoord(-half + ((gx + next()) / grid) * size, size)
      const z = wrapCoord(-half + ((gz + next()) / grid) * size, size)
      const tie = next()
      const y = s.heightAt(x, z)
      const depth = sea - y
      const ny = s.normalAt(x, z, n).y
      if (depth >= 12 && ny >= 0.9) deep.push({ x, y, z, depth, ny, tie })
    }
  }

  const clearOfMonument = (x: number, z: number, radius: number): boolean => {
    const m = data.monument
    if (!m) return true
    const dx = wrapDelta(x, m.x, size), dz = wrapDelta(z, m.z, size), lim = m.radius + radius + 24
    return dx * dx + dz * dz >= lim * lim
  }
  const clearOfSpawns = (x: number, z: number, minPad0: number, minOther: number): boolean => {
    const spawns = data.layout.spawns
    const lim0Sq = minPad0 * minPad0, limOSq = minOther * minOther
    for (let i = 0; i < spawns.length; i++) {
      const sp = spawns[i]
      const dx = wrapDelta(x, sp.x, size), dz = wrapDelta(z, sp.z, size)
      if (dx * dx + dz * dz < (i === 0 ? lim0Sq : limOSq)) return false
    }
    return true
  }
  const spacing = size * 0.18
  const spacingSq = spacing * spacing
  const sites: SunkenSite[] = []

  for (let slot = 0; slot < want; slot++) {
    const kind = order[slot % order.length]
    const wish = 0.9 + 0.25 * unit01(hash2(slot, 3, seed))
    let best: SunkenSite | null = null
    let bestScore = -Infinity
    for (let ci = 0; ci < deep.length; ci++) {
      const c = deep[ci]
      const scale = Math.min(wish, (c.depth - SUNKEN_HEADROOM) / SUNKEN_KIND_HEIGHT[kind])
      if (scale < 0.7) continue
      // Shallower beds catch more daylight; deep ones still invite exploration by glow beams.
      const light = 1 - Math.min(1, Math.max(0, (c.depth - 22) / 36))
      const score = scale * 2 + light * 3 + c.tie * 0.8
      if (score <= bestScore) continue
      let tooClose = false
      for (let si = 0; si < sites.length; si++) {
        const dx = wrapDelta(c.x, sites[si].x, size), dz = wrapDelta(c.z, sites[si].z, size)
        if (dx * dx + dz * dz < spacingSq) { tooClose = true; break }
      }
      if (tooClose) continue
      const radius = SUNKEN_KIND_RADIUS[kind] * scale
      if (!clearOfMonument(c.x, c.z, radius)) continue
      // Never over or in a cave's lane (#705): the wreck's footprint plus room to swim round it.
      if (nearCavern(data, c.x, c.z, radius + 16)) continue
      if (!clearOfSpawns(c.x, c.z, radius + 35, radius + 30)) continue
      if (!liesLevel(s, sea, c.x, c.z, c.y, radius)) continue
      const turn = unit01(hash2(slot, 5, seed)) * TAU
      bestScore = score
      best = {
        x: c.x, y: c.y, z: c.z,
        dirX: Math.sin(turn), dirZ: Math.cos(turn),
        kind, look, radius, scale,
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

/** Convex wall panels keep the cargo bay open to vehicles. */
function wrapPipe(b: SolidBuilder, outer: readonly Ring[], wall: number, panels = 8): void {
  for (let i = 0; i < outer.length - 1; i++) {
    for (let k = 0; k < panels; k++) {
      const a0 = (k / panels) * TAU, a1 = ((k + 1) / panels) * TAU
      const pts: V3[] = []
      for (const g of [outer[i], outer[i + 1]]) for (const a of [a0, a1]) pts.push(pointOn(g, a, g.r), pointOn(g, a, g.r - wall))
      if (clearOfBed(pts)) b.hull(pts)
    }
  }
}

/**
 * A chamfered octagonal structural beam along a path: `hu` half its width along `ref`, `hv` half
 * its thickness. Machined bevels catch highlights cleanly without raw low-poly 4-sided slabs (#751),
 * while keeping identical 4-corner Rapier collision hulls (`wrapSpans`).
 */
/** Superellipse radius multiplier (p = 8) producing crisp machined corner bevels on [-1, 1]^2. */
const chamferBoxRadial = (a: number): number =>
  (Math.abs(Math.cos(a)) ** 8 + Math.abs(Math.sin(a)) ** 8) ** -0.125

function beam(
  b: SolidBuilder,
  pts: readonly V3[],
  hu: (t: number) => number,
  hv: number,
  ref: V3,
  paint: (t: number, i: number) => { c: RGB; glow?: number; gloss?: number },
  wrapStep = 1,
): Ring[] {
  const rings = pathRings(pts, (t, i) => ({ r: hu(t) * Math.SQRT2, ...paint(t, i) }), 1, ref).map((g, i) => {
    const t = pts.length > 1 ? i / (pts.length - 1) : 0
    return { ...g, v: mul(g.v, hv / Math.max(1e-3, hu(t))) }
  })
  // Smooth 12-point superellipse cross-section: flat top/sides with crisp 8% machined corner bevels,
  // avoiding faceted 4-sided box-slabs while matching the exact [-hu, +hu] x [-hv, +hv] envelope.
  const bevelRings = rings.map(g => ({ ...g, r: g.r / Math.SQRT2 }))
  b.loft(bevelRings, 12, { turn: Math.PI / 12, radial: chamferBoxRadial })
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
function starship(b: SolidBuilder, d: Dice, salt: number, near: boolean): void {
  const spec = starshipSpec(d)
  const nose: V3 = [0, -3.2, 31], breakAt: V3 = [spec.breakX, 2.6, 1.5]
  const bowT = [0, 0.05, 0.13, 0.26, 0.42, 0.62, 0.82, 1]
  const bowR = [0.7, 2.3, 3.7, 5.0, 5.8, 6.2, 6.3, 6.3]
  const bowAxis = unit(sub(breakAt, nose))
  const bow = pathRings(bowT.map(t => lerp3(nose, breakAt, t)), (_, i) => ({ r: bowR[i], c: PLATE }), 1, [0, 1, 0])
  const lean = (g: Ring, k: number): Ring => ({ ...g, v: add(g.v, mul(bowAxis, k)) })
  bow[7] = lean(bow[7], spec.shear)
  starshipHull(b, bow, bowAxis, true, salt, near)

  const rear = pathRings(spec.rearPts, (_, i) => ({ r: STARSHIP_REAR_R_REV[i], c: PLATE }), 1, [0, 1, 0])
  rear[5] = lean(rear[5], -spec.shear)
  const fore = mul(spec.along, -1)
  starshipHull(b, rear, fore, false, salt + 1, near)
  if (near) {
    wrapSpans(b, bow, 8, 1, 0, 0, 5)
    wrapPipe(b, bow.slice(5), 0.8)
    wrapPipe(b, rear, 0.8)
  }

  const foil = (pts: readonly V3[], halfWidth: (t: number) => number, depth: number, torn = false): void => {
    const rings = pathRings(pts, t => ({ r: halfWidth(t) * Math.SQRT2, c: PLATE }), 1, spec.along).map((g, i) => ({
      ...g, v: mul(g.v, depth / halfWidth(i / (pts.length - 1))),
    }))
    starshipFoil(b, rings, depth, torn, near)
    if (near) wrapSpans(b, rings, 4, 1, Math.PI / 4)
  }
  const mid = add(spec.from, mul(spec.along, 15)), right = unit(cross(spec.along, [0, 1, 0]))
  foil([add(mid, [0, 7.5, 0]), add(add(mid, [0, 9.7, 0]), mul(spec.along, 2.5)), add(add(mid, [0, 11.4, 0]), mul(spec.along, 5.5))],
    t => 2.5 - 1.4 * t, 0.35)
  const pod = (at: V3, axis: V3, lit: number): void => {
    const f = frameFor(axis, [0, 1, 0])
    const wrapProfile: LathePoint[] = [
      { r: 1.75, y: 0, c: DARK },
      { r: 1.9, y: 7.5, c: CERAMIC },
      { r: 1.45, y: 9.6, c: LIVERY },
      { r: 0.35, y: 11.6, c: LIVERY },
    ]
    if (near) {
      const wrap = lathe(wrapProfile, at, f.u, f.v)
      b.hull([...ringPoints(wrap[0], 8), ...ringPoints(wrap[1], 8), ...ringPoints(wrap[2], 6), wrap[3].o])
    }
    // The nozzle rolls out of a recessed throat. A short coupling blends into the wing tip.
    const coat = mixc(CERAMIC, PLATE, 0.43)
    const oxide = mixc(LIVERY, PLATE, 0.77)
    const profile: LathePoint[] = [
      { r: 0.56, y: 1.6, c: AMBER, glow: lit, gloss: 0.28 },
      { r: 1.05, y: 1.25, c: SCORCH, gloss: 0.46 },
      { r: 1.48, y: 0.26, c: DARK, gloss: 0.54 },
      { r: 1.66, y: 0, c: ALLOY, gloss: 0.67 },
      { r: 1.78, y: 0.18, c: PLATE, gloss: 0.57 },
      { r: 1.88, y: 0.80, c: coat, gloss: 0.51 },
      { r: 1.90, y: 4.8, c: coat, gloss: 0.60 },
      ...(near ? [
        { r: 1.87, y: 4.95, c: PLATE, gloss: 0.52 },
        { r: 1.90, y: 5.11, c: ALLOY, gloss: 0.63 },
      ] : []),
      { r: 1.90, y: 7.5, c: coat, gloss: 0.59 },
      { r: 1.73, y: 8.6, c: coat, gloss: 0.51 },
      { r: 1.45, y: 9.6, c: oxide, gloss: 0.45 },
      { r: 0.93, y: 10.8, c: oxide, gloss: 0.43 },
      { r: 0.35, y: 11.6, c: mixc(DARK, oxide, 0.6), gloss: 0.51 },
    ]
    b.loft(lathe(profile, at, f.u, f.v), near ? 24 : 14, {
      creases: [3],
      paint: (i, k) => {
        const p = profile[i]
        const weather = 0.06 + 0.24 * (hash2(i, k, salt) >>> 0) / 4294967296
        return p.glow ? undefined : { c: mixc(p.c, DARK, weather), gloss: p.gloss! - weather * 0.24 }
      },
    })
  }
  const wingRoot = add(mid, mul(right, 5.6 * spec.side))
  const wingTip = add(add(mid, mul(right, 15 * spec.side)), [0, 1.8, 0] as V3)
  foil([wingRoot, lerp3(wingRoot, wingTip, 0.5), wingTip], t => 4.4 - 2.2 * t, 0.4)
  pod(add(add(wingTip, mul(spec.along, 5)), [0, -0.3, 0] as V3), fore, 0.65)
  const stubRoot = add(mid, mul(right, -5.6 * spec.side))
  foil([stubRoot, add(stubRoot, add(mul(right, -3.4 * spec.side), [0, -0.8, 0] as V3))], t => 4.2 - 1.2 * t, 0.4, true)
  const fallen = add(mid, add(mul(right, -19 * spec.side), [0, 0.9, d.f(-6, 6)] as V3))
  pod(fallen, unit([Math.sin(spec.yaw + 0.9 * spec.side), 0.12, -Math.cos(spec.yaw + 0.9 * spec.side)]), 0.12)
  // The mounts are visual skins. Their inner ends sit in the original hull or wing
  // envelope, above the cargo ceiling and inside the existing collision wraps.
  starshipFairing(b, add(mid, mul(spec.along, 0.65)), [0, 1, 0], spec.along, [
    [5.76, 3.00, 0.73],
    [6.42, 2.88, 0.69],
    [7.20, 1.82, 0.40],
    [8.12, 0.97, 0.10],
  ], near)
  const wingAxis = unit(sub(wingTip, wingRoot))
  starshipFairing(b, wingRoot, wingAxis, spec.along, [
    [0, 4.04, 0.76],
    [0.86, 3.94, 0.71],
    [1.50, 3.36, 0.49],
    [2.44, 2.45, 0.19],
  ], near)
  starshipFairing(b, wingTip, mul(wingAxis, -1), spec.along, [
    [0, 1.97, 0.48],
    [1.46, 2.34, 0.45],
    [2.04, 2.12, 0.33],
    [2.90, 1.55, 0.10],
  ], near)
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
 * `MONUMENT_ACCENT_HEX[look]`): smooth carved dark basalt stone, machined bevel collar ribs,
 * polished obsidian spines, and a continuous biome-accent inlay conduit tracing the open central
 * bore. A fractured shard lies beside it on the bed (#751 smooth 24-sided cross section).
 */
function ringGate(b: SolidBuilder, d: Dice, salt: number, ctx: ShapeContext): void {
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

  // Build crisp beveled collar ribs along the arc instead of abrupt single-ring lumps.
  const buildArcWithCollars = (
    c: V3, ax1: V3, ax2: V3, a0: number, a1: number, steps: number, ribEvery: number,
  ): { rings: Ring[]; creases: number[]; isRib: boolean[] } => {
    const normal = unit(cross(ax1, ax2))
    const rings: Ring[] = []
    const creases: number[] = []
    const isRib: boolean[] = []
    const pushAt = (a: number, r: number, col: RGB, gloss: number, rib: boolean, glow = 0): void => {
      const out = add(mul(ax1, Math.cos(a)), mul(ax2, Math.sin(a)))
      rings.push({ o: add(c, mul(out, R)), u: out, v: mul(normal, -1), r, c: col, gloss, glow })
      isRib.push(rib)
    }
    const span = a1 - a0
    for (let i = 0; i <= steps; i++) {
      const a = a0 + span * (i / steps)
      const interiorRib = i > 1 && i < steps - 1 && i % ribEvery === 0
      if (interiorRib) {
        const da = (span / steps) * 0.22
        pushAt(a - da * 1.4, 1.88, stone, 0.26, false)
        creases.push(rings.length)
        pushAt(a - da * 0.6, 2.12, mixc(stone, pale, 0.15), 0.38, true)
        pushAt(a + da * 0.6, 2.12, mixc(stone, pale, 0.15), 0.38, true)
        creases.push(rings.length - 1)
        pushAt(a + da * 1.4, 1.88, stone, 0.26, false)
      } else {
        pushAt(a, 1.88, stone, 0.26, false)
      }
    }
    return { rings, creases, isRib }
  }

  const SEG = 24
  const skin = (glowScale: number, isRib: readonly boolean[]) => (i: number, k: number): Paint => {
    // On arcRings: u = radially outward, v = -normal. k = 12 faces radially inward (-u, bore);
    // k = 0 faces radially outward (+u); k = 6, 18 face axially along +-normal.
    const weather = 0.04 + 0.12 * unit01(hash2(i, k, salt))
    if (k === 12) return { c: inlay, glow: 0.95 * glowScale, gloss: 0.58 }
    if (k === 11 || k === 13) return { c: obsidian, gloss: 0.9 }
    if (k === 0 || k === 6 || k === 18) return { c: mixc(obsidian, stone, weather * 0.6), gloss: 0.85 }
    if (isRib[i]) return { c: mixc(stone, pale, 0.16 - weather * 0.3), gloss: 0.38 }
    return { c: mixc(stone, pale, 0.07 - weather * 0.25), gloss: 0.26 + weather * 0.12 }
  }

  const mainArc = buildArcWithCollars(centre, e1, e2, gapAt + gap / 2, gapAt - gap / 2 + TAU, 64, 8)
  const main = mainArc.rings
  main[0] = { ...main[0], r: 1.45, c: obsidian, gloss: 0.6 }
  main[main.length - 1] = { ...main[main.length - 1], r: 1.45, c: inlay, glow: 1.0, gloss: 0.7 }
  b.loft(main, SEG, { creases: mainArc.creases, paint: skin(1, mainArc.isRib) })
  // Preserve exact original 56-step collision wrap envelope around the main arc.
  const mainWrap = arcRings(centre, e1, e2, R, gapAt + gap / 2, gapAt - gap / 2 + TAU, 56, i => ({
    r: i % 8 === 0 ? 2.18 : 1.88,
    c: stone,
  }))
  wrapSpans(b, mainWrap, 8, 2, 0)

  // Fallen fractured alien arc resting on the bed beside the gap.
  const fx = Math.cos(gapAt) > 0 ? 1 : -1
  const lieC: V3 = [fx * d.f(4.5, 7.2), 0.7, d.f(-6, -3)]
  const turn = Math.atan2(lieC[2], lieC[0]) + d.f(-0.45, 0.1)
  const g1: V3 = [Math.cos(turn), 0.05, Math.sin(turn)], g2: V3 = unit([-Math.sin(turn), 0, Math.cos(turn)])
  const pieceArc = buildArcWithCollars(lieC, unit(g1), g2, 0.2, 0.2 + gap * 0.8, 16, 4)
  const piece = pieceArc.rings
  piece[0] = { ...piece[0], r: 1.45, c: obsidian }
  piece[piece.length - 1] = { ...piece[piece.length - 1], r: 1.45, c: obsidian }
  b.loft(piece, SEG, { creases: pieceArc.creases, paint: skin(0.32, pieceArc.isRib) })
  const pieceWrap = arcRings(lieC, unit(g1), g2, R, 0.2, 0.2 + gap * 0.8, 10, i => ({
    r: i % 4 === 0 ? 2.15 : 1.85,
    c: stone,
  }))
  wrapSpans(b, pieceWrap, 8, 2, 0)

  // Chamfered obsidian-inlaid monolith footings where the arch meets the bed.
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
 * 2 Beacon tower (Lost Fleet). Stepped braced plinth with 4 chamfered buttress ribs, smooth
 * weathered ceramic & vermilion tower shaft with crisp livery seams, 6-post lantern gallery
 * (1 broken), fluted Fresnel optic lamp, smooth curved dome, and toppled parabolic reflector dish (#751).
 */
function beacon(b: SolidBuilder, d: Dice, salt: number, _ctx: ShapeContext): void {
  const steps: LathePoint[] = [
    { r: 10.0, y: -4.0, c: DARK, gloss: 0.25 },
    { r: 10.0, y: 0.72, c: PLATE, gloss: 0.32 },
    { r: 9.75, y: 0.9, c: ALLOY, gloss: 0.42 },
    { r: 8.25, y: 0.9, c: PLATE, gloss: 0.30 },
    { r: 8.2, y: 1.62, c: ALLOY, gloss: 0.38 },
    { r: 7.95, y: 1.8, c: CERAMIC, gloss: 0.45 },
    { r: 6.45, y: 1.8, c: PLATE, gloss: 0.32 },
    { r: 6.4, y: 2.52, c: CERAMIC, gloss: 0.44 },
    { r: 6.15, y: 2.7, c: ALLOY, gloss: 0.48 },
    { r: 3.3, y: 2.7, c: DARK, gloss: 0.35 },
  ]
  const plinth = lathe(steps)
  // Smooth 24-segment stepped circular plinth with crisp beveled treads (zero flat-shaded low-poly slabs).
  b.loft(plinth, 24, {
    creases: [1, 2, 3, 4, 5, 6, 7, 8],
    paint: (i, k) => {
      const p = steps[i]
      const weather = 0.08 + 0.18 * unit01(hash2(i, k, salt))
      return { c: mixc(p.c, DARK, weather), gloss: (p.gloss ?? 0.35) - weather * 0.18 }
    },
  })
  // Preserve exact original 3-step octagonal collision wraps.
  const plinthWrap = lathe([
    { r: 10, y: -4, c: DARK }, { r: 10, y: 0.9, c: PLATE },
    { r: 8.2, y: 0.9, c: PLATE }, { r: 8.2, y: 1.8, c: ALLOY },
    { r: 6.4, y: 1.8, c: PLATE }, { r: 6.4, y: 2.7, c: CERAMIC },
  ])
  for (let i = 0; i < 6; i += 2) b.hull([...ringPoints(plinthWrap[i], 8, 1, Math.PI / 8), ...ringPoints(plinthWrap[i + 1], 8, 1, Math.PI / 8)])

  const leanTo = d.f(0, TAU)
  const lean = d.f(0.15, 0.25)
  const axis = unit([Math.cos(leanTo) * Math.sin(lean), Math.cos(lean), Math.sin(leanTo) * Math.sin(lean)])
  const f = frameFor(axis, [0, 0, 1])
  const foot: V3 = [0, 2.2, 0]
  const up = (y: number): V3 => add(foot, mul(axis, y))

  // Four diagonal chamfered structural buttress ribs bracing the tower shaft squarely into the plinth.
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU + Math.PI / 4
    const radOut = add(mul(f.u, Math.cos(a)), mul(f.v, Math.sin(a)))
    const pLow = add(up(-0.7), mul(radOut, 6.2))
    const pHigh = add(up(5.6), mul(radOut, 1.85))
    beam(b, [pLow, pHigh], () => 0.48, 0.48, radOut, t => ({ c: t > 0.65 ? LIVERY : DARK, gloss: 0.45 }))
  }

  const coat = mixc(CERAMIC, PLATE, 0.28)
  const oxide = mixc(LIVERY, PLATE, 0.45)
  const shaft: LathePoint[] = [
    { r: 3.05, y: 0.0, c: DARK, gloss: 0.35 },
    { r: 2.78, y: 0.95, c: PLATE, gloss: 0.42 },
    { r: 2.74, y: 1.05, c: coat, gloss: 0.50 },
    { r: 2.53, y: 6.12, c: ALLOY, gloss: 0.56 },
    // Crisp machined panel groove + livery band (avoids 0.7 m blurred vertex-color gradient).
    { r: 2.49, y: 6.20, c: DARK, gloss: 0.40 },
    { r: 2.56, y: 6.28, c: oxide, gloss: 0.48 },
    { r: 2.55, y: 6.96, c: oxide, gloss: 0.48 },
    { r: 2.49, y: 7.04, c: TRIM, gloss: 0.52 },
    { r: 2.47, y: 7.56, c: TRIM, gloss: 0.52 },
    { r: 2.42, y: 7.64, c: DARK, gloss: 0.40 },
    { r: 2.41, y: 7.72, c: coat, gloss: 0.55 },
    { r: 2.22, y: 12.95, c: coat, gloss: 0.52 },
    { r: 3.72, y: 13.42, c: DARK, gloss: 0.35 },
    { r: 3.90, y: 13.56, c: PLATE, gloss: 0.42 },
    { r: 3.90, y: 14.04, c: oxide, gloss: 0.46 },
    { r: 3.78, y: 14.12, c: ALLOY, gloss: 0.55 },
    { r: 1.20, y: 14.12, c: DARK, gloss: 0.38 },
  ]
  const tower = lathe(shaft, foot, f.u, f.v)
  b.loft(tower, 28, {
    creases: [1, 4, 5, 7, 9, 11, 13, 14, 15],
    paint: (i, k) => {
      const p = shaft[i]
      const weather = 0.05 + 0.18 * unit01(hash2(i * 19, k, salt))
      return { c: mixc(p.c, DARK, weather), gloss: (p.gloss ?? 0.45) - weather * 0.2 }
    },
  })
  const towerWrap = lathe([
    { r: 3.05, y: 0, c: DARK }, { r: 2.75, y: 1.0, c: CERAMIC }, { r: 2.52, y: 6.2, c: ALLOY },
    { r: 2.40, y: 8.2, c: CERAMIC }, { r: 2.22, y: 13.0, c: CERAMIC },
    { r: 3.9, y: 13.5, c: DARK }, { r: 3.9, y: 14.1, c: LIVERY },
  ], foot, f.u, f.v)
  wrapSpans(b, towerWrap, 8, 1, 0, 0, 5)
  b.hull([...ringPoints(towerWrap[5], 8), ...ringPoints(towerWrap[6], 8)])

  // Smooth multi-ring Fresnel beacon optic (24 segments, concentric lens bands instead of a blocky ball).
  const lensPts: LathePoint[] = [
    { r: 0.55, y: 14.05, c: DARK, gloss: 0.45 },
    { r: 1.15, y: 14.32, c: AMBER, glow: 0.72, gloss: 0.75 },
    { r: 1.56, y: 14.78, c: AMBER, glow: 0.92, gloss: 0.82 },
    { r: 1.66, y: 15.05, c: TRIM, glow: 1.0, gloss: 0.88 },
    { r: 1.78, y: 15.42, c: AMBER, glow: 1.0, gloss: 0.90 },
    { r: 1.82, y: 15.70, c: TRIM, glow: 1.0, gloss: 0.92 },
    { r: 1.78, y: 15.98, c: AMBER, glow: 1.0, gloss: 0.90 },
    { r: 1.66, y: 16.35, c: TRIM, glow: 1.0, gloss: 0.88 },
    { r: 1.54, y: 16.62, c: AMBER, glow: 0.92, gloss: 0.82 },
    { r: 1.10, y: 17.05, c: AMBER, glow: 0.72, gloss: 0.75 },
    { r: 0.50, y: 17.30, c: DARK, gloss: 0.45 },
  ]
  b.loft(lathe(lensPts, foot, f.u, f.v), 24, { creases: [1, 9] })

  const missing = d.i(0, 5)
  for (let k = 0; k < 6; k++) {
    if (k === missing) continue
    const a = (k / 6) * TAU, out = add(mul(f.u, Math.cos(a) * 3.3), mul(f.v, Math.sin(a) * 3.3))
    beam(b, [add(up(14.0), out), add(up(17.5), out)], () => 0.24, 0.24, f.u, () => ({ c: DARK, gloss: 0.5 }), 0)
  }

  // Smooth curved lantern cupola (28 segments, hemispherical profile instead of 3-ring cone).
  const domePts: LathePoint[] = [
    { r: 3.68, y: 17.30, c: DARK, gloss: 0.35 },
    { r: 3.82, y: 17.48, c: oxide, gloss: 0.46 },
    { r: 3.80, y: 17.72, c: oxide, gloss: 0.48 },
    { r: 3.55, y: 18.22, c: coat, gloss: 0.58 },
    { r: 3.08, y: 18.82, c: coat, gloss: 0.62 },
    { r: 2.38, y: 19.35, c: ALLOY, gloss: 0.62 },
    { r: 1.48, y: 19.72, c: ALLOY, gloss: 0.60 },
    { r: 0.62, y: 19.98, c: PLATE, gloss: 0.52 },
    { r: 0.30, y: 20.10, c: DARK, gloss: 0.45 },
    { r: 0.20, y: 21.80, c: ALLOY, gloss: 0.55 },
    { r: 0.16, y: 22.80, c: AMBER, glow: 0.78, gloss: 0.70 },
  ]
  const dome = lathe(domePts, foot, f.u, f.v)
  b.loft(dome, 28, {
    creases: [1, 2, 8],
    paint: (i, k) => {
      const p = domePts[i]
      if (p.glow) return undefined
      const weather = 0.05 + 0.16 * unit01(hash2(i * 23, k, salt + 3))
      return { c: mixc(p.c, DARK, weather), gloss: (p.gloss ?? 0.5) - weather * 0.2 }
    },
  })
  b.hull([...ringPoints(towerWrap[6], 8, 0.9), ...ringPoints(dome[2], 8), ...ringPoints(dome[6], 6), dome[10].o])

  // Toppled comms dish against the plinth: smooth 28-segment parabolic reflector with feed hub.
  const at = leanTo + Math.PI + d.f(-0.6, 0.6)
  const dishAxis = unit([Math.cos(at) * 0.8, 0.55, Math.sin(at) * 0.8])
  const df = frameFor(dishAxis, [0, 1, 0])
  const dishOrigin: V3 = [Math.cos(at) * 10.5, 2.4, Math.sin(at) * 10.5]
  const dishPts: LathePoint[] = [
    { r: 0.72, y: 0.00, c: DARK, gloss: 0.40 },
    { r: 1.95, y: 0.32, c: PLATE, gloss: 0.42 },
    { r: 3.30, y: 0.92, c: PLATE, gloss: 0.45 },
    { r: 4.25, y: 1.65, c: coat, gloss: 0.55 },
    { r: 4.58, y: 2.04, c: oxide, gloss: 0.48 },
    { r: 4.65, y: 2.20, c: oxide, gloss: 0.48 },
    { r: 4.44, y: 2.26, c: ALLOY, gloss: 0.75 },
    { r: 3.95, y: 1.82, c: coat, gloss: 0.78 },
    { r: 3.10, y: 1.22, c: coat, gloss: 0.80 },
    { r: 1.90, y: 0.76, c: ALLOY, gloss: 0.75 },
    { r: 0.72, y: 0.52, c: DARK, gloss: 0.58 },
    { r: 0.28, y: 0.62, c: PLATE, gloss: 0.55 },
    { r: 0.16, y: 1.85, c: ALLOY, gloss: 0.65 },
  ]
  const dish = lathe(dishPts, dishOrigin, df.u, df.v)
  b.loft(dish, 28, {
    creases: [4, 5, 6, 10],
    paint: (i, k) => {
      const p = dishPts[i]
      const weather = 0.04 + 0.15 * unit01(hash2(i * 17, k, salt + 7))
      return { c: mixc(p.c, DARK, weather), gloss: (p.gloss ?? 0.55) - weather * 0.18 }
    },
  })
  b.hull([...ringPoints(dish[0], 6), ...ringPoints(dish[4], 10), ...ringPoints(dish[6], 10)])
}

/**
 * 3 Hull ribs (Lost Fleet sister ship). Nine smooth curved structural hull frames under a
 * chamfered keel girder, a nave 15 m wide to drive down, with curved lost-fleet ceramic-and-oxide
 * hull plating clinging to one flank and a lit cyan emergency keel conduit overhead (#751).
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
  const coat = mixc(CERAMIC, PLATE, 0.36)
  const oxide = mixc(LIVERY, PLATE, 0.52)

  zs.forEach((z, zi) => {
    const span = (t0: number, t1: number, count: number, wrapCount: number): void => {
      const pts: V3[] = []
      for (let i = 0; i <= count; i++) pts.push(onRib(z, t0 + (t1 - t0) * (i / count)))
      const rings = pathRings(pts, t => ({
        r: 0.85 - 0.25 * Math.sin((t0 + (t1 - t0) * t) * Math.PI),
        c: PLATE,
      }), 0.62, [0, 0, 1])
      // Smooth 16-sided flanged structural arch frame (replacing 6-sided flat: true low-poly beams).
      b.loft(rings, 16, {
        radial: (a) => 1 + 0.08 * Math.cos(2 * a) - 0.05 * Math.cos(4 * a),
        paint: (i, k) => {
          const grain = unit01(hash2(zi * 31 + i, k, salt))
          const isFlange = k === 0 || k === 8
          const base = isFlange ? mixc(ALLOY, coat, 0.45) : mixc(DARK, ALLOY, 0.35 + 0.42 * grain)
          return { c: mixc(base, DARK, 0.08 + 0.14 * grain), gloss: isFlange ? 0.55 : 0.38 }
        },
      })
      // Keep original coarser collision span count so physics hulls match the prior envelope.
      const wrapPts: V3[] = []
      for (let i = 0; i <= wrapCount; i++) wrapPts.push(onRib(z, t0 + (t1 - t0) * (i / wrapCount)))
      const wrapRings = pathRings(wrapPts, t => ({ r: 0.85 - 0.25 * Math.sin((t0 + (t1 - t0) * t) * Math.PI), c: PLATE }), 0.62, [0, 0, 1])
      wrapSpans(b, wrapRings, 6, 2)
    }
    if (zi < whole) span(0, 1, 26, 14)
    else {
      span(0, d.f(0.14, 0.36), 8, 4)
      span(1 - d.f(0.14, 0.36), 1, 8, 4)
    }
  })

  const lastZ = zs[whole - 1]
  const keel: V3[] = zs.slice(0, whole).map(z => add(onRib(z, 0.5), [0, 0.5, 0] as V3))
  keel.unshift(add(keel[0], [0, -0.4, -3.5] as V3))
  const fall = d.sign()
  keel.push([fall * d.f(0.5, 1.5), 6.5, lastZ + 5], [fall * d.f(4.5, 6.5), 0.4, lastZ + 10.5])
  beam(b, keel, () => 0.95, 0.75, [1, 0, 0], t => ({ c: t < 0.7 ? mixc(coat, PLATE, t) : SCORCH, gloss: 0.42 }))
  for (const t of [0.24, 0.76]) {
    beam(b, zs.slice(0, whole).map(z => onRib(z, t)), () => 0.5, 0.35, [0, 1, 0], () => ({ c: DARK, gloss: 0.40 }), 2)
  }
  beam(b, zs.slice(0, whole).map(z => add(onRib(z, 0.5), [0, -0.75, 0] as V3)), () => 0.3, 0.14, [1, 0, 0], () => ({ c: CYAN, glow: 0.9 }), 0)

  // Continuous curved hull skin plating clinging to the outer flank (swept along the rib arc
  // with crisp machined bevel edges instead of a flat 4-sided slab or separated strips).
  const t0 = sideOfPlates ? 0.7 : 0.05, t1 = sideOfPlates ? 0.95 : 0.3
  const sheetZs = zs.slice(0, d.i(3, 4))
  const zMid = 0.5 * (sheetZs[0] + sheetZs[sheetZs.length - 1])
  const zHalf = Math.max(1.5, 0.5 * Math.abs(sheetZs[sheetZs.length - 1] - sheetZs[0]))
  const plateSteps = 14
  const plateRings: Ring[] = []
  for (let si = 0; si <= plateSteps; si++) {
    const u = t0 + (t1 - t0) * (si / plateSteps)
    const p = onRib(zMid, u)
    const pPrev = onRib(zMid, Math.max(t0, u - 0.01))
    const pNext = onRib(zMid, Math.min(t1, u + 0.01))
    const tang = unit(sub(pNext, pPrev))
    // Outward normal perpendicular to the rib tangent in the XY plane.
    const outRaw: V3 = [tang[1], -tang[0], 0]
    const outDir: V3 = outRaw[0] * p[0] + outRaw[1] * (p[1] + 2.5) >= 0 ? unit(outRaw) : unit([-outRaw[0], -outRaw[1], 0])
    const o = add(p, mul(outDir, 0.92))
    plateRings.push({ o, u: [0, 0, zHalf], v: mul(outDir, 0.22), r: 1, c: coat, gloss: 0.52 })
  }
  // Ensure consistent outward loft orientation regardless of which flank carries the plating.
  const firstTan = sub(plateRings[1].o, plateRings[0].o)
  if (cross(plateRings[0].u, plateRings[0].v)[0] * firstTan[0] + cross(plateRings[0].u, plateRings[0].v)[1] * firstTan[1] < 0) {
    plateRings.reverse()
  }
  b.loft(plateRings, 12, {
    turn: Math.PI / 12,
    radial: chamferBoxRadial,
    paint: (i, k) => {
      const weather = 0.06 + 0.16 * unit01(hash2(i * 13 + k, k, salt + 9))
      if (i >= 5 && i <= 8) return { c: mixc(oxide, DARK, weather), gloss: 0.48 - weather * 0.2 }
      if (i === 9) return { c: mixc(TRIM, DARK, weather * 0.9), gloss: 0.46 - weather * 0.2 }
      return { c: mixc(coat, DARK, weather), gloss: 0.54 - weather * 0.22 }
    },
  })
  // Preserve exact original single-sheet Rapier collision hulls.
  const sheetWrap = sheetZs.map((z): Ring => {
    const lo = onRib(z, t0), hi = onRib(z, t1)
    const chord = mul(sub(hi, lo), 0.5)
    const o = add(lerp3(lo, hi, 0.5), mul(unit([lo[0] + hi[0], 0, 0]), 0.9))
    const thin = mul(unit(cross([0, 0, 1], chord)), 0.22)
    return { o, u: chord, v: thin, r: Math.SQRT2, c: CERAMIC }
  })
  wrapSpans(b, sheetWrap, 4, 1, Math.PI / 4)
}

/**
 * 4 Sunken colonnade (Biome Ruin). Twin beveled dark-stone plinth rails flanking a wide open
 * avenue, smooth 24-segment classically fluted monolith columns, smooth sweeping arched lintels
 * with inlaid conduits, and a fallen fluted drum beside the colonnade (#751).
 */
function sunkenTemple(b: SolidBuilder, d: Dice, salt: number, ctx: ShapeContext): void {
  const pal = paletteFor(ctx.look)
  const stone = mixc(rgb(pal.darkRockA), rgb(0x181c22), 0.65)
  const trim = mixc(rgb(pal.rockLight), stone, 0.45)
  const inlay = rgb(MONUMENT_ACCENT_HEX[ctx.look] ?? 0x48e8d8)

  // Parallel chamfered plinth rails leaving |x| < 5 open down the central axis.
  for (const sx of [-1, 1] as const) {
    beam(b, [[sx * 7.5, -0.5, -14.5], [sx * 7.5, -0.5, 14.5]], () => 2.2, 1.5, [1, 0, 0], t => ({
      c: Math.abs(t - 0.5) < 0.08 ? trim : stone,
      gloss: 0.24,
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
        { r: 1.45, y: -1.6, c: stone, gloss: 0.22 },
        { r: 1.45, y: 0.72, c: stone, gloss: 0.24 },
        { r: 1.32, y: 0.96, c: trim, gloss: 0.30 },
        { r: 1.14, y: 1.24, c: trim, gloss: 0.30 },
        { r: 1.04, y: 1.50, c: stone, gloss: 0.26 },
        { r: 0.98, y: topH * 0.52, c: stone, gloss: 0.26 },
        { r: 0.92, y: topH - 0.72, c: trim, glow: 0.22, gloss: 0.36 },
        { r: 1.12, y: topH - 0.32, c: trim, glow: 0.32, gloss: 0.38 },
        { r: 1.32, y: topH, c: broken ? stone : inlay, glow: broken ? 0.15 : 0.72, gloss: 0.48 },
        { r: 1.28, y: topH + 0.32, c: trim, gloss: 0.38 },
        { r: 1.22, y: topH + 0.50, c: trim, gloss: 0.36 },
      ]
      const rings = lathe(profile, [sx * 7.5, 0, colZ[zi]])
      // 24 segments gives 4 smooth samples per classical flute instead of 2-seg sawteeth.
      b.loft(rings, 24, {
        creases: [1, 3, 8, 9],
        radial: (a, idx) => (idx >= 4 && idx <= 6 ? 1 + 0.065 * Math.cos(6 * a) : 1),
        paint: (i, k) => {
          const p = profile[i]
          if (p.glow && p.glow > 0.4) return undefined
          const weather = 0.04 + 0.14 * unit01(hash2(zi * 29 + i, k, salt))
          return { c: mixc(p.c, stone, weather * 0.5), glow: p.glow, gloss: (p.gloss ?? 0.26) - weather * 0.08 }
        },
      })
      b.hull([...ringPoints(rings[0], 8, 1.05), ...ringPoints(rings[5], 8, 1.05)])
      b.hull([...ringPoints(rings[5], 8, 1.05), ...ringPoints(rings[8], 8, 1.08), ...ringPoints(rings[10], 6, 1.05)])
    }

    // Overhead chamfered longitudinal architrave linking the row of columns.
    beam(b, [[sx * 7.5, 12.4, -11.8], [sx * 7.5, 12.4, 11.8]], () => 1.35, 0.72, [1, 0, 0], t => ({
      c: Math.abs(Math.sin(t * Math.PI * 3)) < 0.35 ? inlay : stone,
      glow: Math.abs(Math.sin(t * Math.PI * 3)) < 0.35 ? 0.65 : 0.08,
      gloss: 0.38,
    }))
  }

  // Two smooth sweeping overhead arched lintels (19 stations instead of 7 kinked planks),
  // keeping > 12 m headroom above the bed and identical collision span density.
  for (const az of [0, brokenColSide === 1 ? -10 : 10]) {
    const pts: V3[] = Array.from({ length: 19 }, (_, idx) => {
      const u = idx / 18
      const x = -7.5 + 15.0 * u
      return [x, 12.6 + 2.4 * Math.cos((x / 7.5) * (Math.PI * 0.45)), az]
    })
    beam(b, pts, t => 1.15 - 0.2 * Math.sin(t * Math.PI), 0.7, [0, 0, 1], t => ({
      c: Math.abs(t - 0.5) < 0.16 ? inlay : trim,
      glow: Math.abs(t - 0.5) < 0.16 ? 0.85 : 0.12,
      gloss: 0.45,
    }), 3)
  }

  // Smooth sculpted rune finial crowning the central archway (kept <= 17 m).
  const crestPts: LathePoint[] = [
    { r: 1.80, y: 14.40, c: stone, gloss: 0.35 },
    { r: 1.68, y: 14.85, c: trim, gloss: 0.40 },
    { r: 1.48, y: 15.48, c: inlay, glow: 0.92, gloss: 0.68 },
    { r: 1.12, y: 16.05, c: inlay, glow: 0.86, gloss: 0.68 },
    { r: 0.66, y: 16.58, c: inlay, glow: 0.78, gloss: 0.65 },
    { r: 0.22, y: 17.00, c: trim, gloss: 0.48 },
  ]
  const crest = lathe(crestPts)
  b.loft(crest, 16, { creases: [1, 2] })
  b.hull([...ringPoints(crest[0], 6, 1.06), ...ringPoints(crest[2], 6, 1.06), ...ringPoints(crest[4], 6, 1.06), crest[5].o])

  // Toppled fluted column drum resting outside the corridor.
  const drumSide = brokenColSide
  const dYaw = d.f(0.2, 0.8) * drumSide
  const f = frameFor(unit([Math.sin(dYaw), 0.05, Math.cos(dYaw)]), [0, 1, 0])
  const drum = lathe([
    { r: 1.05, y: 0.0, c: stone, gloss: 0.24 },
    { r: 1.15, y: 0.42, c: trim, gloss: 0.32 },
    { r: 1.04, y: 0.60, c: stone, gloss: 0.26 },
    { r: 1.04, y: 3.30, c: stone, gloss: 0.26 },
    { r: 1.12, y: 3.52, c: trim, gloss: 0.34 },
    { r: 1.08, y: 3.90, c: inlay, glow: 0.4, gloss: 0.45 },
  ], [drumSide * 13.8, 0.8, d.f(-4.5, 4.5)], f.u, f.v)
  b.loft(drum, 24, {
    creases: [1, 4],
    radial: (a, idx) => (idx === 2 || idx === 3 ? 1 + 0.065 * Math.cos(6 * a) : 1),
  })
  b.hull([...ringPoints(drum[0], 6), ...ringPoints(drum[5], 6)])
}

/**
 * 5 Deep observatory (Lost Fleet Benthic Lab). Elevated circular pressure deck carried on four
 * angled chamfered tripod legs, with an open 9 m central drive-through underpass and a smooth
 * 32-segment hemispherical research cupola with panoramic viewport mullions (#751).
 */
function hydroObservatory(b: SolidBuilder, d: Dice, salt: number, ctx: ShapeContext): void {
  const accent = rgb(MONUMENT_ACCENT_HEX[ctx.look] ?? 0x4ef2ff)
  const yawOff = d.f(-0.18, 0.18)
  const coat = mixc(CERAMIC, PLATE, 0.30)
  const oxide = mixc(LIVERY, PLATE, 0.48)

  // Four diagonal chamfered legs at 45 deg intervals so both X=0 and Z=0 avenues stay clear underneath.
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
      gloss: 0.52,
    }))
    const foot = lathe([
      { r: 2.30, y: -2.2, c: DARK, gloss: 0.32 },
      { r: 2.12, y: 0.24, c: PLATE, gloss: 0.38 },
      { r: 1.98, y: 0.44, c: ALLOY, gloss: 0.46 },
      { r: 1.35, y: 1.20, c: ALLOY, gloss: 0.48 },
    ], [ca * 13.5, 0, sa * 13.5])
    b.loft(foot, 16, { creases: [1, 2] })
    b.hull([...ringPoints(foot[0], 8, 1.05), ...ringPoints(foot[2], 8, 1.05), ...ringPoints(foot[3], 6, 1.05)])
  }

  // Smooth 32-segment observation hull, recessed panoramic viewport band, and hemispherical cupola.
  const domePts: LathePoint[] = [
    { r: 4.80, y: 9.00, c: DARK, gloss: 0.36 },
    { r: 6.20, y: 9.55, c: PLATE, gloss: 0.42 },
    { r: 7.20, y: 10.10, c: coat, gloss: 0.48 },
    { r: 7.20, y: 11.28, c: coat, gloss: 0.55 },
    { r: 7.02, y: 11.46, c: ALLOY, gloss: 0.62 },
    { r: 6.45, y: 11.86, c: DARK, gloss: 0.48 },
    // Recessed panoramic viewport band with clean mullion rhythm
    { r: 6.20, y: 12.10, c: accent, glow: 0.95, gloss: 0.88 },
    { r: 6.20, y: 13.18, c: accent, glow: 0.95, gloss: 0.88 },
    { r: 6.38, y: 13.38, c: DARK, gloss: 0.50 },
    { r: 5.85, y: 13.72, c: coat, gloss: 0.58 },
    // Smooth multi-ring hemispherical pressure cupola (replacing 3-ring cone frustum)
    { r: 5.30, y: 14.32, c: coat, gloss: 0.62 },
    { r: 4.52, y: 14.95, c: ALLOY, gloss: 0.64 },
    { r: 3.55, y: 15.52, c: ALLOY, gloss: 0.64 },
    { r: 2.40, y: 15.98, c: coat, gloss: 0.60 },
    { r: 1.25, y: 16.34, c: oxide, gloss: 0.52 },
    { r: 0.58, y: 16.46, c: DARK, gloss: 0.45 },
    { r: 0.44, y: 16.58, c: DARK, gloss: 0.45 },
    { r: 0.28, y: 17.60, c: CYAN, glow: 0.88, gloss: 0.72 },
  ]
  const dome = lathe(domePts)
  b.loft(dome, 32, {
    creases: [2, 3, 4, 5, 6, 7, 8, 9, 14, 15],
    paint: (i, k) => {
      const p = domePts[i]
      if (i === 6 || i === 7) {
        // 8 crisp architectural mullions framing smooth glowing glass panes (not noisy alternating bands).
        if (k % 4 === 0) return { c: DARK, glow: 0.08, gloss: 0.65 }
        return { c: mixc(accent, CYAN, 0.35), glow: 0.94, gloss: 0.88 }
      }
      if (p.glow) return undefined
      const weather = 0.04 + 0.16 * unit01(hash2(i * 17, k, salt))
      return { c: mixc(p.c, DARK, weather), gloss: (p.gloss ?? 0.55) - weather * 0.18 }
    },
  })
  b.hull([...ringPoints(dome[0], 8, 1.05), ...ringPoints(dome[2], 8, 1.05), ...ringPoints(dome[3], 8, 1.05)])
  b.hull([...ringPoints(dome[3], 8, 1.05), ...ringPoints(dome[7], 8, 1.05), ...ringPoints(dome[9], 8, 1.05)])
  b.hull([...ringPoints(dome[9], 8, 1.05), ...ringPoints(dome[12], 8, 1.05), ...ringPoints(dome[14], 6, 1.06), dome[17].o])
}

/**
 * 6 Bioluminescent sanctuary (Reef Architecture). Three sweeping smooth coral-basalt ribs arcing
 * overhead around a suspended crystalline spore-lantern heart, leaving an open central drive-through bowl (#751).
 */
function sporeSpire(b: SolidBuilder, d: Dice, _salt: number, ctx: ShapeContext): void {
  const pal = paletteFor(ctx.look)
  const rock = mixc(rgb(pal.darkRockA), rgb(0x161c20), 0.55)
  const coral = mixc(rgb(pal.rockLight), rock, 0.35)
  const bio = rgb(MONUMENT_ACCENT_HEX[ctx.look] ?? 0x52ff9a)
  const phase = d.f(-0.12, 0.12)

  // Three smoothly sampled organic arch ribs starting at r = 11.8 m, keeping the X=0 central avenue open.
  for (let i = 0; i < 3; i++) {
    const a = phase + (i / 3) * TAU
    const ca = Math.cos(a), sa = Math.sin(a)
    const ctrl: readonly [number, number][] = [
      [11.8, -2.0], [10.2, 3.2], [7.8, 8.6], [4.8, 13.8], [3.1, 17.6], [4.2, 19.6],
    ]
    // Smoothly interpolate control radii/heights into 15 stations so the arch sweeps without kinks.
    const sweep: V3[] = []
    for (let s = 0; s <= 14; s++) {
      const f = (s / 14) * (ctrl.length - 1)
      const i0 = Math.min(ctrl.length - 2, Math.floor(f))
      const u = f - i0
      const p0 = ctrl[Math.max(0, i0 - 1)], p1 = ctrl[i0]
      const p2 = ctrl[i0 + 1], p3 = ctrl[Math.min(ctrl.length - 1, i0 + 2)]
      const cr = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * u + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * u * u + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * u * u * u)
      const cy = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * u + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * u * u + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * u * u * u)
      sweep.push([ca * cr, cy, sa * cr])
    }
    const ref: V3 = [-sa, 0, ca]
    const rib = pathRings(sweep, (t) => {
      const dt = (t - 0.78) / 0.12
      return {
        r: (1.55 - 0.95 * t) * (1 + 0.14 * Math.exp(-(dt * dt))),
        c: t > 0.7 ? bio : mixc(rock, coral, 0.35 + 0.35 * Math.sin(t * Math.PI * 3) ** 2),
        glow: t > 0.65 ? 0.85 : t > 0.35 ? 0.25 : 0.05,
        gloss: 0.30,
      }
    }, 1, ref)
    b.loft(rib, 20, {
      radial: (ang) => 1 + 0.08 * Math.cos(4 * ang + i),
    })
    // Keep original 6-station collision wrap envelope.
    const wrapSweep: V3[] = ctrl.map(([cr, cy]) => [ca * cr, cy, sa * cr])
    const wrapRib = pathRings(wrapSweep, (t, idx) => ({ r: (1.55 - 0.95 * t) * (idx === 4 ? 1.15 : 1), c: rock }), 1, ref)
    wrapSpans(b, wrapRib, 6, 1)

    // Smooth organic basal spore bulbs outside the arch legs and central corridor.
    const ba = a + (i === 0 ? d.f(-0.22, 0.22) : i === 1 ? 0.08 : -0.08)
    const bulb = lathe([
      { r: 1.75, y: -1.40, c: rock, gloss: 0.25 },
      { r: 1.94, y: 0.15, c: mixc(rock, coral, 0.5), glow: 0.18, gloss: 0.30 },
      { r: 1.95, y: 0.85, c: coral, glow: 0.34, gloss: 0.35 },
      { r: 1.72, y: 1.65, c: mixc(coral, bio, 0.5), glow: 0.65, gloss: 0.42 },
      { r: 1.32, y: 2.35, c: bio, glow: 0.88, gloss: 0.48 },
      { r: 0.78, y: 2.86, c: bio, glow: 0.95, gloss: 0.52 },
      { r: 0.35, y: 3.10, c: bio, glow: 0.96, gloss: 0.52 },
    ], [Math.cos(ba) * 12.6, 0, Math.sin(ba) * 12.6])
    b.loft(bulb, 18)
    b.hull([...ringPoints(bulb[0], 6, 1.06), ...ringPoints(bulb[2], 6, 1.06), ...ringPoints(bulb[4], 6, 1.06), ...ringPoints(bulb[6], 6, 1.06)])
  }

  // Smooth sculpted spore-lantern heart hanging high at y = 11.4..16.4 m (20 segments, curved profile).
  const heart = lathe([
    { r: 0.34, y: 11.40, c: bio, glow: 0.95, gloss: 0.68 },
    { r: 1.25, y: 11.92, c: bio, glow: 0.94, gloss: 0.66 },
    { r: 2.02, y: 12.68, c: bio, glow: 0.90, gloss: 0.60 },
    { r: 2.58, y: 13.42, c: mixc(bio, coral, 0.55), glow: 0.76, gloss: 0.52 },
    { r: 2.75, y: 14.00, c: coral, glow: 0.68, gloss: 0.48 },
    { r: 2.48, y: 14.62, c: mixc(coral, bio, 0.55), glow: 0.80, gloss: 0.55 },
    { r: 1.82, y: 15.38, c: bio, glow: 0.94, gloss: 0.66 },
    { r: 1.08, y: 15.98, c: bio, glow: 0.92, gloss: 0.65 },
    { r: 0.38, y: 16.40, c: bio, glow: 0.85, gloss: 0.55 },
  ])
  b.loft(heart, 20, {
    radial: (ang, idx) => (idx >= 3 && idx <= 5 ? 1 + 0.10 * Math.cos(5 * ang) : 1),
  })
  b.hull([heart[0].o, ...ringPoints(heart[2], 6, 1.06), ...ringPoints(heart[4], 6, 1.08), ...ringPoints(heart[6], 6, 1.06), heart[8].o])
}

const SUNKEN_BUILDERS: readonly ((b: SolidBuilder, d: Dice, salt: number, ctx: ShapeContext) => void)[] = [
  (b, d, salt) => starship(b, d, salt, true), ringGate, beacon, ribs, sunkenTemple, hydroObservatory, sporeSpire,
]

/** The structure at `site`, in local metres before its scale. The same seed gives the same wreck. */
export function buildSunkenShape(site: Pick<SunkenSite, 'kind' | 'seed'> & Partial<Pick<SunkenSite, 'look'>>): SolidMesh {
  const k = Math.max(0, Math.min(SUNKEN_KIND_COUNT - 1, site.kind | 0))
  const ctx: ShapeContext = {
    look: Math.max(0, Math.min(8, Math.round(site.look ?? 3))),
  }
  const b = new SolidBuilder()
  SUNKEN_BUILDERS[k](b, dice(hash2(k, 101, site.seed >>> 0)), site.seed >>> 0, ctx)
  return b.build()
}

/** The distant silhouette uses the same seed and anchors, without generating physics hulls twice. */
export function buildDistantStarship(seed: number): SolidMesh {
  const salt = seed >>> 0
  const b = new SolidBuilder()
  starship(b, dice(hash2(SUNKEN_KIND.starship, 101, salt)), salt, false)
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
  if (
    data.settings.dry > 0 || seaKind !== 1
    || !Number.isFinite(strength) || !(strength > 0)
    || !Number.isFinite(clockSec) || !Number.isFinite(sea)
    || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)
  ) return false
  const sites = buildSunkenLayout(data, sea)
  let info = ringGatesByLayout.get(sites)
  if (!info) {
    const gates: SunkenSite[] = []
    let maxY = -Infinity
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i]
      if (s.kind !== SUNKEN_KIND.ringGate) continue
      gates.push(s)
      const top = s.y + (4.6 + 12.5) * s.scale
      if (top > maxY) maxY = top
    }
    info = { gates, maxY }
    ringGatesByLayout.set(sites, info)
  }
  const gates = info.gates
  if (gates.length === 0 || y >= info.maxY) return false
  let applied = false
  const sClamped = Math.min(2, strength)
  const size = data.size, half = size * 0.5
  for (let i = 0; i < gates.length; i++) {
    const site = gates[i]
    const maxAlong = 14 * site.scale
    const maxRadial = 12.5 * site.scale
    const cy = site.y + 4.6 * site.scale
    const dy = y - cy
    if (y < site.y - 1.0 || dy >= maxRadial || dy <= -maxRadial) continue
    const maxBound = 18.8 * site.scale
    let dx = x - site.x
    if (dx > half || dx < -half) dx = nearestImage(x, site.x, size) - site.x
    if (dx >= maxBound || dx <= -maxBound) continue
    let dz = z - site.z
    if (dz > half || dz < -half) dz = nearestImage(z, site.z, size) - site.z
    if (dz >= maxBound || dz <= -maxBound) continue
    const along = dx * site.dirX + dz * site.dirZ
    if (along >= maxAlong || along <= -maxAlong) continue
    const across = dx * site.dirZ - dz * site.dirX
    if (across >= maxRadial || across <= -maxRadial) continue
    const radSq = across * across + dy * dy
    if (radSq >= maxRadial * maxRadial) continue
    const radial = Math.sqrt(radSq)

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
    const centerScaled = 1.2 * env / Math.max(1, maxRadial)
    out.x += -site.dirZ * across * centerScaled
    out.z += site.dirX * across * centerScaled
    out.y += -dy * centerScaled * 0.6
    applied = true
  }
  return applied
}

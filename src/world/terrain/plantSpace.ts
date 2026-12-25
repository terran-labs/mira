/**
 * Compare only the heights two plants share. A small plant can grow under a tall crown.
 * The hard discs follow measured stems, roots and caps. Leaf discs cover the body of a
 * crown and allow the tips of neighbouring fronds to meet. These are placement tests only.
 */
import { drain, type SliceStep } from '../../core/sliced'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { HardShape } from './hardParts'
import { grottoExtent } from './grottoShapes'
import { SceneryOccupancy, type Footprint } from './sceneryOccupancy'
import { PLANT_PROFILES } from './plantProfiles.generated'

/** Earlier kinds keep first choice. The layout and profile generator read the same list.
 * Leave floating plants out until their placement uses the water surface. */
export const landKinds = {
  desert: ['Sunvault', 'Ember Harp', 'Dawnwheel', 'Windbells'],
  fire: ['araucaria', 'fern', 'cycad', 'rosette'],
  glacial: ['bristlecone', 'sunrose', 'chimes'],
  mire: ['spire', 'crown', 'lantern'],
  tropic: ['cathedral-fig', 'sunscroll'],
} as const

/** Metres two hard parts of different kinds may overlap: none. */
export const HARD_GAP = 0
/** Metres a hard part may stand inside another kind's crown. */
export const CROWN_ENTRY = 0.3
/** Share of the smaller crown's radius two crowns of different kinds may overlap. */
export const CROWN_SHARE = 0.35
/**
 * Share of a band's drawn vertices its crown disc holds. A crown's last metre is a few frond tips
 * with air between them; the disc is the body of the crown, not its longest tip.
 */
export const CROWN_BODY = 0.8
/** Bands of height a kind's profile is cut into. */
export const PROFILE_BANDS = 8
/** Metres a clashing plant may slide to stand clear, and the step it tries. */
export const SLIDE_MAX = 3
export const SLIDE_STEP = 0.5
/** Directions a slide tries, as turns from "straight away from the plant it cut", radians. Fixed, so every client agrees. */
export const SLIDE_TURNS = [0, 0.7, -0.7] as const

/** One band of a kind at unit scale, in the plant's own frame (root at the origin, y up). */
export interface ProfileBand {
  y0: number
  y1: number
  /** The hard parts' bounding circle; `hr` 0 where the band has none. */
  hx: number; hz: number; hr: number
  /** The crown's body; `sr` 0 where nothing but hard parts is drawn. */
  sx: number; sz: number; sr: number
}
export interface KindProfile { id: string; bands: readonly ProfileBand[] }

/** How a planted instance stands: `girth` scales it sideways, `height` upward. */
export interface Planted { x: number; y: number; z: number; yaw: number; girth: number; height: number }

const DISC = 6
/** A planted plant's room. `discs` holds y0, y1, x, z, radius and hard (1 or 0), six numbers a disc. */
export interface PlantStack {
  kind: string
  /** Plants of one family never clash with each other. */
  family: string
  x: number
  z: number
  /** The farthest any disc reaches from (x, z). */
  reach: number
  discs: Float32Array
}

/**
 * A profile from what a generator draws: `positions` its vertices (x, y, z triples, unit scale) and
 * `hard` its recorded trunks, stems and roots, if it has any.
 */
export function profileFrom(id: string, positions: ArrayLike<number>, hard?: HardShape): KindProfile {
  let lo = Infinity, hi = -Infinity
  for (let i = 1; i < positions.length; i += 3) { const y = positions[i]; if (y < lo) lo = y; if (y > hi) hi = y }
  for (const s of hard?.struts ?? []) for (let i = 1; i < s.points.length; i += 4) { const y = s.points[i]; if (y < lo) lo = y; if (y > hi) hi = y }
  if (!(hi > lo)) return { id, bands: [] }
  const n = PROFILE_BANDS, step = (hi - lo) / n
  const bandOf = (y: number) => Math.min(n - 1, Math.max(0, Math.floor((y - lo) / step)))

  // Hard parts: walk each strut between its samples so no band a trunk crosses is left empty.
  const hardCircles: number[][] = Array.from({ length: n }, () => [])
  for (const s of hard?.struts ?? []) {
    const p = s.points, count = p.length / 4
    for (let i = 0; i < count; i++) {
      const last = i === count - 1, a = i * 4, b = last ? a : a + 4
      // Two steps a band the segment crosses, and never fewer than four.
      const subs = last ? 1 : Math.max(4, Math.ceil(Math.abs(p[b + 1] - p[a + 1]) / step) * 2)
      for (let k = 0; k < subs; k++) {
        const t = k / subs
        const x = p[a] + (p[b] - p[a]) * t, y = p[a + 1] + (p[b + 1] - p[a + 1]) * t
        const z = p[a + 2] + (p[b + 2] - p[a + 2]) * t, r = p[a + 3] + (p[b + 3] - p[a + 3]) * t
        hardCircles[bandOf(y)].push(x, z, r)
      }
    }
  }

  const drawn: number[][] = Array.from({ length: n }, () => [])
  for (let i = 0; i < positions.length; i += 3) drawn[bandOf(positions[i + 1])].push(positions[i], positions[i + 2])

  const bands: ProfileBand[] = []
  for (let b = 0; b < n; b++) {
    const band: ProfileBand = { y0: lo + b * step, y1: lo + (b + 1) * step, hx: 0, hz: 0, hr: 0, sx: 0, sz: 0, sr: 0 }
    const hc = hardCircles[b]
    if (hc.length) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
      for (let i = 0; i < hc.length; i += 3) {
        minX = Math.min(minX, hc[i] - hc[i + 2]); maxX = Math.max(maxX, hc[i] + hc[i + 2])
        minZ = Math.min(minZ, hc[i + 1] - hc[i + 2]); maxZ = Math.max(maxZ, hc[i + 1] + hc[i + 2])
      }
      band.hx = (minX + maxX) / 2; band.hz = (minZ + maxZ) / 2
      for (let i = 0; i < hc.length; i += 3) band.hr = Math.max(band.hr, Math.hypot(hc[i] - band.hx, hc[i + 1] - band.hz) + hc[i + 2])
    }
    const pts = drawn[b]
    if (pts.length) {
      let cx = 0, cz = 0
      for (let i = 0; i < pts.length; i += 2) { cx += pts[i]; cz += pts[i + 1] }
      cx /= pts.length / 2; cz /= pts.length / 2
      const dist = new Float64Array(pts.length / 2)
      for (let i = 0; i < dist.length; i++) dist[i] = Math.hypot(pts[i * 2] - cx, pts[i * 2 + 1] - cz)
      dist.sort()
      const body = dist[Math.min(dist.length - 1, Math.floor(dist.length * CROWN_BODY))]
      // A band where the drawing is no wider than its hard parts (a bare trunk) has no crown.
      const beyondHard = band.hr > 0 ? body > Math.hypot(cx - band.hx, cz - band.hz) + band.hr + 0.05 : true
      if (beyondHard) { band.sx = cx; band.sz = cz; band.sr = body }
    }
    if (band.hr > 0 || band.sr > 0) bands.push(band)
  }
  return { id, bands }
}

const profiles = new Map<string, KindProfile>()

/** Numbers a band is stored as: y0, y1, hx, hz, hr, sx, sz, sr. */
export const PROFILE_STRIDE = 8
export function profileNumbers(profile: KindProfile): number[] {
  return profile.bands.flatMap(b => [b.y0, b.y1, b.hx, b.hz, b.hr, b.sx, b.sz, b.sr])
}
export function profileFromNumbers(id: string, n: readonly number[]): KindProfile {
  const bands: ProfileBand[] = []
  for (let i = 0; i + PROFILE_STRIDE <= n.length; i += PROFILE_STRIDE) {
    bands.push({ y0: n[i], y1: n[i + 1], hx: n[i + 2], hz: n[i + 3], hr: n[i + 4], sx: n[i + 5], sz: n[i + 6], sr: n[i + 7] })
  }
  return { id, bands }
}

/** Profiles are generated offline from the closest meshes, independent of graphics quality. */
export function kindProfile(id: string): KindProfile {
  let profile = profiles.get(id)
  if (!profile) {
    profile = profileFromNumbers(id, PLANT_PROFILES[id])
    profiles.set(id, profile)
  }
  return profile
}

/**
 * A slide must leave room for both the plants still to come and earlier transplants.
 * Extend each bucket by the largest query radius so the point lookup sees every neighbour.
 */
export function stemSpacing<P extends { x: number; z: number }>(
  plants: readonly P[], size: number, radius: (p: P) => number, maxRadius: number,
) {
  const grid = new SceneryOccupancy<Footprint & { plant: P }>(size)
  function accepted(plant: P) {
    grid.register({ x: plant.x, z: plant.z, radius: radius(plant), clearance: maxRadius, category: 'stem', plant })
  }
  for (const plant of plants) accepted(plant)
  function overlaps(plant: P, x: number, z: number, r = radius(plant)): boolean {
    for (const other of grid.candidates(x, z)) {
      if (other.plant === plant) continue
      const reach = r + other.radius
      const dx = wrapDelta(x, other.x, size), dz = wrapDelta(z, other.z, size)
      if (dx * dx + dz * dz < reach * reach) return true
    }
    return false
  }
  return { accepted, overlaps }
}

/** How a layout lets its plants slide: `moved` is the plant standing at a new spot, or null where the layout's own rules refuse it. */
export interface Slide<P> {
  moved(plant: P, x: number, z: number): P | null
  /** Reserve the new position for later plants of this kind. */
  accepted?(plant: P): void
  /** Start the last search from a plant's own seeded heading. Undefined keeps the three normal turns. */
  fallbackHeading?(plant: P): number | undefined
  /** Maximum distance, defaulting to SLIDE_MAX. */
  limit?: number
}

/**
 * Seat one plant against everything in `space`. Returns the plant where it stands (itself if it
 * cut nothing, a moved copy if it slid clear) or null if it is dropped. With `stand` false the
 * plant is tested and takes no room (a family that never clashes with itself need not be stored).
 */
export function seat<P extends { x: number; z: number }>(
  space: PlantSpace, plant: P, stackOf: (plant: P) => PlantStack, slide?: Slide<P>, stand = true,
): P | null {
  const stack = stackOf(plant)
  const hit = space.clashWith(stack)
  if (!hit) {
    if (stand) space.stand(stack)
    return plant
  }
  if (!slide) return null
  const size = space.worldSize
  // Straight away from the plant it cut; due east if they share a centre.
  let ax = wrapDelta(hit.x, plant.x, size), az = wrapDelta(hit.z, plant.z, size)
  const length = Math.hypot(ax, az)
  if (length > 1e-6) { ax /= length; az /= length } else { ax = 1; az = 0 }
  const limit = slide.limit ?? SLIDE_MAX
  const attempt = (dx: number, dz: number, t: number) => {
    const next = slide.moved(plant, wrapCoord(plant.x + dx * t, size), wrapCoord(plant.z + dz * t, size))
    if (!next) return null
    const moved = stackOf(next)
    if (!space.mayStand(moved)) return null
    slide.accepted?.(next)
    if (stand) space.stand(moved)
    return next
  }
  for (const turn of SLIDE_TURNS) {
    const cos = Math.cos(turn), sin = Math.sin(turn)
    const dx = ax * cos - az * sin, dz = ax * sin + az * cos
    for (let t = SLIDE_STEP; t <= limit + 1e-9; t += SLIDE_STEP) {
      const next = attempt(dx, dz, t)
      if (next) return next
    }
  }
  const heading = slide.fallbackHeading?.(plant)
  if (heading === undefined) return null
  const first = Math.floor(heading * spokes.length / (2 * Math.PI))
  for (let t = SLIDE_STEP; t <= limit + 1e-9; t += SLIDE_STEP) {
    for (let i = 0; i < spokes.length; i++) {
      const [dx, dz] = spokes[(first + i) % spokes.length]
      const next = attempt(dx, dz, t)
      if (next) return next
    }
  }
  return null
}

// Each quarter turn spans six directions. Fixed coefficients give every client the
// same candidates. Try half-metre rings, closest first. An 11 m stand has at most
// 44 rings across its diameter, or 1,056 candidate positions for a clashing mushroom.
const spokes: [number, number][] = []
for (const [x, z] of [[1, 0], [0.9659258263, 0.2588190451], [0.8660254038, 0.5],
  [0.7071067812, 0.7071067812], [0.5, 0.8660254038], [0.2588190451, 0.9659258263]]) {
  spokes.push([x, z], [-z, x], [-x, -z], [z, -x])
}

/** The stand keeps its own boundary and stem spacing. Prefer a spot that also
 * preserves space between caps, then fall back to the nearest legal stem position.
 * Table mushrooms already overlap their caps by design. */
export function seatFamily<P extends { x: number; z: number }>(
  planted: readonly P[], space: PlantSpace, stackOf: (plant: P) => PlantStack,
  onGround: (plant: P, x: number, z: number) => P | null,
  tooClose: (plant: P, x: number, z: number, other: P) => boolean,
  limit = SLIDE_MAX,
): P[] {
  return drain(seatFamilySteps(planted, space, stackOf, onGround, tooClose, limit))
}

export function* seatFamilySteps<P extends { x: number; z: number }>(
  planted: readonly P[], space: PlantSpace, stackOf: (plant: P) => PlantStack,
  onGround: (plant: P, x: number, z: number) => P | null,
  tooClose: (plant: P, x: number, z: number, other: P) => boolean,
  limit: number,
): Generator<SliceStep, P[]> {
  const size = space.worldSize
  const standing: P[] = []
  for (let i = 0; i < planted.length; i++) {
    const plant = planted[i], own = stackOf(plant)
    if (space.mayStand(own)) {
      standing.push(plant)
      continue
    }
    // Earlier neighbours have their final positions. Reserve later ones where they grew.
    const others = [...standing, ...planted.slice(i + 1)]
    const clear = others.map(stackOf).filter(other => !roomsCut(own, other, size))
    let best: P | undefined
    rings: for (let step = 1; step <= 44 && step * SLIDE_STEP <= limit + 1e-9; step++) {
      if (step % 2 === 1) yield
      const distance = step * SLIDE_STEP
      for (const [dx, dz] of spokes) {
        const x = wrapCoord(plant.x + dx * distance, size)
        const z = wrapCoord(plant.z + dz * distance, size)
        if (others.some(other => tooClose(plant, x, z, other))) continue
        const next = onGround(plant, x, z)
        if (!next) continue
        const room = stackOf(next)
        if (!space.mayStand(room)) continue
        best ??= next
        if (clear.some(other => roomsCut(room, other, size))) continue
        best = next
        break rings
      }
    }
    if (best) standing.push(best)
  }
  return standing
}

/**
 * Seat one layout's plants in a written order of kinds (`seat` for each). Returns the survivors
 * in their planted order, a plant that slid in its old place in the list. A kind not named in
 * `order` is kept and takes no room here (floating plants, until their own rule is written).
 */
export function seatInOrder<P extends { x: number; z: number }>(
  plants: readonly P[], order: readonly string[], kindOf: (plant: P) => string, stackOf: (plant: P) => PlantStack, space: PlantSpace,
  slide?: Slide<P>,
): P[] {
  return drain(seatSteps(plants, order, kindOf, stackOf, space, slide))
}

/** The same passes, with pauses during terrain loading. No draws or settings reads here. */
export function* seatSteps<P extends { x: number; z: number }>(
  plants: readonly P[], order: readonly string[], kindOf: (plant: P) => string, stackOf: (plant: P) => PlantStack, space: PlantSpace,
  slide?: Slide<P>,
): Generator<SliceStep, P[]> {
  const out: (P | null)[] = plants.slice()
  let work = 0
  // Reserve clear plants first. A moved tree must not displace an otherwise untouched
  // neighbour later in the list. In an empty two-kind layout only the last kind moves.
  const fixed = new Set<P>()
  if (slide && (order.length > 2 || space.count)) {
    const original = new PlantSpace(space.worldSize)
    const entries: { p: P; room: PlantStack }[] = []
    for (const p of plants) {
      if (!order.includes(kindOf(p))) continue
      if (++work % 48 === 0) yield
      const room = stackOf(p)
      original.stand(room)
      entries.push({ p, room })
    }
    for (const { p, room } of entries) {
      if (++work % 48 === 0) yield
      if (!original.mayStand(room) || !space.mayStand(room)) continue
      fixed.add(p)
      space.stand(room)
    }
  }
  for (const kind of order) {
    for (let i = 0; i < plants.length; i++) {
      const p = plants[i]
      if (kindOf(p) !== kind || fixed.has(p)) continue
      if (++work % 16 === 0) yield
      out[i] = seat(space, p, stackOf, slide)
    }
  }
  return out.filter((p): p is P => p !== null)
}

function finish(kind: string, family: string, x: number, z: number, discs: number[]): PlantStack {
  let reach = 0
  for (let i = 0; i < discs.length; i += DISC) reach = Math.max(reach, Math.hypot(discs[i + 2] - x, discs[i + 3] - z) + discs[i + 4])
  return { kind, family, x, z, reach, discs: Float32Array.from(discs) }
}

/** A planted instance of a profiled kind as its stack of discs, in world metres. */
export function plantStack(profile: KindProfile, family: string, p: Planted): PlantStack {
  // Three's rotation about +Y by yaw, as the instance matrices are composed (composeTiltedMatrix).
  const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw), g = p.girth, h = p.height
  const discs: number[] = []
  for (const b of profile.bands) {
    const y0 = p.y + b.y0 * h, y1 = p.y + b.y1 * h
    if (b.hr > 0) discs.push(y0, y1, p.x + g * (b.hx * cos + b.hz * sin), p.z + g * (b.hz * cos - b.hx * sin), b.hr * g, 1)
    if (b.sr > 0) discs.push(y0, y1, p.x + g * (b.sx * cos + b.sz * sin), p.z + g * (b.sz * cos - b.sx * sin), b.sr * g, 0)
  }
  return finish(profile.id, family, p.x, p.z, discs)
}

/**
 * A grotto mushroom's room: its stalk and its cap, both hard. `girth` and `tall` are its species'
 * build (grottoSpecies.ts), `seed` the world's, as Grottos.ts draws and collides it.
 */
export function mushroomStack(
  style: number, plant: { x: number; y: number; z: number; scale: number; variant: number }, seed: number, girth: number, tall: number,
): PlantStack {
  const e = grottoExtent(style, plant.variant, seed)
  const hs = plant.scale * girth, vs = plant.scale * tall
  const neck = plant.y + e.capBottom * vs
  return finish('grotto:mushroom', 'mushroom', plant.x, plant.z, [
    plant.y, neck, plant.x, plant.z, e.stemRadius * hs, 1,
    neck, plant.y + e.height * vs, plant.x, plant.z, e.capRadius * hs, 1,
  ])
}

/** Metres two discs overlap beyond what their sorts allow; 0 or less is no clash. */
export function discExcess(a: Float32Array, i: number, b: Float32Array, j: number, worldSize: number): number {
  if (Math.min(a[i + 1], b[j + 1]) - Math.max(a[i], b[j]) <= 0) return 0
  const dx = wrapDelta(a[i + 2], b[j + 2], worldSize), dz = wrapDelta(a[i + 3], b[j + 3], worldSize)
  const overlap = a[i + 4] + b[j + 4] - Math.hypot(dx, dz)
  if (overlap <= 0) return 0
  const hard = a[i + 5] + b[j + 5]
  const allowed = hard === 2 ? HARD_GAP : hard === 1 ? CROWN_ENTRY : CROWN_SHARE * Math.min(a[i + 4], b[j + 4])
  return overlap - allowed
}

export type ClashSort = 'hard on hard' | 'hard into crown' | 'crown on crown'

/** The worst way two plants of different families cut through each other, or null if they do not: hard on hard first. */
export function clashSort(a: PlantStack, b: PlantStack, worldSize: number): ClashSort | null {
  if (!stacksClash(a, b, worldSize)) return null
  let worst = 0
  for (let i = 0; i < a.discs.length; i += DISC) {
    for (let j = 0; j < b.discs.length; j += DISC) {
      if (discExcess(a.discs, i, b.discs, j, worldSize) > 0) worst = Math.max(worst, a.discs[i + 5] + b.discs[j + 5])
    }
  }
  return worst === 2 ? 'hard on hard' : worst === 1 ? 'hard into crown' : 'crown on crown'
}

/** True if two plants of different families cut through each other beyond the tolerances. */
export function stacksClash(a: PlantStack, b: PlantStack, worldSize: number): boolean {
  return a.family !== b.family && roomsCut(a, b, worldSize)
}

/** True if two plants' rooms cut each other beyond the tolerances, whatever their families. */
export function roomsCut(a: PlantStack, b: PlantStack, worldSize: number): boolean {
  const dx = wrapDelta(a.x, b.x, worldSize), dz = wrapDelta(a.z, b.z, worldSize), far = a.reach + b.reach
  if (dx * dx + dz * dz >= far * far) return false
  for (let i = 0; i < a.discs.length; i += DISC) {
    for (let j = 0; j < b.discs.length; j += DISC) if (discExcess(a.discs, i, b.discs, j, worldSize) > 0) return true
  }
  return false
}

/**
 * The plants standing in a world so far. Two questions and nothing else, so a new generator
 * (issue 864) can ask before it plants: "may I stand here" and "I stand here now".
 */
export class PlantSpace {
  private readonly cells: number
  private readonly inv: number
  private readonly buckets = new Map<number, PlantStack[]>()
  count = 0

  constructor(readonly worldSize: number, cell = 16) {
    this.cells = Math.max(1, Math.floor(worldSize / cell))
    this.inv = this.cells / worldSize
  }

  private key(ix: number, iz: number): number {
    const n = this.cells
    return (((iz % n) + n) % n) * n + (((ix % n) + n) % n)
  }

  /** Calls `visit` for each bucket the disc (x, z, reach) touches; stops when it returns true. */
  private span(x: number, z: number, reach: number, visit: (key: number) => boolean): boolean {
    const n = this.cells
    const left = Math.floor((x - reach) * this.inv), top = Math.floor((z - reach) * this.inv)
    const right = Math.min(left + n - 1, Math.floor((x + reach) * this.inv))
    const bottom = Math.min(top + n - 1, Math.floor((z + reach) * this.inv))
    for (let iz = top; iz <= bottom; iz++) for (let ix = left; ix <= right; ix++) if (visit(this.key(ix, iz))) return true
    return false
  }

  /** The first standing plant of another family that `stack` would cut through, or undefined. */
  clashWith(stack: PlantStack): PlantStack | undefined {
    if (!this.count) return undefined
    let found: PlantStack | undefined
    this.span(stack.x, stack.z, stack.reach, key => {
      const bucket = this.buckets.get(key)
      if (!bucket) return false
      for (const other of bucket) if (stacksClash(stack, other, this.worldSize)) { found = other; return true }
      return false
    })
    return found
  }

  /** May I stand here. */
  mayStand(stack: PlantStack): boolean {
    return this.clashWith(stack) === undefined
  }

  /** I stand here now. */
  stand(stack: PlantStack): void {
    this.count++
    this.span(stack.x, stack.z, stack.reach, key => {
      const bucket = this.buckets.get(key)
      if (bucket) bucket.push(stack)
      else this.buckets.set(key, [stack])
      return false
    })
  }
}

/**
 * Open leads and polynyas in a frozen sea (issue #892).
 *
 * The owner chose "Open leads, on for everyone" on 23 December 2026: a frozen sea gets long cracks
 * (leads) and rounded pools (polynyas) with real water in them, so what a player sees, drives on and
 * where animals swim all agree.
 *
 * One function decides it all: `iceTopAt`, the height of the ice top at (x, z).
 *  - On solid ice it is the sea level.
 *  - Inside a lead's edge the ice slopes down under the water at a steady grade, SHELF_DROP metres
 *    for every `sea.leads.shelf` metres in, as rotten ice and brash shelve in a real lead, until it
 *    meets the sea bed or the slope from the far side. Nowhere is there a wall: a vehicle floating
 *    at the surface or sunk on the bottom meets a ramp it can drive out up.
 * The ice collider is a heightfield of exactly these heights on the terrain's grid, and `iceTopAt`
 * interpolates them on the collider's own triangles, so the physics and every query match to float
 * precision. Wherever the ice top is below the sea level, the sea is liquid water there.
 *
 * Shapes are planned once per world from its seed, sea level and terrain. Planning uses integer
 * hashing and + - * / sqrt only, so every client plans the same leads bit for bit. Leads keep to
 * water deep enough for whales and well away from land, spawn pads, roads, bases and the world arch.
 */
import { drain, type SliceStep } from '../../core/sliced'
import { hash2, subSeed } from './noise'
import type { TerrainData } from './generate'

/** Depth of the shelf at its inner edge, metres below the sea level. */
export const SHELF_DROP = 2.6
/** Ground at least this far below the sea under every part of a lead (and its shelf). */
export const LEAD_MIN_DEPTH = 9
/** Metres kept between a lead's outer edge and any land. */
export const LEAD_LAND_CLEAR = 40
/** Metres kept between a lead's outer edge and a spawn pad, a road, a base or the middle of the world arch. */
export const LEAD_SITE_CLEAR = 90
/** The ice top under open water sits this far below the bed, so the bed is the contact. */
const UNDER_BED = 3
/** Starts tried for each great lead, the most tried for all of them, and the shortest kept, metres. */
const GREAT_TRIES = 60
const GREAT_TRY_BUDGET = 300
export const GREAT_MIN_LENGTH = 400
/** Below this much under the sea level the ice top counts as water. */
export const LEAD_WATER_EPS = 0.02
/** The level leads are cut at on a world with no frozen sea: far under any ground, and finite, because shaders read it. */
export const NO_SEA_LEVEL = -1e6

/**
 * The ragged edge (#892): real lead edges are irregular at every scale, so the signed edge distance
 * gains a seeded wobble of three octaves of value noise, (amplitude, cell) metres. The two large
 * octaves are what the eye and the 4 m collider grid follow; the fine one breaks the line up close.
 * Each lattice has a whole number of cells across the tile and wraps its cell index before hashing,
 * so the wobble repeats with the world. The same integer hash and arithmetic run in the shader
 * (seaIce.ts leadEdge), so what is drawn open is what the physics and the map call water.
 */
export const RAGGED_OCTAVES: readonly (readonly [number, number])[] = [[2.5, 24], [0.9, 8], [0.3, 2.7]]
/** The most the wobble moves an edge at `sea.leads.ragged` 1, metres (the octaves' amplitudes summed). */
export const RAGGED_AMP = 3.7
/** The wobble is whole within this signed distance of a lead, then tapers out over RAGGED_TAPER: only the rim pays for it. */
export const RAGGED_FULL = 14
const RAGGED_TAPER = 6
/** `leadEdgeAt` is exact out to this far from an edge, over the ice, metres. Farther it may say more, up to Infinity. */
export const EDGE_KNOWN = 5

/** Cells across the tile for each octave. */
export function raggedCells(size: number): number[] {
  return RAGGED_OCTAVES.map(([, cell]) => Math.max(1, Math.round(size / cell)))
}
/** A 24-bit seed per octave (exact in a float uniform). */
export function raggedSeeds(seed: number): number[] {
  return RAGGED_OCTAVES.map((_, k) => hash2(k, 0x7a6, seed) & 0xffffff)
}
/** The lattice value at cell (i, j), in [-1, 1): the integer hash the shader repeats in u32. */
export function raggedHash(i: number, j: number, s: number): number {
  let h = Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1) ^ s
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  h ^= h >>> 15
  return ((h >>> 8) / 16777216) * 2 - 1
}
/**
 * The wobble at (wx, wz) already wrapped onto the tile ([-size/2, size/2)), metres, before the
 * `ragged` scale: smoothstep-blended value noise, + - * / and floor only.
 */
export function raggedNoise(wx: number, wz: number, size: number, cells: readonly number[], seeds: readonly number[]): number {
  let sum = 0
  for (let k = 0; k < RAGGED_OCTAVES.length; k++) {
    const n = cells[k], cs = size / n
    const gx = (wx + size / 2) / cs, gz = (wz + size / 2) / cs
    const fx0 = Math.floor(gx), fz0 = Math.floor(gz)
    const ux = gx - fx0, uz = gz - fz0
    const i0 = fx0 % n, j0 = fz0 % n, i1 = (i0 + 1) % n, j1 = (j0 + 1) % n
    const sx = ux * ux * (3 - 2 * ux), sz = uz * uz * (3 - 2 * uz)
    const a = raggedHash(i0, j0, seeds[k]), b = raggedHash(i1, j0, seeds[k])
    const c = raggedHash(i0, j1, seeds[k]), d = raggedHash(i1, j1, seeds[k])
    const top = a + (b - a) * sx, bottom = c + (d - c) * sx
    sum += RAGGED_OCTAVES[k][0] * (top + (bottom - top) * sz)
  }
  return sum
}

export interface LeadOptions {
  leads: number
  pools: number
  width: number
  length: number
  shelf: number
  /** Great leads (#1019): how many on a 2048 m tile (scaled by tile area), their length and widest open water. */
  great?: number
  greatLength?: number
  greatWidth?: number
  /** Floe basins (#1019): how many on a 2048 m tile, and the widest across, metres of open water. */
  basins?: number
  basinSize?: number
  /** The ragged edge's scale (sea.leads.ragged): 1 is RAGGED_OCTAVES as given; 0 or absent, the exact capsules. */
  ragged?: number
}

/** What a shape in the plan is (`LeadPlan.kinds`). */
export const LEAD_KIND = { lead: 0, pool: 1, great: 2, basin: 3 } as const

export interface LeadPlan {
  /** Capsules as [ax, az, bx, bz, radius] runs: the open water out to the outer edge of the shelf. */
  caps: Float64Array
  count: number
  /** Where each shape (one lead's chain, or one pool) starts in `caps`, in capsules; the last entry is `count`. */
  shapes: Int32Array
  /** What each shape is, aligned with `shapes` (one fewer entries): LEAD_KIND. */
  kinds: Uint8Array
  /** The terrain grid's cell, metres: the ice-top grid starts the shelf's drop one cell inside the edge. */
  cell: number
  shelf: number
  size: number
  sea: number
  /** The ragged edge's scale (sea.leads.ragged; 0 is the exact capsules), its octave seeds and lattice cells. */
  ragged: number
  raggedSeeds: readonly number[]
  raggedCells: readonly number[]
  /** Bucket grid: for each 32 m cell, the capsule indices that reach it (grown by the ragged edge's reach). */
  bucket: number
  nb: number
  starts: Int32Array
  items: Int32Array
}

/** The empty plan: solid ice everywhere. */
export function emptyLeadPlan(size: number, sea: number, shelf: number): LeadPlan {
  return { caps: new Float64Array(0), count: 0, shapes: new Int32Array(1), kinds: new Uint8Array(0), cell: 4, shelf, size, sea, ragged: 0, raggedSeeds: [0, 0, 0], raggedCells: [1, 1, 1], bucket: 32, nb: 1, starts: new Int32Array(2), items: new Int32Array(0) }
}

const unit = (h: number): number => (h >>> 8) / 16777216

/** Ground height on the terrain grid's triangles, the same surface the terrain collider has. */
function groundOf(data: TerrainData): (x: number, z: number) => number {
  const n = data.resolution, cell = data.cell, half = data.size / 2, size = data.size, h = data.heights
  const maxIdx = n - 2
  return (x, z) => {
    let wx = x, wz = z
    if (wx < -half || wx >= half) wx -= size * Math.floor((wx + half) / size)
    if (wz < -half || wz >= half) wz -= size * Math.floor((wz + half) / size)
    const gx = (wx + half) / cell, gz = (wz + half) / cell
    const ix = gx <= 0 ? 0 : gx > maxIdx ? maxIdx : gx | 0
    const iz = gz <= 0 ? 0 : gz > maxIdx ? maxIdx : gz | 0
    const fx = gx <= 0 ? 0 : gx > maxIdx + 1 ? 1 : gx - ix
    const fz = gz <= 0 ? 0 : gz > maxIdx + 1 ? 1 : gz - iz
    const i = iz * n + ix
    if (fx + fz <= 1) return h[i] + (h[i + 1] - h[i]) * fx + (h[i + n] - h[i]) * fz
    const h11 = h[i + n + 1]
    return h11 + (h[i + n] - h11) * (1 - fx) + (h[i + 1] - h11) * (1 - fz)
  }
}

/** Sixteen unit directions as fixed literals (no trigonometry): a ring for clearance checks. */
const RING: readonly (readonly [number, number])[] = [
  [1, 0], [0.92388, 0.38268], [0.70711, 0.70711], [0.38268, 0.92388], [0, 1], [-0.38268, 0.92388], [-0.70711, 0.70711], [-0.92388, 0.38268],
  [-1, 0], [-0.92388, -0.38268], [-0.70711, -0.70711], [-0.38268, -0.92388], [0, -1], [0.38268, -0.92388], [0.70711, -0.70711], [0.92388, -0.38268],
]

/** Shortest wrapped offset on a tile of side `size`. */
const wrapDelta = (d: number, size: number): number => d - size * Math.round(d / size)

/** Plan the leads of a frozen sea. Deterministic: the same world and options give the same plan everywhere. */
export function planLeads(data: TerrainData, sea: number, o: LeadOptions): LeadPlan {
  return drain(planLeadsSteps(data, sea, o))
}

/** `planLeads`, a try at a time (#866). */
export function* planLeadsSteps(data: TerrainData, sea: number, o: LeadOptions): Generator<SliceStep, LeadPlan> {
  const size = data.size, half = size / 2
  const ground = groundOf(data)
  const seed = subSeed(data.seed, 0x892)
  // Places the leads keep clear of: spawn pads and route anchors, road points, bases, the world arch.
  const sites: number[] = []
  for (const p of data.layout.spawns) sites.push(p.x, p.z)
  for (const p of data.layout.routeAnchors) sites.push(p.x, p.z)
  for (const r of data.roads) for (const p of r.points) sites.push(p.x, p.z)
  for (const b of data.spaceBases ?? []) sites.push(b.x, b.z)
  // The arch (#993) may stand out on the ice, and this reaches past both ends of the way through it. The ground and the sea
  // alone say where it stands. A rebuild seats it before it plans the leads. When a host moves the sea in play the leads are
  // planned first, round the arch that still stands, and again once the arch has followed with its rebuild.
  if (data.worldArch) sites.push(data.worldArch.pose.p[0], data.worldArch.pose.p[2])
  const clearOfSites = (x: number, z: number, r: number): boolean => {
    const keep = (r + LEAD_SITE_CLEAR) * (r + LEAD_SITE_CLEAR)
    for (let i = 0; i < sites.length; i += 2) {
      const dx = wrapDelta(x - sites[i], size), dz = wrapDelta(z - sites[i + 1], size)
      if (dx * dx + dz * dz < keep) return false
    }
    return true
  }
  // Deep water under the whole disc, and no land within the clearance beyond it.
  const deepDisc = (x: number, z: number, r: number): boolean => {
    if (!(ground(x, z) < sea - LEAD_MIN_DEPTH)) return false
    for (const [ux, uz] of RING) {
      if (!(ground(x + ux * r, z + uz * r) < sea - LEAD_MIN_DEPTH)) return false
      if (!(ground(x + ux * (r + LEAD_LAND_CLEAR), z + uz * (r + LEAD_LAND_CLEAR)) < sea - 1)) return false
      if (!(ground(x + ux * (r * 0.5), z + uz * (r * 0.5)) < sea - LEAD_MIN_DEPTH)) return false
      // Wide discs (great leads, basins): two more rings, so an islet between them is not missed.
      if (r > 40) {
        if (!(ground(x + ux * (r * 0.75), z + uz * (r * 0.75)) < sea - LEAD_MIN_DEPTH)) return false
        if (!(ground(x + ux * (r * 0.25), z + uz * (r * 0.25)) < sea - LEAD_MIN_DEPTH)) return false
      }
    }
    return true
  }
  const fits = (x: number, z: number, r: number): boolean => deepDisc(x, z, r) && clearOfSites(x, z, r)
  const caps: number[] = []
  const shapes: number[][] = []
  const kinds: number[] = []
  const areaScale = (size / 2048) * (size / 2048)
  /** A per-2-km count scaled by the tile's area: at least one when asked for, at most `cap`. */
  const scaled = (n: number | undefined, cap: number): number => (n ?? 0) > 0 ? Math.max(1, Math.min(cap, Math.round((n ?? 0) * areaScale))) : 0
  /** No overlap with an earlier shape (a lead may touch its own previous capsule). */
  const apart = (x: number, z: number, r: number, from: number): boolean => {
    for (let s = 0; s < from; s++) {
      const c = shapes[s]
      for (let k = 0; k < c.length; k += 5) {
        const d = segmentDistance(x, z, c[k], c[k + 1], c[k + 2], c[k + 3], size)
        if (d < r + c[k + 4] + 30) return false
      }
    }
    return true
  }
  const pick = (i: number, salt: number): number => (unit(hash2(i, salt, seed)) - 0.5) * size
  const outer = (open: number): number => open + o.shelf

  /** A wandering chain from (x, z): `segments` capsules over `length` metres, widest open water `widest`, thin at both ends to `endOpen`. */
  const chainFrom = (salt: number, segments: number, length: number, widest: number, endOpen: number, flip = false): number[] => {
    let x = pick(salt, 1), z = pick(salt, 2)
    let [dx, dz] = hashedDirection(seed, salt, 3)
    if (flip) { dx = -dx; dz = -dz }
    const seg = length / segments
    const chain: number[] = []
    const thin = Math.max(0, Math.min(1, 1 - endOpen / widest))
    for (let k = 0; k < segments; k++) {
      const m = (k + 0.5) / segments, taper = 1 - (2 * m - 1) * (2 * m - 1) * thin
      const r = outer(widest * 0.5 * taper)
      const nx = x + dx * seg, nz = z + dz * seg
      if (!fits(x, z, r) || !fits(nx, nz, r) || !fits((x + nx) / 2, (z + nz) / 2, r) || !apart(nx, nz, r, shapes.length)) break
      chain.push(x, z, nx, nz, r)
      x = nx; z = nz
      const bend = (unit(hash2(salt, 10 + k, seed)) - 0.5) * 0.7
      const ex = dx - dz * bend, ez = dz + dx * bend, l = Math.sqrt(ex * ex + ez * ez)
      dx = ex / l; dz = ez / l
    }
    return chain
  }

  // Floe basins (#1019): broad, irregular open water, two or three fat overlapping capsules round a
  // centre. Tried at full size, then shrunk in steps to 200 m across before giving up a slot.
  const basinCount = scaled(o.basins, 12)
  for (let i = 0, tries = 0; shapes.length < basinCount && tries < 300; tries++, i++) {
    yield
    const salt = 3000 + i
    const full = (o.basinSize ?? 420) * (0.83 + 0.17 * unit(hash2(salt, 4, seed)))
    for (let across = full; across >= 200 - 1e-6; across *= 0.85) {
      const R = across / 2, x = pick(salt, 1), z = pick(salt, 2)
      const lobes = 2 + (hash2(salt, 5, seed) % 2)
      const shape: number[] = []
      for (let k = 0; k < lobes; k++) {
        const [dx, dz] = hashedDirection(seed, salt, 6 + k)
        const len = R * (0.25 + 0.3 * unit(hash2(salt, 20 + k, seed))), r = outer(R * (0.62 + 0.2 * unit(hash2(salt, 30 + k, seed))))
        const bx = x + dx * len, bz = z + dz * len
        if (!fits(x, z, r) || !fits(bx, bz, r) || !apart(bx, bz, r, shapes.length)) { shape.length = 0; break }
        shape.push(x, z, bx, bz, r)
      }
      if (shape.length) { shapes.push(shape); kinds.push(LEAD_KIND.basin); break }
    }
  }
  // Great leads (#1019): long wandering cracks, landmarks from the air, tapering to a narrow end.
  // Each one gets up to GREAT_TRIES starts, each grown both ways along its hashed heading. The first
  // that runs its whole planned length is taken; failing that, the longest of them, if it reaches
  // GREAT_MIN_LENGTH (the owner asked for "giant cracks in this ice", so a world should have one).
  // Length comes only from more tries: every clearance holds as for any other lead.
  const greatCount = scaled(o.great, 5)
  for (let slot = 0, i = 0; slot < greatCount && i < GREAT_TRY_BUDGET; slot++) {
    let best: number[] | null = null, bestLen = 0, bestWidest = 0, full = false
    for (let t = 0; t < GREAT_TRIES && i < GREAT_TRY_BUDGET && !full; t++, i++) {
      yield
      const salt = 2000 + i
      const segments = 12 + (hash2(salt, 7, seed) % 5)
      const length = (o.greatLength ?? 1100) * (0.82 + 0.36 * unit(hash2(salt, 8, seed)))
      const widest = (o.greatWidth ?? 58) * (0.78 + 0.42 * unit(hash2(salt, 9, seed)))
      for (const flip of [false, true]) {
        const chain = chainFrom(salt, segments, length, widest, 6, flip)
        const n = chain.length / 5, len = n * length / segments
        if (len > bestLen) { best = chain; bestLen = len; bestWidest = widest }
        if (n === segments) { full = true; break }
      }
    }
    // A complete chain is kept whatever its length: `sea.leads.greatLength` goes down to 300 m.
    if (!best || !(full || bestLen >= GREAT_MIN_LENGTH)) continue
    // A chain stopped short has a full-width end where it stopped: taper that end as a lead's end.
    const n = best.length / 5
    for (let k = 0; k < n; k++) {
      const m = (k + 0.5) / n, taper = 1 - (2 * m - 1) * (2 * m - 1) * Math.max(0, Math.min(1, 1 - 6 / bestWidest))
      const r = Math.min(best[k * 5 + 4], outer(bestWidest * 0.5 * taper))
      const ax = best[k * 5], az = best[k * 5 + 1], bx = best[k * 5 + 2], bz = best[k * 5 + 3]
      if (r < best[k * 5 + 4] && fits(ax, az, r) && fits(bx, bz, r) && fits((ax + bx) / 2, (az + bz) / 2, r)) best[k * 5 + 4] = r
    }
    shapes.push(best); kinds.push(LEAD_KIND.great)
  }
  const before = shapes.length
  // Polynyas: one capsule each, short and round.
  for (let i = 0, tries = 0; shapes.length - before < o.pools && tries < 400; tries++, i++) {
    if (i % 16 === 0) yield
    const r = outer(o.width * (0.7 + 0.8 * unit(hash2(i, 3, seed))))
    const x = pick(i, 1), z = pick(i, 2)
    if (!fits(x, z, r) || !apart(x, z, r, shapes.length)) continue
    // A short axis along a hashed direction, so a pool is an oval, not a disc.
    const len = r * 0.8 * unit(hash2(i, 4, seed))
    const [dx, dz] = hashedDirection(seed, i, 5)
    const ax = x - dx * len * 0.5, az = z - dz * len * 0.5, bx = x + dx * len * 0.5, bz = z + dz * len * 0.5
    if (!fits(ax, az, r) || !fits(bx, bz, r)) continue
    shapes.push([ax, az, bx, bz, r])
    kinds.push(LEAD_KIND.pool)
  }
  const pools = shapes.length
  // Leads: a wandering chain of capsules, widest in the middle, tapering to a crack at each end.
  for (let i = 0, tries = 0; shapes.length - pools < o.leads && tries < 400; tries++, i++) {
    if (i % 8 === 0) yield
    const salt = 1000 + i
    let x = pick(salt, 1), z = pick(salt, 2)
    let [dx, dz] = hashedDirection(seed, salt, 3)
    const segments = 5
    const seg = o.length / segments
    const chain: number[] = []
    const widest = o.width * (0.6 + 0.5 * unit(hash2(salt, 4, seed)))
    for (let k = 0; k < segments; k++) {
      // Taper: thin at the ends, full in the middle.
      const m = (k + 0.5) / segments, taper = 1 - (2 * m - 1) * (2 * m - 1) * 0.75
      const r = outer(widest * 0.5 * taper)
      const nx = x + dx * seg, nz = z + dz * seg
      if (!fits(x, z, r) || !fits(nx, nz, r) || !fits((x + nx) / 2, (z + nz) / 2, r) || !apart(nx, nz, r, shapes.length)) break
      chain.push(x, z, nx, nz, r)
      x = nx; z = nz
      // Wander: bend the heading a little, renormalised with a square root.
      const bend = (unit(hash2(salt, 10 + k, seed)) - 0.5) * 0.7
      const ex = dx - dz * bend, ez = dz + dx * bend, l = Math.sqrt(ex * ex + ez * ez)
      dx = ex / l; dz = ez / l
    }
    if (chain.length >= 15) { shapes.push(chain); kinds.push(LEAD_KIND.lead) }
  }
  yield
  const starts = [0]
  for (const c of shapes) { for (const v of c) caps.push(v); starts.push(caps.length / 5) }
  return bucketize(Float64Array.from(caps), Int32Array.from(starts), Uint8Array.from(kinds), data.cell, o.shelf, size, sea, Math.max(0, o.ragged ?? 0), subSeed(data.seed, 0x893))
}

function hashedDirection(seed: number, i: number, salt: number): [number, number] {
  for (let k = 0; k < 16; k++) {
    const x = unit(hash2(i, salt * 31 + k, seed)) * 2 - 1, z = unit(hash2(i, salt * 37 + k, seed ^ 0x5a5a)) * 2 - 1
    const d = x * x + z * z
    if (d > 0.04 && d <= 1) { const l = Math.sqrt(d); return [x / l, z / l] }
  }
  return [1, 0]
}

/** Distance from (x, z) to the segment a..b on a wrapping tile. */
function segmentDistance(x: number, z: number, ax: number, az: number, bx: number, bz: number, size: number): number {
  const px = wrapDelta(x - ax, size), pz = wrapDelta(z - az, size)
  const vx = bx - ax, vz = bz - az
  const vv = vx * vx + vz * vz
  let t = vv > 0 ? (px * vx + pz * vz) / vv : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const dx = px - vx * t, dz = pz - vz * t
  return Math.sqrt(dx * dx + dz * dz)
}

/** A plan from capsules given directly ([ax, az, bx, bz, outer radius] runs): for tests and tools. */
export function leadPlanOf(caps: readonly number[], shelf: number, size: number, sea: number, ragged = 0, seed = 1): LeadPlan {
  // Each capsule a shape of its own.
  return bucketize(Float64Array.from(caps), Int32Array.from({ length: caps.length / 5 + 1 }, (_, i) => i), new Uint8Array(caps.length / 5), 4, shelf, size, sea, ragged, seed)
}

function bucketize(caps: Float64Array, shapes: Int32Array, kinds: Uint8Array, cell: number, shelf: number, size: number, sea: number, ragged: number, seed: number): LeadPlan {
  const count = caps.length / 5
  const bucket = 32
  const nb = Math.max(1, Math.ceil(size / bucket))
  const lists: number[][] = Array.from({ length: nb * nb }, () => [])
  const half = size / 2
  for (let c = 0; c < count; c++) {
    // Out EDGE_KNOWN past the edge, and past anywhere the ragged edge can push it.
    const ax = caps[c * 5], az = caps[c * 5 + 1], bx = caps[c * 5 + 2], bz = caps[c * 5 + 3], r = caps[c * 5 + 4] + EDGE_KNOWN + RAGGED_AMP * ragged
    const x0 = Math.floor((Math.min(ax, bx) - r + half) / bucket), x1 = Math.floor((Math.max(ax, bx) + r + half) / bucket)
    const z0 = Math.floor((Math.min(az, bz) - r + half) / bucket), z1 = Math.floor((Math.max(az, bz) + r + half) / bucket)
    for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) {
      const wi = ((i % nb) + nb) % nb, wj = ((j % nb) + nb) % nb
      const list = lists[wj * nb + wi]
      if (list[list.length - 1] !== c) list.push(c)
    }
  }
  const starts = new Int32Array(nb * nb + 1)
  let total = 0
  for (let k = 0; k < lists.length; k++) { starts[k] = total; total += lists[k].length }
  starts[lists.length] = total
  const items = new Int32Array(total)
  for (let k = 0, p = 0; k < lists.length; k++) for (const c of lists[k]) items[p++] = c
  return { caps, count, shapes, kinds, cell, shelf, size, sea, ragged, raggedSeeds: raggedSeeds(seed), raggedCells: raggedCells(size), bucket, nb, starts, items }
}

/**
 * Signed distance to the outer edge of the nearest lead's shelf, metres: positive on solid ice,
 * negative inside (the shelf runs from 0 to -shelf, open water beyond), with the ragged edge's
 * wobble added once to the nearest capsule's distance (whole within RAGGED_FULL, tapering out
 * beyond, so far from any lead it is the plain distance). Exact per call; the shader's twin is
 * seaIce.ts leadEdge.
 */
export function leadEdgeAt(plan: LeadPlan, x: number, z: number): number {
  if (plan.count === 0) return Infinity
  const raw = leadRawEdgeAt(plan, x, z)
  if (!(plan.ragged > 0) || !(raw < RAGGED_FULL + RAGGED_TAPER)) return raw
  const size = plan.size, half = size / 2
  let wx = x, wz = z
  if (wx < -half || wx >= half) wx -= size * Math.floor((wx + half) / size)
  if (wz < -half || wz >= half) wz -= size * Math.floor((wz + half) / size)
  const w = plan.ragged * raggedNoise(wx, wz, size, plan.raggedCells, plan.raggedSeeds)
  if (raw <= RAGGED_FULL) return raw + w
  return raw + w * (RAGGED_FULL + RAGGED_TAPER - raw) / RAGGED_TAPER
}

/** The plain distance to the nearest capsule's edge, without the ragged edge: changes at most a metre per metre. */
export function leadRawEdgeAt(plan: LeadPlan, x: number, z: number): number {
  if (plan.count === 0) return Infinity
  const size = plan.size, half = size / 2, nb = plan.nb
  let wx = x, wz = z
  if (wx < -half || wx >= half) wx -= size * Math.floor((wx + half) / size)
  if (wz < -half || wz >= half) wz -= size * Math.floor((wz + half) / size)
  let i = Math.floor((wx + half) / plan.bucket), j = Math.floor((wz + half) / plan.bucket)
  i = i < 0 ? 0 : i >= nb ? nb - 1 : i
  j = j < 0 ? 0 : j >= nb ? nb - 1 : j
  const k = j * nb + i
  let best = Infinity
  const caps = plan.caps
  for (let p = plan.starts[k]; p < plan.starts[k + 1]; p++) {
    const c = plan.items[p] * 5
    const d = segmentDistance(wx, wz, caps[c], caps[c + 1], caps[c + 2], caps[c + 3], size) - caps[c + 4]
    if (d < best) best = d
  }
  return best
}

/** The nearest point on a lead's centre line, its heading along the lead and the signed edge distance there. */
export interface LeadPoint { x: number; z: number; hx: number; hz: number; edge: number; open: number }

/**
 * The nearest open lead to (x, z) within `reach` metres, or null: the closest point on the centre
 * line of the nearest capsule (in the image of the tile nearest (x, z)), the lead's heading there
 * (a unit vector; a round pool reports +X), `edge` the plain signed edge distance of (x, z) to that
 * capsule (leadRawEdgeAt: without the ragged edge, which may move it by up to RAGGED_AMP * ragged)
 * and `open` the open-water radius there. Cheap: it scans the capsules once, with no baking.
 */
export function nearestLead(plan: LeadPlan, x: number, z: number, reach: number, out: LeadPoint): LeadPoint | null {
  let best = Infinity, found = -1, bt = 0
  const caps = plan.caps, size = plan.size
  for (let c = 0; c < plan.count; c++) {
    const k = c * 5
    const ax = caps[k], az = caps[k + 1], vx = caps[k + 2] - ax, vz = caps[k + 3] - az
    const px = wrapDelta(x - ax, size), pz = wrapDelta(z - az, size)
    const vv = vx * vx + vz * vz
    let t = vv > 0 ? (px * vx + pz * vz) / vv : 0
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const dx = px - vx * t, dz = pz - vz * t
    const d = Math.sqrt(dx * dx + dz * dz) - caps[k + 4]
    if (d < best) { best = d; found = c; bt = t }
  }
  if (found < 0 || best > reach) return null
  const k = found * 5
  const ax = caps[k], az = caps[k + 1], vx = caps[k + 2] - ax, vz = caps[k + 3] - az
  const l = Math.sqrt(vx * vx + vz * vz)
  // In the tile image nearest the asker.
  const cx = ax + vx * bt, cz = az + vz * bt
  out.x = x - wrapDelta(x - cx, size); out.z = z - wrapDelta(z - cz, size)
  out.hx = l > 1e-6 ? vx / l : 1; out.hz = l > 1e-6 ? vz / l : 0
  out.edge = best
  out.open = caps[k + 4] - plan.shelf
  return out
}

/** The plan with only the capsules within `reach` metres of a place, to ask `nearestLead` of again and again; null with none. */
export function leadsNear(plan: LeadPlan | null | undefined, x: number, z: number, reach: number): LeadPlan | null {
  const caps: number[] = []
  for (let k = 0; plan && k < plan.count * 5; k += 5) {
    const [ax, az, bx, bz, r] = plan.caps.subarray(k, k + 5)
    if (segmentDistance(x, z, ax, az, bx, bz, plan.size) - r <= reach) caps.push(ax, az, bx, bz, r)
  }
  return plan && caps.length ? { ...plan, caps: Float64Array.from(caps), count: caps.length / 5 } : null
}

/**
 * Hand `found` the open water of the plan that `hidden` does not rule out, as circles on the ground that hold
 * all of it, ragged edge included. Each lead is taken whole at its image nearest (x, z), the one the ice is cut
 * at (seaIce.ts updateSeaLeadSlots). The water is drawn only where these lie (#1019): drawn unseen, it still has
 * the picture behind it copied every frame. A capsule is asked about whole first and then a width at a time, so
 * a crack with its near half behind the camera and its far half past the horizon is out of sight.
 */
export function openWaterInSight(plan: LeadPlan, x: number, z: number, hidden: (cx: number, cz: number, radius: number) => boolean,
  found: (cx: number, cz: number, radius: number) => void): void {
  const { caps, shapes, size } = plan, pad = RAGGED_AMP * plan.ragged + 1
  for (let s = 0; s + 1 < shapes.length; s++) {
    const a = shapes[s], b = shapes[s + 1]
    let sx = 0, sz = 0
    for (let k = a * 5; k < b * 5; k += 5) { sx += caps[k] + caps[k + 2]; sz += caps[k + 1] + caps[k + 3] }
    const n = 2 * (b - a)
    const ox = size > 0 ? size * Math.round((x - sx / n) / size) : 0, oz = size > 0 ? size * Math.round((z - sz / n) / size) : 0
    for (let k = a * 5; k < b * 5; k += 5) {
      const ax = caps[k] + ox, az = caps[k + 1] + oz, vx = caps[k + 2] - caps[k], vz = caps[k + 3] - caps[k + 1]
      const length = Math.hypot(vx, vz), r = caps[k + 4] + pad
      if (hidden(ax + vx / 2, az + vz / 2, length / 2 + r)) continue
      // Circles no more than a radius apart along the centre line, wide enough to meet at the capsule's side.
      const steps = Math.ceil(length / r), radius = steps ? Math.hypot(length / steps / 2, r) : r
      for (let i = 0; i <= steps; i++) {
        const t = steps ? i / steps : 0, cx = ax + vx * t, cz = az + vz * t
        if (!hidden(cx, cz, radius)) found(cx, cz, radius)
      }
    }
  }
}

/**
 * Metres inside open water at least `depth` deep at (x, z): positive inside, negative outside, never
 * changing faster than a metre per metre. The shelving ice (2.6 m down per `shelf` metres, starting
 * one grid cell inside the edge) is what makes the edge shallow; planning keeps the bed at least
 * LEAD_MIN_DEPTH down under every lead, so the shelf is the limit for any depth up to that.
 * It is worked from the plain capsule distance less the most the ragged edge can move it, so it never
 * calls water open where the ragged edge has pulled the ice in, and it stays a metre per metre.
 */
export function leadOpenAt(plan: LeadPlan, x: number, z: number, depth: number): number {
  return -leadRawEdgeAt(plan, x, z) - RAGGED_AMP * plan.ragged - (plan.cell + Math.max(0, depth) * plan.shelf / SHELF_DROP)
}

/** Metres the ice top lies below the sea at signed edge distance `d` (see leadEdgeAt). */
export function shelfDrop(d: number, shelf: number): number {
  return d < 0 ? SHELF_DROP * -d / shelf : 0
}

/**
 * The ice top on the terrain's grid, row major like `data.heights`: the sea level on solid ice,
 * sloping down across each shelf, and below the bed where the water is open.
 */
export function iceTopGrid(data: TerrainData, plan: LeadPlan): Float32Array {
  return drain(iceTopGridSteps(data, plan))
}

/** `iceTopGrid`, a few rows at a time (#866). */
export function* iceTopGridSteps(data: TerrainData, plan: LeadPlan): Generator<SliceStep, Float32Array> {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  const out = new Float32Array(n * n)
  for (let iz = 0; iz < n; iz++) {
    if (iz % 16 === 0) yield
    const z = -half + iz * cell
    for (let ix = 0; ix < n; ix++) {
      const x = -half + ix * cell
      const i = iz * n + ix
      out[i] = iceVertex(data, plan, i, x, z)
    }
  }
  return out
}

// The shelf begins one whole grid cell inside the drawn edge. A tyre
// standing on the ice cannot drop through a triangle crossing the rim.
function iceVertex(data: TerrainData, plan: LeadPlan, i: number, x: number, z: number): number {
  const drop = shelfDrop(leadEdgeAt(plan, x, z) + data.cell, plan.shelf)
  return drop === 0 ? plan.sea : Math.max(data.heights[i] - UNDER_BED, plan.sea - drop)
}

/** A planner can ask for a few small patches before the whole collider
 * is ready. Use exactly its vertex heights and triangle diagonals. */
export function shelfSampler(data: TerrainData, plan: LeadPlan): (x: number, z: number) => number {
  const { resolution: n, cell, size } = data
  const seen = new Map<number, number>()
  const at = (i: number) => {
    const hit = seen.get(i)
    if (hit !== undefined) return hit
    const x = (i % n)*cell - size/2, z = Math.floor(i/n)*cell - size/2
    const y = Math.fround(iceVertex(data, plan, i, x, z))
    seen.set(i, y)
    return y
  }
  return (x, z) => iceTopAt(data, at, x, z)
}

/**
 * The ice top after somebody shaped the ground from `was` to `now` (#542), asked only where the ground changed. Null when
 * none of that is in a lead or a cell from its edge: `tops` and the shelf cut from it are still right.
 */
export function reshapeIceTop(was: TerrainData, now: TerrainData, plan: LeadPlan, tops: Float32Array): Float32Array | null {
  const n = now.resolution, cell = now.cell, half = now.size / 2
  let out: Float32Array | null = null
  for (let i = 0; i < tops.length; i++) {
    if (was.heights[i] === now.heights[i]) continue
    const x = -half + (i % n) * cell, z = -half + Math.floor(i / n) * cell
    if (leadEdgeAt(plan, x, z) >= cell) continue
    out ??= tops.slice()
    out[i] = iceVertex(now, plan, i, x, z)
  }
  return out
}

/** The ice top at (x, z), interpolated on the collider's own triangles over `grid`. */
export function iceTopAt(data: TerrainData, grid: Float32Array | ((i: number) => number), x: number, z: number): number {
  const n = data.resolution, cell = data.cell, half = data.size / 2, size = data.size
  const maxIdx = n - 2
  let wx = x, wz = z
  if (wx < -half || wx >= half) wx -= size * Math.floor((wx + half) / size)
  if (wz < -half || wz >= half) wz -= size * Math.floor((wz + half) / size)
  const gx = (wx + half) / cell, gz = (wz + half) / cell
  const ix = gx <= 0 ? 0 : gx > maxIdx ? maxIdx : gx | 0
  const iz = gz <= 0 ? 0 : gz > maxIdx ? maxIdx : gz | 0
  const fx = gx <= 0 ? 0 : gx > maxIdx + 1 ? 1 : gx - ix
  const fz = gz <= 0 ? 0 : gz > maxIdx + 1 ? 1 : gz - iz
  const i = iz * n + ix
  if (typeof grid === 'function') {
    if (fx + fz <= 1) {
      const y = grid(i)
      return y + (grid(i + 1) - y) * fx + (grid(i + n) - y) * fz
    }
    const y = grid(i + n + 1)
    return y + (grid(i + n) - y) * (1 - fx) + (grid(i + 1) - y) * (1 - fz)
  }
  if (fx + fz <= 1) return grid[i] + (grid[i + 1] - grid[i]) * fx + (grid[i + n] - grid[i]) * fz
  const h11 = grid[i + n + 1]
  return h11 + (grid[i + n] - h11) * (1 - fx) + (grid[i + 1] - h11) * (1 - fz)
}


/**
 * The shelf mesh never lies within this many metres of the bed: where the ice top is that close to
 * the bed or under it, the ground draws the floor and the shelf's vertex is sunk SHELF_UNDER_BED
 * below it. Shelf and ground on one plane, on different triangulations, cut through each other
 * (#892 frames: grey ground triangles through the pale shelf).
 */
export const SHELF_BED_CLEAR = 0.3
/** How far under the bed a shelf vertex at the floor is sunk, so the ground wins there cleanly. */
export const SHELF_UNDER_BED = 0.8
/**
 * The shelf lies at least this far under the sea, metres. The hole is cut a grid cell further out than the ice
 * starts to drop (iceTopGrid), so just inside the drawn edge the ice underfoot is still level with the sea. It has
 * to be drawn there, clear of the water's own plane.
 */
export const SHELF_SKIN = 0.15

/** A shelf tile's side, metres (rounded to whole grid cells). */
export const SHELF_TILE = 256

export interface ShelfTile {
  /** Tile centre in tile metres, and the ground circle that contains it. */
  cx: number; cz: number; radius: number
  /** Its lowest point, metres. Its highest is under the sea's surface. */
  bottom: number
  /** Its run of the shelf's `indices`. */
  start: number; count: number
}

export interface LeadShelf { positions: Float32Array; indices: Uint32Array; tiles: ShelfTile[] }

/**
 * The submerged shelf as a mesh: every grid cell the hole reaches where the ice top is clear of the bed,
 * level ice beside the edge included, on the same triangles as the ice collider (HeightSampler's split), so the ramp a
 * player sees under the lead's water is exactly the ramp they drive up. Where the ramp reaches the
 * floor, the ground draws it (the floor the collider has there is the bed) and the shelf dips under
 * the ground. Positions are in world metres on the tile; `null` when there is no shelf.
 *
 * Cut into square tiles, each a run of `indices` over the shared positions. Each is drawn at its own image
 * nearest the camera: as one mesh, the shelf of a lead just across the world's seam was a whole world away, and
 * its edge showed deep water over solid ice. Tiles over the horizon or behind the camera are not drawn.
 */
export function shelfGeometry(data: TerrainData, plan: LeadPlan, tops: Float32Array, tile = SHELF_TILE): LeadShelf | null {
  return drain(shelfGeometrySteps(data, plan, tops, tile))
}

/** `shelfGeometry`, a few rows and then a tile at a time (#866). */
export function* shelfGeometrySteps(data: TerrainData, plan: LeadPlan, tops: Float32Array, tile = SHELF_TILE): Generator<SliceStep, LeadShelf | null> {
  const n = data.resolution, cell = data.cell, half = data.size / 2, sea = plan.sea, h = data.heights
  // Drawn ice stops at the lead's edge. A cell whose corners are all further than a cell from the edge has none in it.
  const wet = (i: number, x: number, z: number) => tops[i] > h[i] + SHELF_BED_CLEAR && (tops[i] < sea - LEAD_WATER_EPS || leadEdgeAt(plan, x, z) < cell)
  const open = new Uint8Array(n * n)
  for (let iz = 0; iz < n; iz++) {
    if (iz % 16 === 0) yield
    for (let ix = 0; ix < n; ix++) if (wet(iz * n + ix, -half + ix * cell, -half + iz * cell)) open[iz * n + ix] = 1
  }
  const index = new Int32Array(n * n).fill(-1)
  const pos: number[] = [], idx: number[] = []
  const vertex = (i: number): number => {
    if (index[i] < 0) {
      index[i] = pos.length / 3
      const ix = i % n, iz = (i - ix) / n
      // Never on the water surface's plane at the rim; under the ground at the floor, so never on the bed's.
      const top = Math.min(sea - SHELF_SKIN, tops[i])
      const y = top <= h[i] + SHELF_BED_CLEAR ? h[i] - SHELF_UNDER_BED : top
      pos.push(-half + ix * cell, y, -half + iz * cell)
    }
    return index[i]
  }
  const tiles: ShelfTile[] = [], across = Math.max(1, Math.round(tile / cell)), wide = across * cell
  for (let tz = 0; tz < n - 1; tz += across) for (let tx = 0; tx < n - 1; tx += across) {
    yield
    const start = idx.length
    let bottom = sea
    for (let iz = tz; iz < Math.min(n - 1, tz + across); iz++) for (let ix = tx; ix < Math.min(n - 1, tx + across); ix++) {
      const i = iz * n + ix
      if (!open[i] && !open[i + 1] && !open[i + n] && !open[i + n + 1]) continue
      const a = vertex(i), b = vertex(i + 1), c = vertex(i + n), d = vertex(i + n + 1)
      bottom = Math.min(bottom, pos[a * 3 + 1], pos[b * 3 + 1], pos[c * 3 + 1], pos[d * 3 + 1])
      // Wound to face up (+Y), split as the collider is: (00, 10, 01) and (11, 01, 10).
      idx.push(a, c, b, d, b, c)
    }
    if (idx.length > start) tiles.push({ cx: -half + tx * cell + wide / 2, cz: -half + tz * cell + wide / 2, radius: wide * Math.SQRT1_2, bottom, start, count: idx.length - start })
  }
  if (!idx.length) return null
  yield
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx), tiles }
}

/**
 * The ice wall at a lead's edge (#892): a visible thickness of blue ice. A low snow lip rises from
 * under the ice surface WALL_BACK metres back from the edge to WALL_LIP above the sea at the edge,
 * and the face drops from there to WALL_DOWN under the sea. Look only: the collider is the shelf
 * ramp as before (a 0.25 m lip is not something to drive into). Traced along the drawn edge
 * (leadEdgeAt's zero, ragged edge included) on a WALL_STEP grid and cut into WALL_TILE tiles, each
 * its own mesh, so tiles out of view are culled and tiles out of range are not drawn.
 */
export const WALL_STEP = 2
export const WALL_TILE = 128
export const WALL_LIP = 0.25
export const WALL_DOWN = 0.6
export const WALL_BACK = 0.5
/** The lip's height above the sea wanders between these along the edge (WALL_LIP its middle), metres. */
export const WALL_LIP_MIN = 0.12
export const WALL_LIP_MAX = 0.32
/** How far the face's normal tips up from level. */
const WALL_FACE_TIP = 0.25
/** How far from the camera a wall tile's centre may be and still be drawn, metres, by quality profile. */
export const WALL_RANGE = { desktop: 400, mobile: 220 } as const

export interface WallTile {
  /** Tile centre on the tile, metres (positions are in tile metres too). */
  cx: number; cz: number
  positions: Float32Array
  /** Smooth normals from the edge's gradient at each end point, so neighbours share them and the wall shades as one. */
  normals: Float32Array
  indices: Uint32Array
  triangles: number
}

/** Trace the lead walls of `plan` into tiles, or none without leads. Run when the leads are planned. */
export function leadWallTiles(plan: LeadPlan): WallTile[] {
  return drain(leadWallTilesSteps(plan))
}

/** `leadWallTiles`, a bucket and then a tile at a time (#866). */
export function* leadWallTilesSteps(plan: LeadPlan): Generator<SliceStep, WallTile[]> {
  if (plan.count === 0) return []
  const size = plan.size, half = size / 2, nb = plan.nb, B = plan.bucket, sea = plan.sea
  const per = Math.round(B / WALL_STEP), side = per + 1
  const vals = new Float64Array(side * side)
  const tilesAcross = Math.max(1, Math.ceil(size / WALL_TILE))
  const pos = new Map<number, number[]>(), nor = new Map<number, number[]>()
  // The lip's height and the foot's depth wander along the edge, from the ragged noise at a second seed.
  const seeds2 = plan.raggedSeeds.map(v => (v ^ 0x5bd1e9) & 0xffffff)
  const wander = (x: number, z: number): number => {
    const n = raggedNoise(x, z, size, plan.raggedCells, seeds2) / RAGGED_AMP
    return n < -1 ? -1 : n > 1 ? 1 : n
  }
  const reach = B * 0.7072 + RAGGED_AMP * plan.ragged + 1
  const cross: number[] = []
  const grad = (x: number, z: number): [number, number] => {
    const gx = leadEdgeAt(plan, x + 0.5, z) - leadEdgeAt(plan, x - 0.5, z)
    const gz = leadEdgeAt(plan, x, z + 0.5) - leadEdgeAt(plan, x, z - 0.5)
    const l = Math.sqrt(gx * gx + gz * gz)
    return l > 1e-9 ? [gx / l, gz / l] : [1, 0]
  }
  /** One end of a segment: its three vertices and their normals, from the end point alone so neighbours match. */
  const end = (x: number, z: number, p: number[], n: number[]): void => {
    // Toward the ice (where the edge distance grows).
    const [gx, gz] = grad(x, z)
    const w = wander(x, z)
    const lip = Math.min(WALL_LIP_MAX, Math.max(WALL_LIP_MIN, WALL_LIP + 0.2 * w))
    const foot = WALL_DOWN + 0.15 * w
    p.push(x + gx * WALL_BACK, sea - 0.02, z + gz * WALL_BACK, x, sea + lip, z, x - gx * 0.15, sea - foot, z - gz * 0.15)
    // Back row straight up; the lip blended toward up; the face outward over the water, tipped up a little.
    const lx = -0.6 * gx, lz = -0.6 * gz, ll = Math.sqrt(lx * lx + 1 + lz * lz)
    const fl = Math.sqrt(1 + WALL_FACE_TIP * WALL_FACE_TIP)
    n.push(0, 1, 0, lx / ll, 1 / ll, lz / ll, -gx / fl, WALL_FACE_TIP / fl, -gz / fl)
  }
  const segment = (x0: number, z0: number, x1: number, z1: number): void => {
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2
    const ti = Math.min(tilesAcross - 1, Math.max(0, Math.floor((mx + half) / WALL_TILE)))
    const tj = Math.min(tilesAcross - 1, Math.max(0, Math.floor((mz + half) / WALL_TILE)))
    const key = tj * tilesAcross + ti
    let p = pos.get(key), n = nor.get(key)
    if (!p || !n) { p = []; n = []; pos.set(key, p); nor.set(key, n) }
    // Always with the ice on the same hand, so every face is wound to look up and out: one wound the other way is
    // lit as if from below and shows as a beige patch in the lip.
    const [gx, gz] = grad(mx, mz)
    const turned = (x1 - x0) * gz - (z1 - z0) * gx < 0
    end(turned ? x1 : x0, turned ? z1 : z0, p, n)
    end(turned ? x0 : x1, turned ? z0 : z1, p, n)
  }
  for (let bj = 0; bj < nb; bj++) for (let bi = 0; bi < nb; bi++) {
    const k = bj * nb + bi
    if (plan.starts[k] === plan.starts[k + 1]) continue
    const x0 = -half + bi * B, z0 = -half + bj * B
    // A bucket wholly inside open water or wholly on ice has no edge in it.
    if (!(Math.abs(leadRawEdgeAt(plan, x0 + B / 2, z0 + B / 2)) <= reach)) continue
    yield
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) vals[j * side + i] = leadEdgeAt(plan, x0 + i * WALL_STEP, z0 + j * WALL_STEP)
    for (let j = 0; j < per; j++) for (let i = 0; i < per; i++) {
      const a = vals[j * side + i], b = vals[j * side + i + 1], c = vals[(j + 1) * side + i], d = vals[(j + 1) * side + i + 1]
      const xa = x0 + i * WALL_STEP, za = z0 + j * WALL_STEP
      cross.length = 0
      // Where the edge crosses each side of the cell: bottom, right, top, left.
      if ((a < 0) !== (b < 0)) cross.push(xa + WALL_STEP * a / (a - b), za)
      if ((b < 0) !== (d < 0)) cross.push(xa + WALL_STEP, za + WALL_STEP * b / (b - d))
      if ((c < 0) !== (d < 0)) cross.push(xa + WALL_STEP * c / (c - d), za + WALL_STEP)
      if ((a < 0) !== (c < 0)) cross.push(xa, za + WALL_STEP * a / (a - c))
      if (cross.length >= 4) segment(cross[0], cross[1], cross[2], cross[3])
      if (cross.length === 8) segment(cross[4], cross[5], cross[6], cross[7])
    }
  }
  const out: WallTile[] = []
  for (const [key, list] of pos) {
    yield
    const ti = key % tilesAcross, tj = (key - ti) / tilesAcross
    const segs = list.length / 18
    const idx = new Uint32Array(segs * 12)
    for (let s = 0; s < segs; s++) {
      // Per segment: end 0 then end 1, each A (back, under the ice), B (the lip), C (the foot under the sea).
      const a0 = s * 6, b0 = a0 + 1, c0 = a0 + 2, a1 = a0 + 3, b1 = a0 + 4, c1 = a0 + 5
      idx.set([a0, a1, b1, a0, b1, b0, b0, b1, c1, b0, c1, c0], s * 12)
    }
    out.push({ cx: -half + (ti + 0.5) * WALL_TILE, cz: -half + (tj + 0.5) * WALL_TILE, positions: Float32Array.from(list), normals: Float32Array.from(nor.get(key)!), indices: idx, triangles: segs * 4 })
  }
  return out
}

/** The nearest image offset of a wall tile to the camera, and whether it is in range: what the sea draws. */
export function wallTileImage(t: Pick<WallTile, 'cx' | 'cz'>, camX: number, camZ: number, size: number, range: number, out: { ox: number; oz: number }): boolean {
  out.ox = size * Math.round((camX - t.cx) / size); out.oz = size * Math.round((camZ - t.cz) / size)
  const dx = t.cx + out.ox - camX, dz = t.cz + out.oz - camZ
  return dx * dx + dz * dz <= range * range
}

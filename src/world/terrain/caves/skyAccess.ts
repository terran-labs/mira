/**
 * Sky access inside enclosed spaces (#715). The owner, 14 December 2026: "It should be
 * substantially darker at night, and darker still in caves. We need to come up with a
 * high-performance, good-looking mechanism to make caves darker the further you venture into them."
 *
 * Sky access `A` is a number from 0 to 1: 1 in open air, falling with the distance `d` walked along
 * the passage from the nearest opening to the sky. A through tunnel has two openings and is
 * brightest at both ends; a chamber behind a bend is darker than a straight bore of the same length.
 * The scene's sky light (the hemisphere light and the sky reflection, through the lighting context's
 * ambient occlusion), the night's starlight key and the fog's colour are multiplied by it
 * (src/world/sky/terminatorNodes.ts). Direct sun keeps its own shadowing and nothing emissive is
 * touched, so crystals, magma, glowing life and headlights become the light inside.
 *
 * How `d` is known everywhere: at world build every enclosed space (each cavern placement in
 * `data.caverns`: hillside caverns, through tunnels, spring outlets, sea caves and tide grottos,
 * volcano chambers, lava tubes; and each welded spring hood in `data.caves`) gets a small plan grid
 * in its own frame, through one `Enclosure` interface. Cells under open sky are the openings
 * (d = 0); `d` floods from them through the passage's covered cells by shortest path, so it is
 * measured along the passage, never through rock. Rock cells take the value of the nearest open
 * cell, so walls, roofs and the floor agree. Each cell also keeps the hill's height there (the
 * roof's top): a point above it is outside, on the hill, whatever lies under it.
 *
 * Plain numbers, no renderer: skyAccessNodes.ts packs the grids into one texture and reads it in the
 * shaders; tests read the same grids on the CPU through `skyAccessAt`.
 */
import type { TerrainData } from '../generate'
import { type CavernPlacement, centreline, chamberCentreS, floorAt, hasChamber, planDistance, toLocal, tunnelEndS } from './cavernShape'
import { cavernRoofAt } from './cavernVolume'
import { springCaveArchLean, springCaveMouthStyle, springCaveVaultSdf, springHoodBrowReach } from './hoodVolume'
import type { SpringCavePlacement } from '../springCaveLayout'
import { sampleGrid as sampleSurface } from '../surface'
import { ACCESS_CELL, ACCESS_SEALED, MAX_SIDE, ROCK_MARGIN, ROOF_SKIN, skyAccess, type AccessGrid } from './skyAccessParams'
export * from './skyAccessParams'

/**
 * Any enclosed space, as the grid builder needs it: a plan frame, an extent, and a query per plan
 * column. Every cave family is one of these (cavern placements and welded spring hoods today;
 * phase 4 burrows and branches add an adapter, never a special case in the builder).
 *
 * The frame: local `s` runs along (dirX, dirZ), `t` across it, world = origin + s * dir + t * (-dirZ, dirX).
 */
export interface Enclosure {
  x: number
  z: number
  dirX: number
  dirZ: number
  sMin: number
  sMax: number
  tMin: number
  tMax: number
  /** Height the roof values are kept relative to (half floats are finer near 0). */
  baseY: number
  /**
   * One plan column at local (s, t), world (wx, wz): whether it is open to the sky (an opening),
   * a passage under cover (air a vehicle or the camera can be in), or rock under cover; and the
   * roof's top there in world metres (a point above `roof - ROOF_SKIN` is outside, on the hill or the hood).
   */
  column(s: number, t: number, wx: number, wz: number, out: ColumnSample): void
}
export interface ColumnSample { kind: ColumnKind; roof: number }
export const enum ColumnKind { Open = 0, Passage = 1, Rock = 2 }

/** Where a grid sits and how big it is, known before it is built (for packing the texture up front). */
export interface GridFrame {
  x: number; z: number; dirX: number; dirZ: number
  s0: number; t0: number; ns: number; nt: number; baseY: number
  centreX: number; centreZ: number; radius: number
}

/** An enclosure's grid frame, without building it: a few multiplies. */
export function enclosureFrame(e: Enclosure): GridFrame {
  const ns = Math.min(MAX_SIDE, Math.ceil((e.sMax - e.sMin) / ACCESS_CELL) + 1)
  const nt = Math.min(MAX_SIDE, Math.ceil((e.tMax - e.tMin) / ACCESS_CELL) + 1)
  const sMid = (e.sMin + e.sMax) / 2, tMid = (e.tMin + e.tMax) / 2
  return {
    x: e.x, z: e.z, dirX: e.dirX, dirZ: e.dirZ, s0: e.sMin, t0: e.tMin, ns, nt, baseY: e.baseY,
    centreX: e.x + sMid * e.dirX - tMid * e.dirZ, centreZ: e.z + sMid * e.dirZ + tMid * e.dirX,
    radius: Math.hypot((e.sMax - e.sMin) / 2, (e.tMax - e.tMin) / 2) + ACCESS_CELL,
  }
}

/** Column queries between yields: a column costs tens of microseconds, so this stays near a millisecond. */
const COLUMN_STEP = 32
/** Heap pops between yields in the flood: about a millisecond on a phone. */
const FLOOD_STEP = 1500

/**
 * Build one enclosure's grid in steps (#715): it yields every `COLUMN_STEP` column queries and every
 * `FLOOD_STEP` cells of the flood, so `runSliced` can spread it over frames. The grid lands in
 * `out.grid` when the iterator finishes.
 */
export function* buildEnclosureGridSteps(e: Enclosure, out: { grid?: AccessGrid }): Generator<undefined, void, unknown> {
  const f = enclosureFrame(e)
  const { ns, nt, s0, t0 } = f
  const n = ns * nt
  const d = new Float32Array(n), roof = new Float32Array(n)
  const kind = new Uint8Array(n)
  const col: ColumnSample = { kind: ColumnKind.Open, roof: 0 }
  for (let j = 0; j < nt; j++) {
    const t = t0 + j * ACCESS_CELL
    for (let i = 0; i < ns; i++) {
      const s = s0 + i * ACCESS_CELL
      const wx = e.x + s * e.dirX - t * e.dirZ, wz = e.z + s * e.dirZ + t * e.dirX
      e.column(s, t, wx, wz, col)
      const k = j * ns + i
      kind[k] = col.kind
      roof[k] = col.roof - e.baseY
      // A long burrow's row is hundreds of column queries: yield inside it, not only between rows.
      if ((i & (COLUMN_STEP - 1)) === COLUMN_STEP - 1) yield
    }
    yield
  }
  // Shortest path from the openings through the passage (8-neighbour, Dijkstra on a binary heap).
  d.fill(Infinity)
  const heap = new MinHeap()
  for (let k = 0; k < n; k++) if (kind[k] === ColumnKind.Open) { d[k] = 0; heap.push(k, 0) }
  const DIAG = Math.SQRT2 * ACCESS_CELL
  let pops = 0
  while (heap.size > 0) {
    const k = heap.pop()
    const dk = d[k]
    const i = k % ns, j = (k - i) / ns
    for (let dj = -1; dj <= 1; dj++) {
      const jj = j + dj
      if (jj < 0 || jj >= nt) continue
      for (let di = -1; di <= 1; di++) {
        if (di === 0 && dj === 0) continue
        const ii = i + di
        if (ii < 0 || ii >= ns) continue
        const q = jj * ns + ii
        if (kind[q] !== ColumnKind.Passage) continue
        const nd = dk + (di !== 0 && dj !== 0 ? DIAG : ACCESS_CELL)
        if (nd < d[q]) { d[q] = nd; heap.push(q, nd) }
      }
    }
    if (++pops % FLOOD_STEP === 0) yield
  }
  for (let k = 0; k < n; k++) if (kind[k] === ColumnKind.Passage && !Number.isFinite(d[k])) d[k] = ACCESS_SEALED
  // Rock takes the value of the nearest open or passage cell (breadth-first, copying, never adding),
  // so a wall reads the passage beside it and no light travels through rock.
  let frontier: number[] = []
  const done = new Uint8Array(n)
  for (let k = 0; k < n; k++) if (kind[k] !== ColumnKind.Rock) { frontier.push(k); done[k] = 1 }
  while (frontier.length > 0) {
    const next: number[] = []
    for (const k of frontier) {
      const i = k % ns, j = (k - i) / ns
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj
        if (jj < 0 || jj >= nt) continue
        for (let di = -1; di <= 1; di++) {
          const ii = i + di
          if (ii < 0 || ii >= ns) continue
          const q = jj * ns + ii
          if (done[q]) continue
          done[q] = 1
          d[q] = d[k]
          next.push(q)
        }
      }
    }
    frontier = next
    yield
  }
  // A grid with no open or passage cell at all: leave it fully lit rather than black.
  for (let k = 0; k < n; k++) if (!Number.isFinite(d[k])) d[k] = 0
  out.grid = { ...f, d, roof }
}

/** Build one enclosure's grid now, in one go (tests and tools). */
export function buildEnclosureGrid(e: Enclosure): AccessGrid {
  const out: { grid?: AccessGrid } = {}
  const job = buildEnclosureGridSteps(e, out)
  while (!job.next().done) { /* each step does its own work */ }
  return out.grid!
}

/** The part of a phase 4 branch (#705, CavernBranch) the grid's extent needs. */
interface BranchExtent { startS: number; startT: number; dirS: number; dirT: number; length: number; halfWidth: number; pocketRadius?: number }

/** A cavern placement (data.caverns: hillside caverns, through tunnels, spring outlets, sea caves and tide grottos, volcano chambers, lava tubes). */
export function cavernEnclosure(data: TerrainData, c: CavernPlacement): Enclosure {
  const endS = Math.max(tunnelEndS(c), hasChamber(c) ? chamberCentreS(c) + c.chamberLong : 0)
  let tHalf = c.tunnelHalf * 1.25 + Math.abs(c.bend)
  if (hasChamber(c)) tHalf = Math.max(tHalf, Math.abs(centreline(c, chamberCentreS(c))) + c.chamberWide)
  let sMin = -c.apron - 2, sMax = endS + 4, tMin = -tHalf, tMax = tHalf
  // Side galleries and their dead-end pockets (#705 phase 4, c.branches): straight bores from
  // (startS, startT) along (dirS, dirT). planDistance already counts them as passage, so the flood
  // reaches a pocket only by walking the branch from the bore, and it ends up darker than the bore.
  // The grid only has to be wide enough to hold them.
  for (const b of (c as { branches?: readonly BranchExtent[] }).branches ?? []) {
    const reach = b.length + (b.pocketRadius ?? 0)
    const r = Math.max(b.halfWidth, b.pocketRadius ?? 0)
    for (const along of [0, reach]) {
      const bs = b.startS + b.dirS * along, bt = b.startT + b.dirT * along
      sMin = Math.min(sMin, bs - r); sMax = Math.max(sMax, bs + r)
      tMin = Math.min(tMin, bt - r); tMax = Math.max(tMax, bt + r)
    }
  }
  tMin -= ROCK_MARGIN; tMax += ROCK_MARGIN
  return {
    x: c.x, z: c.z, dirX: c.dirX, dirZ: c.dirZ, sMin, sMax, tMin, tMax, baseY: c.y,
    column(s, t, wx, wz, out) {
      // The hill as it was before the carve: the cavity lies under it.
      const top = cavernRoofAt(data, c, wx, wz)
      const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
      // The hill covers a column when it stands a crown's height over the floor there: the same rule
      // that places the portal ("where the hill first covers the tunnel's crown").
      const covered = top - floorAt(c, sc) > c.tunnelHeight * 0.85
      out.kind = !covered ? ColumnKind.Open : planDistance(c, s, t) < 0.5 ? ColumnKind.Passage : ColumnKind.Rock
      out.roof = top
    },
  }
}

/** Metres above the vault's ceiling the hood's own roof counts as rock: under its thinnest crown (hoodVolume.ts roofBase >= 2.2 m). */
const HOOD_ROOF = 1.5
/**
 * A welded spring cave hood (data.caves, hoodVolume.ts). Its frame runs into the hill (against the
 * stream's downhill direction). A column is passage where the vault is open a metre over its floor,
 * covered behind the brow's reach, and its roof is the vault's ceiling plus the hood's least crown,
 * or the hill where that stands higher.
 */
export function springHoodEnclosure(data: TerrainData, c: SpringCavePlacement): Enclosure {
  const lean = springCaveArchLean(c), style = springCaveMouthStyle(c)
  const maxHalf = Math.max(c.halfWidth, c.chamberRadius) + c.wallThick + ROCK_MARGIN
  const domeH = Math.max(c.archHeight * (1 + Math.abs(lean)), c.chamberHeight)
  return {
    // s = -lz (into the hill), t = lx: the hood's world = c + lx * (dirZ, -dirX) + lz * (dirX, dirZ).
    x: c.x, z: c.z, dirX: -c.dirX, dirZ: -c.dirZ,
    sMin: -(c.depthFront + 8), sMax: c.depthBack + c.wallThick + 4, tMin: -maxHalf, tMax: maxHalf, baseY: c.y,
    column(s, t, wx, wz, out) {
      const lx = t, lz = -s
      const hill = sampleSurface(data, data.heights, wx, wz)
      const open = springCaveVaultSdf(c, lx, lz, 1) < 0
      const covered = lz < springHoodBrowReach(c, lx, lean, style) - 0.3
      if (!covered) { out.kind = ColumnKind.Open; out.roof = hill; return }
      if (!open) { out.kind = ColumnKind.Rock; out.roof = hill; return }
      // The ceiling over this column: the first height above the floor where the vault closes.
      let ceiling = domeH
      for (let y = 1.25; y <= domeH + 1; y += 0.25) {
        if (springCaveVaultSdf(c, lx, lz, y) >= 0) { ceiling = y; break }
      }
      out.kind = ColumnKind.Passage
      out.roof = Math.max(c.y + ceiling + HOOD_ROOF, Math.min(hill, c.y + ceiling + HOOD_ROOF + 40))
    },
  }
}

/** Every enclosed space of a world: its cavern placements and its welded spring hoods. */
export function worldEnclosures(data: TerrainData): Enclosure[] {
  const out: Enclosure[] = []
  for (const c of data.caverns ?? []) out.push(cavernEnclosure(data, c))
  for (const c of data.caves ?? []) out.push(springHoodEnclosure(data, c))
  return out
}

/** Build one cavern's grid (kept for callers that have a placement in hand). */
export function buildAccessGrid(data: TerrainData, c: CavernPlacement): AccessGrid {
  return buildEnclosureGrid(cavernEnclosure(data, c))
}

/** Every enclosed space's grid for a world; none without caves. */
export function buildAccessGrids(data: TerrainData): AccessGrid[] {
  return worldEnclosures(data).map(buildEnclosureGrid)
}

/** Bilinear read of a grid layer at fractional cell (fi, fj), clamped to the grid. */
export function sampleGrid(g: AccessGrid, layer: Float32Array, fi: number, fj: number): number {
  fi = fi < 0 ? 0 : fi > g.ns - 1 ? g.ns - 1 : fi
  fj = fj < 0 ? 0 : fj > g.nt - 1 ? g.nt - 1 : fj
  const i0 = Math.min(Math.floor(fi), g.ns - 2 < 0 ? 0 : g.ns - 2), j0 = Math.min(Math.floor(fj), g.nt - 2 < 0 ? 0 : g.nt - 2)
  const i1 = Math.min(i0 + 1, g.ns - 1), j1 = Math.min(j0 + 1, g.nt - 1)
  const fx = fi - i0, fz = fj - j0
  const a = layer[j0 * g.ns + i0], b = layer[j0 * g.ns + i1], c = layer[j1 * g.ns + i0], e = layer[j1 * g.ns + i1]
  return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + e * fx) * fz
}

const _l = { s: 0, t: 0 }
/**
 * Passage distance at a point in tile metres, by one grid, as the shader reads it: 0 outside the
 * grid's plan or above the hill. Callers handle world wrap before this.
 */
export function gridDistanceAt(g: AccessGrid, x: number, y: number, z: number): number {
  toLocal({ x: g.x, z: g.z, dirX: g.dirX, dirZ: g.dirZ } as CavernPlacement, x, z, _l)
  const fi = (_l.s - g.s0) / ACCESS_CELL, fj = (_l.t - g.t0) / ACCESS_CELL
  if (fi < 0 || fj < 0 || fi > g.ns - 1 || fj > g.nt - 1) return 0
  const roof = sampleGrid(g, g.roof, fi, fj) + g.baseY
  if (y > roof - ROOF_SKIN) return 0
  return sampleGrid(g, g.d, fi, fj)
}

/** Sky access at a point from every grid: the darkest wins (grids do not overlap in practice). */
export function skyAccessAt(grids: readonly AccessGrid[], x: number, y: number, z: number, falloff: number, floor: number): number {
  let a = 1
  for (const g of grids) {
    const dx = x - g.centreX, dz = z - g.centreZ
    if (dx * dx + dz * dz > g.radius * g.radius) continue
    const v = skyAccess(gridDistanceAt(g, x, y, z), falloff, floor)
    if (v < a) a = v
  }
  return a
}

/** A minimal binary min-heap of cell indices keyed by distance (lazy deletion). */
class MinHeap {
  private readonly keys: number[] = []
  private readonly vals: number[] = []
  get size(): number { return this.keys.length }
  push(k: number, v: number): void {
    const keys = this.keys, vals = this.vals
    let i = keys.length
    keys.push(k); vals.push(v)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (vals[p] <= v) break
      keys[i] = keys[p]; vals[i] = vals[p]; i = p
    }
    keys[i] = k; vals[i] = v
  }
  pop(): number {
    const keys = this.keys, vals = this.vals
    const top = keys[0]
    const lastK = keys.pop()!, lastV = vals.pop()!
    if (keys.length > 0) {
      let i = 0
      const n = keys.length
      for (;;) {
        const l = 2 * i + 1, r = l + 1
        let m = i, mv = lastV
        if (l < n && vals[l] < mv) { m = l; mv = vals[l] }
        if (r < n && vals[r] < mv) { m = r; mv = vals[r] }
        if (m === i) break
        keys[i] = keys[m]; vals[i] = vals[m]; i = m
      }
      keys[i] = lastK; vals[i] = lastV
    }
    return top
  }
}

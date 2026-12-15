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
 * How `d` is known everywhere: at world build each cavern placement (hillside caverns, through
 * tunnels, spring outlets, sea caves and tide grottos, volcano chambers, lava tubes: everything in
 * `data.caverns`) gets a small plan grid in its own frame. Cells under open sky are the openings
 * (d = 0); `d` floods from them through the passage's covered cells by shortest path, so it is
 * measured along the passage, never through rock. Rock cells take the value of the nearest open
 * cell, so walls, roofs and the floor agree. Each cell also keeps the hill's height there (the
 * roof's top): a point above it is outside, on the hill, whatever lies under it.
 *
 * Plain numbers, no renderer: skyAccessNodes.ts packs the grids into one texture and reads it in the
 * shaders; tests read the same grids on the CPU through `skyAccessAt`.
 */
import type { TerrainData } from '../generate'
import { type CavernPlacement, centreline, chamberCentreS, floorAt, hasChamber, planDistance, toLocal, toWorld, tunnelEndS } from './cavernShape'
import { cavernRoofAt } from './cavernVolume'
import { ACCESS_CELL, ACCESS_SEALED, MAX_SIDE, ROCK_MARGIN, ROOF_SKIN, skyAccess, type AccessGrid } from './skyAccessParams'
export * from './skyAccessParams'

/** Build one cavern's grid. Runs once a world build, during covered preparation. */
export function buildAccessGrid(data: TerrainData, c: CavernPlacement): AccessGrid {
  const endS = Math.max(tunnelEndS(c), hasChamber(c) ? chamberCentreS(c) + c.chamberLong : 0)
  const sMin = -c.apron - 2, sMax = endS + 4
  let tHalf = c.tunnelHalf * 1.25 + Math.abs(c.bend)
  if (hasChamber(c)) tHalf = Math.max(tHalf, Math.abs(centreline(c, chamberCentreS(c))) + c.chamberWide)
  tHalf += ROCK_MARGIN
  const ns = Math.min(MAX_SIDE, Math.ceil((sMax - sMin) / ACCESS_CELL) + 1)
  const nt = Math.min(MAX_SIDE, Math.ceil((2 * tHalf) / ACCESS_CELL) + 1)
  const s0 = sMin, t0 = -tHalf
  const n = ns * nt
  const d = new Float32Array(n), roof = new Float32Array(n)
  // 0 open (under sky), 1 passage (carved and covered), 2 rock (covered, outside the carve)
  const kind = new Uint8Array(n)
  const w = { x: 0, z: 0 }
  for (let j = 0; j < nt; j++) {
    const t = t0 + j * ACCESS_CELL
    for (let i = 0; i < ns; i++) {
      const s = s0 + i * ACCESS_CELL
      toWorld(c, s, t, w)
      const top = cavernRoofAt(data, c, w.x, w.z)
      const k = j * ns + i
      roof[k] = top - c.y
      const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
      // The hill covers a cell when it stands a crown's height over the floor there: the same rule
      // that places the portal ("where the hill first covers the tunnel's crown").
      const covered = top - floorAt(c, sc) > c.tunnelHeight * 0.85
      const carved = planDistance(c, s, t) < 0.5
      kind[k] = !covered ? 0 : carved ? 1 : 2
    }
  }
  // Shortest path from the openings through the passage (8-neighbour, Dijkstra on a binary heap).
  d.fill(Infinity)
  const heap = new MinHeap(n)
  for (let k = 0; k < n; k++) if (kind[k] === 0) { d[k] = 0; heap.push(k, 0) }
  const DIAG = Math.SQRT2 * ACCESS_CELL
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
        if (kind[q] !== 1) continue
        const nd = dk + (di !== 0 && dj !== 0 ? DIAG : ACCESS_CELL)
        if (nd < d[q]) { d[q] = nd; heap.push(q, nd) }
      }
    }
  }
  for (let k = 0; k < n; k++) if (kind[k] === 1 && !Number.isFinite(d[k])) d[k] = ACCESS_SEALED
  // Rock takes the value of the nearest open or passage cell (breadth-first, copying, never adding),
  // so a wall reads the passage beside it and no light travels through rock.
  let frontier: number[] = []
  for (let k = 0; k < n; k++) if (kind[k] !== 2) frontier.push(k)
  const done = new Uint8Array(n)
  for (const k of frontier) done[k] = 1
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
  }
  // A grid with no open cell at all (should not happen): leave it fully lit rather than black.
  for (let k = 0; k < n; k++) if (!Number.isFinite(d[k])) d[k] = 0
  toWorld(c, (sMin + sMax) / 2, 0, w)
  const radius = Math.hypot((sMax - sMin) / 2, tHalf) + ACCESS_CELL
  return { x: c.x, z: c.z, dirX: c.dirX, dirZ: c.dirZ, s0, t0, ns, nt, baseY: c.y, centreX: w.x, centreZ: w.z, radius, d, roof }
}

/** Every cavern's grid for a world; none without caves. */
export function buildAccessGrids(data: TerrainData): AccessGrid[] {
  return (data.caverns ?? []).map(c => buildAccessGrid(data, c))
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
  constructor(_hint: number) {}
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

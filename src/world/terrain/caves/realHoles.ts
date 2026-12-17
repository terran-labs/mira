/**
 * Real holes, a reversible trial (#705, owner approval 17 December 2026: "Build the Mire and stacked
 * crossing trial"). Nothing in the game enables it: a scratch fixture calls `setRealHoleTrial`.
 *
 * A trial cavern is not carved. The heightfield keeps the hill. The cave owns whole 4 m terrain cells
 * where it changes the surface (its openings and collars) and one ring of plain cells round them;
 * the terrain gives those cells up in drawing and in collision, and the cave draws them instead:
 *
 *  - the cells it changes on a 1 m lattice split as the terrain splits its cells, so where the cave
 *    leaves the hill alone the lattice is the terrain's own surface, cut where the cave's rock is air
 *    at that surface (marching triangles: an irregular lip, not a preset shelf);
 *  - the ring as fans from each cell's centre, which lie wholly inside the terrain's two triangles of
 *    that cell and so are its surface exactly, and whose outer edges carry only the 4 m corners.
 *
 * The ring's outer edges are the canonical loop: the terrain's and the cave's surfaces meet there on the
 * same vertices, heights and normals, with no T-junction and no overlap.
 */
import type { TerrainData } from '../generate'
import { FLOOR_LIFT, type CavernPlacement, type RockSample, floorAt, planDistance, rockField, toLocal, toWorld } from './cavernShape'

/** Which caverns the trial opens, by index in `data.caverns`, and whether it adds the stacked crossing. */
export interface RealHoleTrial { caverns: readonly number[]; crossing: boolean; crossingFloor?: number }
let trial: RealHoleTrial | null = null
/** Scratch fixtures only. Null turns the trial off. */
export function setRealHoleTrial(t: RealHoleTrial | null): void { trial = t }
export function realHoleTrial(): RealHoleTrial | null { return trial }

/** What the trial did to a world. */
export interface RealHoleState {
  /** 1 for every terrain cell (iz * (n - 1) + ix) a trial cavern owns. */
  owned: Uint8Array
  /** The trial caverns, by index in data.caverns. */
  caverns: number[]
  /** Per trial cavern, its skin. */
  skins: Map<number, HoleSkin>
}
const states = new WeakMap<TerrainData, RealHoleState>()
export function realHoleState(data: TerrainData): RealHoleState | null { return states.get(data) ?? null }

/** The surface the terrain draws, on its own triangle split. */
export function terrainSurfaceAt(data: TerrainData, x: number, z: number): number {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  let gx = (x + half) / cell, gz = (z + half) / cell
  gx = gx < 0 ? 0 : gx > n - 1.0001 ? n - 1.0001 : gx
  gz = gz < 0 ? 0 : gz > n - 1.0001 ? n - 1.0001 : gz
  const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz
  const i = iz * n + ix, h = data.heights
  return fx + fz <= 1
    ? h[i] + (h[i + 1] - h[i]) * fx + (h[i + n] - h[i]) * fz
    : h[i + n + 1] + (h[i + n] - h[i + n + 1]) * (1 - fx) + (h[i + 1] - h[i + n + 1]) * (1 - fz)
}

/** The terrain's vertex normal at grid vertex (ix, iz): central differences, as the terrain shades. */
function gridNormal(data: TerrainData, ix: number, iz: number, out: number[], o: number): void {
  const n = data.resolution, h = data.heights, c = data.cell
  const xm = Math.max(0, ix - 1), xp = Math.min(n - 1, ix + 1), zm = Math.max(0, iz - 1), zp = Math.min(n - 1, iz + 1)
  const dx = (h[iz * n + xp] - h[iz * n + xm]) / ((xp - xm) * c)
  const dz = (h[zp * n + ix] - h[zm * n + ix]) / ((zp - zm) * c)
  const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz)
  out[o] = -dx * inv; out[o + 1] = inv; out[o + 2] = -dz * inv
}
/** The terrain's normal at (x, z): its vertex normals blended over the triangle, then normalised. */
export function terrainNormalAt(data: TerrainData, x: number, z: number, out: number[] = [0, 0, 0], o = 0): number[] {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  const gx = (x + half) / cell, gz = (z + half) / cell
  const ix = Math.min(n - 2, Math.max(0, Math.floor(gx))), iz = Math.min(n - 2, Math.max(0, Math.floor(gz)))
  const fx = gx - ix, fz = gz - iz
  const a = [0, 0, 0], b = [0, 0, 0], d = [0, 0, 0]
  let wa: number, wb: number, wd: number
  if (fx + fz <= 1) { gridNormal(data, ix, iz, a, 0); gridNormal(data, ix + 1, iz, b, 0); gridNormal(data, ix, iz + 1, d, 0); wa = 1 - fx - fz; wb = fx; wd = fz }
  else { gridNormal(data, ix + 1, iz + 1, a, 0); gridNormal(data, ix, iz + 1, b, 0); gridNormal(data, ix + 1, iz, d, 0); wa = fx + fz - 1; wb = 1 - fx; wd = 1 - fz }
  let x0 = a[0] * wa + b[0] * wb + d[0] * wd, y0 = a[1] * wa + b[1] * wb + d[1] * wd, z0 = a[2] * wa + b[2] * wb + d[2] * wd
  const inv = 1 / Math.hypot(x0, y0, z0)
  out[o] = x0 * inv; out[o + 1] = y0 * inv; out[o + 2] = z0 * inv
  return out
}

/** The cave's rock field at the terrain's surface: negative where the cave opens the surface (metres). */
export function surfaceField(data: TerrainData, c: CavernPlacement, x: number, z: number, dy = 0, sample: RockSample = { value: 0, skin: 0 }): number {
  const local = toLocal(c, x, z, { s: 0, t: 0 })
  const h = terrainSurfaceAt(data, x, z)
  const v = rockField(c, local.s, local.t, h + dy, h, sample).value
  // Ground at or below the tunnel's floor is ground, not an opening: in front of a mouth the hill falls
  // away under the floor's height, the tunnel's profile is air over it, and cutting it would leave
  // nothing under a wheel (measured: Mire 944053 cavern 2, 2 to 6 m before its east mouth).
  if (dy <= 0 && h + dy <= floorAt(c, local.s) + FLOOR_LIFT) return v > 0.01 ? v : 0.01
  return v
}

const LATTICE = 4
/** How far above and below the surface a cell is probed for rock that stands proud or air that opens it. */
const PROBE = 0.05

/** Whether the cave changes the surface anywhere in cell (ix, iz), probed on its 1 m lattice. */
function cellChanged(data: TerrainData, c: CavernPlacement, ix: number, iz: number, sample: RockSample): boolean {
  const cell = data.cell, half = data.size / 2
  const x0 = -half + ix * cell, z0 = -half + iz * cell
  const local = { s: 0, t: 0 }
  toLocal(c, x0 + cell / 2, z0 + cell / 2, local)
  if (planDistance(c, local.s, local.t) > 14) return false
  for (let j = 0; j <= LATTICE; j++) for (let i = 0; i <= LATTICE; i++) {
    const x = x0 + i * cell / LATTICE, z = z0 + j * cell / LATTICE
    if (surfaceField(data, c, x, z, -PROBE, sample) < 0) return true // air under the surface: an opening
    if (surfaceField(data, c, x, z, PROBE, sample) > 0) return true // rock over the surface: a collar
  }
  return false
}

export interface HoleSkin {
  /** World positions, normals (the terrain's), and triangle indices. */
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  /** Cells with the 1 m lattice, and the ring cells drawn as fans. */
  changedCells: number
  ringCells: number
  /** The loop: grid vertex index pairs of every edge the cave's cells share with the terrain's. */
  loopEdges: Uint32Array
}

/** Own the cells cavern `c` changes and one ring round them; build the skin that replaces them. */
export function buildHoleSkin(data: TerrainData, c: CavernPlacement, owned: Uint8Array): HoleSkin {
  const n = data.resolution, cells = n - 1, cell = data.cell, half = data.size / 2
  const g = c.ground
  const sample: RockSample = { value: 0, skin: 0 }
  const changed = new Uint8Array(cells * cells)
  const ix0 = Math.max(0, g.ix0), iz0 = Math.max(0, g.iz0)
  const ix1 = Math.min(cells - 1, g.ix0 + g.nx - 2), iz1 = Math.min(cells - 1, g.iz0 + g.nz - 2)
  let changedCells = 0
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    if (cellChanged(data, c, ix, iz, sample)) { changed[iz * cells + ix] = 1; changedCells++ }
  }
  const mine = new Uint8Array(cells * cells)
  let ringCells = 0
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    if (!changed[iz * cells + ix]) continue
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const jx = ix + dx, jz = iz + dz
      if (jx < 0 || jz < 0 || jx >= cells || jz >= cells) continue
      mine[jz * cells + jx] = 1
    }
  }
  for (let i = 0; i < mine.length; i++) if (mine[i]) { owned[i] = 1; if (!changed[i]) ringCells++ }

  const pos: number[] = [], nor: number[] = [], idx: number[] = []
  const keyed = new Map<string, number>()
  const nScratch = [0, 0, 0]
  const vertex = (x: number, z: number): number => {
    const key = `${Math.round(x * 1024)},${Math.round(z * 1024)}`
    const known = keyed.get(key)
    if (known !== undefined) return known
    const v = pos.length / 3
    pos.push(x, terrainSurfaceAt(data, x, z), z)
    terrainNormalAt(data, x, z, nScratch, 0)
    nor.push(nScratch[0], nScratch[1], nScratch[2])
    keyed.set(key, v)
    return v
  }
  const fieldAt = new Map<number, number>()
  const valueOf = (v: number) => {
    let f = fieldAt.get(v)
    if (f === undefined) { f = surfaceField(data, c, pos[v * 3], pos[v * 3 + 2], 0, sample); fieldAt.set(v, f) }
    return f
  }
  /** Where an edge's field crosses zero, as a new vertex on the terrain's surface (kept off the ends). */
  const cross = (a: number, b: number): number => {
    // The field is far from linear near the lip (a smooth minimum): find its zero on the edge by
    // bisection, kept off the ends so no sliver forms.
    const ax = pos[a * 3], az = pos[a * 3 + 2], bx = pos[b * 3], bz = pos[b * 3 + 2]
    const fa = valueOf(a)
    let lo = 0, hi = 1
    for (let k = 0; k < 12; k++) {
      const m = (lo + hi) / 2
      const fm = surfaceField(data, c, ax + (bx - ax) * m, az + (bz - az) * m, 0, sample)
      if ((fm >= 0) === (fa >= 0)) lo = m; else hi = m
    }
    let t = (lo + hi) / 2
    t = t < 0.02 ? 0.02 : t > 0.98 ? 0.98 : t
    return vertex(ax + (bx - ax) * t, az + (bz - az) * t)
  }
  /** Keep the part of triangle (a, b, d) where the rock is at the surface (field >= 0). */
  const clipped = (a: number, b: number, d: number) => {
    const ins = [a, b, d].map(v => valueOf(v) >= 0)
    const count = ins.filter(Boolean).length
    if (count === 3) { idx.push(a, b, d); return }
    if (count === 0) return
    const tri = [a, b, d]
    // Rotate so the odd one out is first.
    const odd = count === 1 ? ins.indexOf(true) : ins.indexOf(false)
    const p = tri[odd], q = tri[(odd + 1) % 3], r = tri[(odd + 2) % 3]
    const pq = cross(p, q), pr = cross(p, r)
    if (count === 1) idx.push(p, pq, pr)
    else { idx.push(pq, q, r); idx.push(pq, r, pr) }
  }
  for (let iz = iz0 - 1; iz <= iz1 + 1; iz++) for (let ix = ix0 - 1; ix <= ix1 + 1; ix++) {
    if (ix < 0 || iz < 0 || ix >= cells || iz >= cells || !mine[iz * cells + ix]) continue
    const x0 = -half + ix * cell, z0 = -half + iz * cell
    if (changed[iz * cells + ix]) {
      const step = cell / LATTICE
      for (let j = 0; j < LATTICE; j++) for (let i = 0; i < LATTICE; i++) {
        const a = vertex(x0 + i * step, z0 + j * step), b = vertex(x0 + (i + 1) * step, z0 + j * step)
        const d = vertex(x0 + i * step, z0 + (j + 1) * step), e = vertex(x0 + (i + 1) * step, z0 + (j + 1) * step)
        // The terrain's split of a cell (mesh.ts, sampler.ts): (a, d, b) and (b, d, e).
        clipped(a, d, b); clipped(b, d, e)
      }
    } else {
      // A ring cell: a fan from its centre through every vertex on its edges, so it shares the
      // lattice points of a changed neighbour and only the corners with the terrain.
      const ring: number[] = []
      const edge = (fx0: number, fz0: number, fx1: number, fz1: number, nx: number, nz: number) => {
        const neighbourChanged = nx >= 0 && nz >= 0 && nx < cells && nz < cells && changed[nz * cells + nx] === 1
        const steps = neighbourChanged ? LATTICE : 1
        for (let k = 0; k < steps; k++) {
          const t = k / steps
          ring.push(vertex(x0 + (fx0 + (fx1 - fx0) * t) * cell, z0 + (fz0 + (fz1 - fz0) * t) * cell))
        }
      }
      edge(0, 0, 1, 0, ix, iz - 1); edge(1, 0, 1, 1, ix + 1, iz); edge(1, 1, 0, 1, ix, iz + 1); edge(0, 1, 0, 0, ix - 1, iz)
      const centre = vertex(x0 + cell / 2, z0 + cell / 2)
      for (let k = 0; k < ring.length; k++) {
        const p = ring[k], q = ring[(k + 1) % ring.length]
        // Winding to match the lattice (upward faces): centre, next, this.
        idx.push(centre, q, p)
      }
    }
  }
  // The loop: edges of the cave's cells whose other side is the terrain's.
  const loop: number[] = []
  for (let iz = 0; iz < cells; iz++) for (let ix = 0; ix < cells; ix++) {
    if (!mine[iz * cells + ix]) continue
    const v = (x: number, z: number) => z * n + x
    if (iz === 0 || !mine[(iz - 1) * cells + ix]) loop.push(v(ix, iz), v(ix + 1, iz))
    if (ix === cells - 1 || !mine[iz * cells + ix + 1]) loop.push(v(ix + 1, iz), v(ix + 1, iz + 1))
    if (iz === cells - 1 || !mine[(iz + 1) * cells + ix]) loop.push(v(ix + 1, iz + 1), v(ix, iz + 1))
    if (ix === 0 || !mine[iz * cells + ix - 1]) loop.push(v(ix, iz + 1), v(ix, iz))
  }
  return {
    positions: Float32Array.from(pos), normals: Float32Array.from(nor), indices: Uint32Array.from(idx),
    changedCells, ringCells, loopEdges: Uint32Array.from(loop),
  }
}

/**
 * The stacked crossing: a second through-tunnel across `base`, square to it, its floor `floor` metres
 * up, from where the hill falls to that height on one side to where it does on the other.
 */
export function crossingFixture(data: TerrainData, base: CavernPlacement, floor: number): CavernPlacement | null {
  const dirX = -base.dirZ, dirZ = base.dirX
  const cx = base.centreX, cz = base.centreZ
  const edge = (sign: number): number | null => {
    for (let d = 2; d < 200; d += 1) if (terrainSurfaceAt(data, cx + sign * dirX * d, cz + sign * dirZ * d) <= floor + 0.5) return d
    return null
  }
  const back = edge(-1), ahead = edge(1)
  if (back === null || ahead === null) return null
  const length = back + ahead
  const x = cx - dirX * back, z = cz - dirZ * back
  const out: CavernPlacement = {
    ...base, x, z, y: floor, exitY: floor, dirX, dirZ, length, bend: 0,
    portal: 3, exitPortal: length - 5.5, apron: 10, exitApron: 10,
    centreX: cx, centreZ: cz, clearRadius: length / 2 + 12,
    seed: (base.seed ^ 0x5a5a5a) >>> 0, branches: undefined, hasCrystals: false, chamberS: length,
  }
  void toWorld
  return out
}

/** The pre-carve patch a cavern placement carries, read from the heightfield as it stands (no carve). */
function capturePatch(data: TerrainData, c: CavernPlacement, reach: number): void {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  const ix0 = Math.max(0, Math.floor((c.centreX - reach + half) / cell)), ix1 = Math.min(n - 1, Math.ceil((c.centreX + reach + half) / cell))
  const iz0 = Math.max(0, Math.floor((c.centreZ - reach + half) / cell)), iz1 = Math.min(n - 1, Math.ceil((c.centreZ + reach + half) / cell))
  const nx = ix1 - ix0 + 1, nz = iz1 - iz0 + 1
  const heights = new Float32Array(nx * nz), volcanic = new Float32Array(nx * nz)
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    heights[(iz - iz0) * nx + ix - ix0] = data.heights[iz * n + ix]
    volcanic[(iz - iz0) * nx + ix - ix0] = data.volcanic[iz * n + ix]
  }
  c.ground = { ix0, iz0, nx, nz, heights, volcanic }
}

/**
 * Apply the trial to a freshly generated world: put the hill back over each trial cavern (its pre-carve
 * patch), add the stacked crossing, and give each its cells and skin. Returns null with the trial off.
 */
export function applyRealHoleTrial(data: TerrainData): RealHoleState | null {
  const t = trial
  if (!t || !data.caverns) return null
  const n = data.resolution
  const chosen: number[] = []
  for (const i of t.caverns) {
    const c: CavernPlacement | undefined = data.caverns[i]
    if (!c) continue
    const g: CavernPlacement['ground'] = c.ground
    for (let iz = 0; iz < g.nz; iz++) for (let ix = 0; ix < g.nx; ix++) {
      const at = (g.iz0 + iz) * n + g.ix0 + ix
      data.heights[at] = g.heights[iz * g.nx + ix]
      data.volcanic[at] = g.volcanic[iz * g.nx + ix]
    }
    c.realHole = true
    chosen.push(i)
  }
  if (t.crossing && chosen.length > 0) {
    const base = data.caverns[chosen[0]]
    const floor = t.crossingFloor ?? Math.max(base.y, base.exitY ?? base.y) + base.tunnelHeight + 6.5
    const x = crossingFixture(data, base, floor)
    if (x) {
      capturePatch(data, x, x.clearRadius + 30)
      x.realHole = true
      data.caverns.push(x)
      chosen.push(data.caverns.length - 1)
    }
  }
  const owned = new Uint8Array((n - 1) * (n - 1))
  const skins = new Map<number, HoleSkin>()
  for (const i of chosen) skins.set(i, buildHoleSkin(data, data.caverns[i], owned))
  const state: RealHoleState = { owned, caverns: chosen, skins }
  states.set(data, state)
  return state
}

/** What `supportBelow` found: the ground's height and where it came from. */
export interface Support { y: number; kind: 'exterior' | 'cave' | 'none' }

/**
 * The highest ground at or just below height `y` at (x, z) on a world with real holes, from the
 * terrain's heights and the trial caves' own shapes, on the CPU, whether or not a cave's collider
 * is built: the terrain's surface unless the cave opens it there, and the floor of any trial tunnel
 * whose plan holds the point. `h` is the terrain's height there. `kind` 'none' only where neither
 * applies (the exterior's height is still returned, so callers keep their old answer).
 */
export function supportBelowAt(data: TerrainData, x: number, y: number, z: number, h: number): Support {
  const state = states.get(data)
  if (!state) return { y: h, kind: 'exterior' }
  const tol = 0.5
  let best = -Infinity, kind: Support['kind'] = 'none'
  let opened = false
  const local = { s: 0, t: 0 }
  for (const i of state.caverns) {
    const c = data.caverns![i]
    toLocal(c, x, z, local)
    const pd = planDistance(c, local.s, local.t)
    if (pd > c.clearRadius) continue
    if (pd <= 0) {
      const floor = floorAt(c, local.s) + FLOOR_LIFT
      if (floor <= y + tol && floor > best) { best = floor; kind = 'cave' }
    }
    if (pd < 14 && surfaceField(data, c, x, z) < 0) opened = true
  }
  if (!opened && h <= y + tol && h > best) { best = h; kind = 'exterior' }
  return best > -Infinity ? { y: best, kind } : { y: h, kind: 'none' }
}

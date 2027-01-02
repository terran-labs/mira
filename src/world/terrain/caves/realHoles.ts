/**
 * Real terrain openings & stacked-crossing support (#705, owner approved general rollout).
 *
 * Eligible dry caverns (hillside caverns, through-tunnels, burrows, dry volcano chambers/lava tubes,
 * and Alpine cliff shelters) keep their hill uncarved in `data.heights` while owning whole 4 m
 * terrain cells where they open the surface plus a 2-cell ring of plain cells round them.
 * The terrain gives those cells up in drawing (via terrainInsets.ts -> clipmap ring index cuts,
 * far RTIN cell omission, and chunked fallback) and in collision (collider.ts chunked
 * heightfield/trimesh colliders), and each cavern draws its cut cells through the clipmap's own
 * ground material:
 *
 *  - changed cells on a 1 m lattice split identically to the terrain, cut where the combined rock
 *    field is air at the surface (12-step bisection marching triangles: an irregular geological
 *    lip, never a preset shelf);
 *  - inner ring (1 cell out) as fans from each cell's centre, sharing 1 m lattice points with
 *    changed neighbours and only the 4 m corners with outer cells;
 *  - outer ring (2 cells out) as plain 2-triangle 4 m terrain cells so every corner of every
 *    changed cell has clipmap sink level >= 2 across both 1-2 m and 4 m clipmap rings, while the
 *    outer boundary loop carries only the 4 m corners. A finer clipmap ring has vertices between
 *    those corners, so the drawn mesh runs on under the ground there (`borderStrip`, #1383).
 *
 * Flooded/liquid caverns (submerged sea/lake caves, coastal tide-grottos and magma-pool chambers)
 * remain on their carved heightfield path so `liquidBodyAt`, water/lava buoyancy and
 * underwater fog stay untouched. `setRealHoleTrial` remains available for
 * explicit cavern selection, stacked-crossing test fixtures, or opt-out in tests.
 */
import type { TerrainData } from '../generate'
import { wrapDelta } from '../../../../shared/wrap'
import { CAVERN_REACH, FLOOR_LIFT, type CavernPlacement, type RockSample, springBed, floorAt, outsidePlanReach, planDistance, planReachBoxes, rockField, toLocal } from './cavernShape'
import { deepFloorUnder, deepRoofAt, deepStaysUnder } from './deep/deepPlan'
import { isSeaCavern } from './seaCaveLayout'
import type { InsetCells } from './cavernVolume'

/** Which caverns a test override opens, by index in `data.caverns`, and whether it adds the stacked crossing. */
export interface RealHoleTrial { caverns: readonly number[]; crossing: boolean; crossingFloor?: number }
let trial: RealHoleTrial | null = null
/** Tests and fixtures: override default general rollout (pass `{ caverns: [], crossing: false }` to disable). */
export function setRealHoleTrial(t: RealHoleTrial | null): void { trial = t }
export function realHoleTrial(): RealHoleTrial | null {
  if (trial !== null) return trial
  const hooked = (globalThis as { __miraRealHoleTrial?: RealHoleTrial | null }).__miraRealHoleTrial
  return hooked ?? null
}

/**
 * Whether a cavern placement is eligible for default-ON real cut terrain openings (#705).
 * Excludes sea/lake caves & coastal
 * tide-grottos (flooded floors where `liquidBodyAt` reads `data.heights`), and volcano chambers
 * containing interior magma pools.
 */
export function isRealHoleEligible(c: CavernPlacement): boolean {
  if (isSeaCavern(c)) return false
  if (c.magmaPool) return false
  return true
}

/** What the trial did to a world. */
export interface RealHoleState {
  /** 1 for every terrain cell (iz * (n - 1) + ix) a trial cavern owns. */
  owned: Uint8Array
  /** The trial caverns, by index in data.caverns. */
  caverns: number[]
  /** Per trial cavern, its skin (disjoint cell ownership across overlapping trial caverns). */
  skins: Map<number, HoleSkin>
}
export interface SerializedRealHoleState {
  owned: Uint8Array
  caverns: number[]
  skins: Array<[number, HoleSkin]>
}

export function serializeRealHoleState(state: RealHoleState): SerializedRealHoleState {
  return {
    owned: state.owned,
    caverns: state.caverns,
    skins: [...state.skins.entries()],
  }
}

export function realHoleTransfers(serialized: SerializedRealHoleState): Transferable[] {
  const out: Transferable[] = [serialized.owned.buffer]
  for (const [, skin] of serialized.skins) {
    out.push(
      skin.positions.buffer,
      skin.normals.buffer,
      skin.indices.buffer,
      skin.boundaryVertices.buffer,
      skin.loopEdges.buffer,
      skin.rimEdges.buffer,
      skin.insetCells.cells.buffer,
    )
  }
  return out
}

export function adoptRealHoleState(data: TerrainData, serialized: SerializedRealHoleState): RealHoleState {
  const state: RealHoleState = {
    owned: serialized.owned,
    caverns: serialized.caverns,
    skins: new Map(serialized.skins),
  }
  states.set(data, state)
  return state
}

const states = new WeakMap<TerrainData, RealHoleState>()
export function realHoleState(data: TerrainData): RealHoleState | null { return states.get(data) ?? null }

/** The surface the terrain draws, on its own triangle split. */
export function terrainSurfaceAt(data: TerrainData, x: number, z: number): number {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  let gx = (x + half) / cell, gz = (z + half) / cell
  gx = !Number.isFinite(gx) || gx < 0 ? 0 : gx > n - 1.0001 ? n - 1.0001 : gx
  gz = !Number.isFinite(gz) || gz < 0 ? 0 : gz > n - 1.0001 ? n - 1.0001 : gz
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
  let gx = (x + half) / cell, gz = (z + half) / cell
  gx = !Number.isFinite(gx) || gx < 0 ? 0 : gx > n - 1.0001 ? n - 1.0001 : gx
  gz = !Number.isFinite(gz) || gz < 0 ? 0 : gz > n - 1.0001 ? n - 1.0001 : gz
  const ix = Math.floor(gx), iz = Math.floor(gz)
  const fx = gx - ix, fz = gz - iz
  const a = [0, 0, 0], b = [0, 0, 0], d = [0, 0, 0]
  let wa: number, wb: number, wd: number
  if (fx + fz <= 1) { gridNormal(data, ix, iz, a, 0); gridNormal(data, ix + 1, iz, b, 0); gridNormal(data, ix, iz + 1, d, 0); wa = 1 - fx - fz; wb = fx; wd = fz }
  else { gridNormal(data, ix + 1, iz + 1, a, 0); gridNormal(data, ix, iz + 1, b, 0); gridNormal(data, ix + 1, iz, d, 0); wa = fx + fz - 1; wb = 1 - fx; wd = 1 - fz }
  const x0 = a[0] * wa + b[0] * wb + d[0] * wd, y0 = a[1] * wa + b[1] * wb + d[1] * wd, z0 = a[2] * wa + b[2] * wb + d[2] * wd
  const len = Math.hypot(x0, y0, z0)
  if (!Number.isFinite(len) || len < 1e-12) { out[o] = 0; out[o + 1] = 1; out[o + 2] = 0; return out }
  const inv = 1 / len
  out[o] = x0 * inv; out[o + 1] = y0 * inv; out[o + 2] = z0 * inv
  return out
}

const fieldLocal = { s: 0, t: 0 }
/** The least field of ground at or below a cave's floor (m): ground, not an opening. */
const FLOOR_FIELD = 0.01

/** The cave's rock field at the terrain's surface: negative where the cave opens the surface (metres). */
export function surfaceField(data: TerrainData, c: CavernPlacement, x: number, z: number, dy = 0, sample: RockSample = { value: 0, skin: 0 }): number {
  toLocal(c, x, z, fieldLocal)
  const h = terrainSurfaceAt(data, x, z)
  const v = rockField(c, fieldLocal.s, fieldLocal.t, h + dy, h, sample).value
  // Ground at or below the tunnel's floor is ground, not an opening: in front of a mouth the hill falls
  // away under the floor's height, the tunnel's profile is air over it, and cutting it would leave
  // nothing under a wheel (measured: Mire 944053 cavern 2, 2 to 6 m before its east mouth).
  if (dy <= 0 && h + dy <= floorAt(c, fieldLocal.s, fieldLocal.t) + FLOOR_LIFT) return v > FLOOR_FIELD ? v : FLOOR_FIELD
  return v
}

/** Combined surface field across multiple trial caverns: negative wherever any cavern opens the surface. */
function combinedSurfaceField(data: TerrainData, caverns: readonly CavernPlacement[], x: number, z: number, dy = 0, sample: RockSample = { value: 0, skin: 0 }): number {
  let best = Infinity
  for (let k = 0; k < caverns.length; k++) {
    const v = surfaceField(data, caverns[k], x, z, dy, sample)
    if (v < best) best = v
  }
  return best
}

const LATTICE = 4
/** Sub-cell lattice divisions keeping a 1 m cave-lip bisection spacing across 4 m (4) and 2 m (2) cells. */
const latticeFor = (cell: number): number => Math.max(2, Math.min(LATTICE, Math.round(cell)))
/** Depth below the surface to probe for air. */
const PROBE = 0.05
/**
 * Plain-cell ring width around changed cells: 2 cells ensures every corner of every changed cell
 * reaches clipmap sink level >= 2, keeping openings cut across both 1-2 m and 4 m clipmap rings.
 */
export const HOLE_RING_WIDTH = 2

/** Whether the cave changes the surface anywhere in cell (ix, iz), probed on its 1 m lattice. */
function cellChanged(
  data: TerrainData,
  c: CavernPlacement,
  ix: number,
  iz: number,
  sample: RockSample,
  minCaveY: number,
  maxCaveY: number,
  solidRow: Int32Array,
): boolean {
  const n = data.resolution, cell = data.cell, half = data.size / 2, h = data.heights
  const i0 = iz * n + ix
  const h00 = h[i0], h10 = h[i0 + 1], h01 = h[i0 + n], h11 = h[i0 + n + 1]
  const lo = Math.min(h00, h10, h01, h11), hi = Math.max(h00, h10, h01, h11)
  if (lo > maxCaveY || hi < minCaveY) return false
  const x0 = -half + ix * cell, z0 = -half + iz * cell
  const local = { s: 0, t: 0 }
  toLocal(c, x0 + cell / 2, z0 + cell / 2, local)
  // A great cave runs under far more land than it opens. Where ten metres of rock stand over every room nearby, no relief of its roof comes through (#1999).
  if (c.deep && deepStaysUnder(c.deep, local.s, local.t, 14 + cell, lo - 10)) return false
  if (planDistance(c, local.s, local.t) > 14) return false
  const lattice = latticeFor(cell)
  // Only a complete negative scan proves a shared edge solid. A cell
  // rejected by its bounds or cut short on a hit leaves no such proof.
  // Whole metre cells give identical coordinates from either neighbour.
  const reuse = Number.isInteger(cell) && Number.isInteger(data.size)
  const left = reuse && ix > 0 && solidRow[ix - 1] === iz + 1 ? 1 : 0
  const top = reuse && iz > 0 && solidRow[ix] === iz ? 1 : 0
  for (let j = top; j <= lattice; j++) for (let i = left; i <= lattice; i++) {
    const x = x0 + i * cell / lattice, z = z0 + j * cell / lattice
    // Since #1383 rockField ends with smoothMin(ground - y, cavity, ...).
    // It can only cut the hill. Above it the result is always negative, and
    // at or below the floor surfaceField clamps both tests to solid ground.
    toLocal(c, x, z, local)
    const h = terrainSurfaceAt(data, x, z)
    const floor = floorAt(c, local.s, local.t) + FLOOR_LIFT
    if (h <= floor) continue
    const under = h - PROBE <= floor ? FLOOR_FIELD : rockField(c, local.s, local.t, h - PROBE, h, sample).value
    if (under < 0) return true // air under the surface: an opening
    // Land less than PROBE over the cave's floor reads as floor from there, and is cut all the same. Taken for untouched,
    // such a cell kept its edge beside a neighbour cut under, and the grass hung 5 to 7 cm over the floor of a mouth (#817).
    if (under <= FLOOR_FIELD && rockField(c, local.s, local.t, h, h, sample).value < 0) return true
  }
  solidRow[ix] = iz + 1
  return false
}

function cavernYBounds(c: CavernPlacement): [number, number] {
  const yLo = Math.min(c.y, c.exitY ?? c.y) - 10
  let yHi = Math.max(c.y, c.exitY ?? c.y) + Math.max(c.tunnelHeight, c.chamberHeight) + 14
  // A chimney can reach well above the chamber. Skipping its high cells leaves
  // an uncut terrain triangle over a shaft that shows open sky from below.
  if (c.skylights) {
    for (let i = 0; i < c.skylights.length; i++) {
      const rim = c.skylights[i].rimY + 6
      if (rim > yHi) yHi = rim
    }
  }
  return [yLo, yHi]
}

export interface HoleSkin {
  /** World positions, normals (the terrain's), and triangle indices. */
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  /** 1 for vertices lying on the outer canonical 4 m perimeter loop shared with surrounding terrain. */
  boundaryVertices: Uint8Array
  /** Cells with the 1 m lattice, and the ring cells (inner fans + outer 4 m ring). */
  changedCells: number
  ringCells: number
  /** The loop: grid vertex index pairs of every edge this skin's cells share with unowned terrain. */
  loopEdges: Uint32Array
  /** Oriented cut edges, indexed into positions. The visible lip starts on these exact vertices. */
  rimEdges: Uint32Array
  /** Bounding cell mask for terrainInsets.ts (insetHoleCells / insetSinkLevels / RTIN / mesh fallback). */
  insetCells: InsetCells
}

/** Build a HoleSkin from precomputed global changed/owned masks and a cavern's owner ID within a tight bbox. */
function assembleSkinForCells(
  data: TerrainData,
  cutCaverns: readonly CavernPlacement[],
  globalChanged: Uint8Array,
  globalRing1: Uint8Array,
  globalOwned: Uint8Array,
  isMine: (cellIndex: number) => boolean,
  scanIx0: number,
  scanIz0: number,
  scanIx1: number,
  scanIz1: number,
): HoleSkin {
  const n = data.resolution, cells = n - 1, cell = data.cell, half = data.size / 2
  const sample: RockSample = { value: 0, skin: 0 }
  let ix0 = cells, iz0 = cells, ix1 = -1, iz1 = -1
  let changedCells = 0, ringCells = 0
  for (let iz = scanIz0; iz <= scanIz1; iz++) {
    const row = iz * cells
    for (let ix = scanIx0; ix <= scanIx1; ix++) {
      if (!isMine(row + ix)) continue
      if (ix < ix0) ix0 = ix
      if (ix > ix1) ix1 = ix
      if (iz < iz0) iz0 = iz
      if (iz > iz1) iz1 = iz
      if (globalChanged[row + ix]) changedCells++
      else ringCells++
    }
  }
  if (ix1 < ix0 || iz1 < iz0) {
    return {
      positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0),
      boundaryVertices: new Uint8Array(0), changedCells: 0, ringCells: 0, loopEdges: new Uint32Array(0), rimEdges: new Uint32Array(0),
      insetCells: { ix0: 0, iz0: 0, cellsX: 0, cellsZ: 0, cells: new Uint8Array(0) },
    }
  }

  // Mark every grid vertex that touches an unowned cell: those lie on the canonical outer loop.
  const isOuterGridVertex = (gx: number, gz: number): boolean => {
    for (let dz = -1; dz <= 0; dz++) for (let dx = -1; dx <= 0; dx++) {
      const cx = gx + dx, cz = gz + dz
      if (cx < 0 || cz < 0 || cx >= cells || cz >= cells || !globalOwned[cz * cells + cx]) return true
    }
    return false
  }

  const pos: number[] = [], nor: number[] = [], idx: number[] = [], bnd: number[] = []
  const keyed = new Map<number, number>()
  const nScratch = [0, 0, 0]
  const vertex = (x: number, z: number): number => {
    const qx = Math.round(x * 1024) + 2097152
    const qz = Math.round(z * 1024) + 2097152
    const key = qx * 4194304 + qz
    const known = keyed.get(key)
    if (known !== undefined) return known
    const v = pos.length / 3
    pos.push(x, terrainSurfaceAt(data, x, z), z)
    terrainNormalAt(data, x, z, nScratch, 0)
    nor.push(nScratch[0], nScratch[1], nScratch[2])
    const gx = (x + half) / cell, gz = (z + half) / cell
    const onGrid = Math.abs(gx - Math.round(gx)) < 1e-4 && Math.abs(gz - Math.round(gz)) < 1e-4
    bnd.push(onGrid && isOuterGridVertex(Math.round(gx), Math.round(gz)) ? 1 : 0)
    keyed.set(key, v)
    return v
  }
  const fieldAt = new Map<number, number>()
  const rim: number[] = []
  const evalField = (x: number, z: number) => cutCaverns.length === 1
    ? surfaceField(data, cutCaverns[0], x, z, 0, sample)
    : combinedSurfaceField(data, cutCaverns, x, z, 0, sample)
  const valueOf = (v: number) => {
    let f = fieldAt.get(v)
    if (f === undefined) { f = evalField(pos[v * 3], pos[v * 3 + 2]); fieldAt.set(v, f) }
    return f
  }
  /** Where an edge's field crosses zero, as a new vertex on the terrain's surface (kept off the ends). */
  const cross = (a: number, b: number): number => {
    const ax = pos[a * 3], az = pos[a * 3 + 2], bx = pos[b * 3], bz = pos[b * 3 + 2]
    const fa = valueOf(a)
    let lo = 0, hi = 1
    for (let k = 0; k < 12; k++) {
      const m = (lo + hi) / 2
      const fm = evalField(ax + (bx - ax) * m, az + (bz - az) * m)
      if ((fm >= 0) === (fa >= 0)) lo = m; else hi = m
    }
    let t = (lo + hi) / 2
    t = t < 0.02 ? 0.02 : t > 0.98 ? 0.98 : t
    const x = ax + (bx - ax) * t, z = az + (bz - az) * t
    const v = vertex(x, z)
    // Underlap only the bottom cut, never the outer clipmap loop or the
    // brow. Both the ground collider and the rendered skin use this edge.
    const h = terrainSurfaceAt(data, x, z)
    for (const c of cutCaverns) {
      toLocal(c, x, z, fieldLocal)
      const grade = floorAt(c, fieldLocal.s, fieldLocal.t) + FLOOR_LIFT
      if (Math.abs(h - grade) < 0.08 && planDistance(c, fieldLocal.s, fieldLocal.t) < 0) {
        pos[v * 3 + 1] = grade - 0.32
        break
      }
    }
    return v
  }
  /** Keep the part of triangle (a, b, d) where the rock is at the surface (field >= 0). */
  const clipped = (a: number, b: number, d: number) => {
    const ins = [a, b, d].map(v => valueOf(v) >= 0)
    const count = ins.filter(Boolean).length
    if (count === 3) { idx.push(a, b, d); return }
    if (count === 0) return
    const tri = [a, b, d]
    const odd = count === 1 ? ins.indexOf(true) : ins.indexOf(false)
    const p = tri[odd], q = tri[(odd + 1) % 3], r = tri[(odd + 2) % 3]
    const pq = cross(p, q), pr = cross(p, r)
    if (count === 1) { idx.push(p, pq, pr); rim.push(pq, pr) }
    else { idx.push(pq, q, r); idx.push(pq, r, pr); rim.push(pr, pq) }
  }

  const lattice = latticeFor(cell)
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    const ci = iz * cells + ix
    if (!isMine(ci)) continue
    const x0 = -half + ix * cell, z0 = -half + iz * cell
    if (globalChanged[ci]) {
      const step = cell / lattice
      for (let j = 0; j < lattice; j++) for (let i = 0; i < lattice; i++) {
        const a = vertex(x0 + i * step, z0 + j * step), b = vertex(x0 + (i + 1) * step, z0 + j * step)
        const d = vertex(x0 + i * step, z0 + (j + 1) * step), e = vertex(x0 + (i + 1) * step, z0 + (j + 1) * step)
        // The terrain's split of a cell (mesh.ts, sampler.ts): (a, d, b) and (b, d, e).
        clipped(a, d, b); clipped(b, d, e)
      }
    } else if (globalRing1[ci]) {
      // Inner ring cell: fan from its centre so it shares 1 m lattice vertices with any changed
      // neighbour and only the cell corners with outer ring cells (zero T-junctions).
      const ring: number[] = []
      const edge = (fx0: number, fz0: number, fx1: number, fz1: number, nx: number, nz: number) => {
        const neighbourChanged = nx >= 0 && nz >= 0 && nx < cells && nz < cells && globalChanged[nz * cells + nx] === 1
        const steps = neighbourChanged ? lattice : 1
        for (let k = 0; k < steps; k++) {
          const t = k / steps
          ring.push(vertex(x0 + (fx0 + (fx1 - fx0) * t) * cell, z0 + (fz0 + (fz1 - fz0) * t) * cell))
        }
      }
      edge(0, 0, 1, 0, ix, iz - 1); edge(1, 0, 1, 1, ix + 1, iz); edge(1, 1, 0, 1, ix, iz + 1); edge(0, 1, 0, 0, ix - 1, iz)
      const centre = vertex(x0 + cell / 2, z0 + cell / 2)
      for (let k = 0; k < ring.length; k++) {
        const p = ring[k], q = ring[(k + 1) % ring.length]
        idx.push(centre, q, p)
      }
    } else {
      // Outer ring cell (2 cells from changed): plain 4 m terrain cell sharing only 4 m corners.
      const a = vertex(x0, z0), b = vertex(x0 + cell, z0), d = vertex(x0, z0 + cell), e = vertex(x0 + cell, z0 + cell)
      idx.push(a, d, b, b, d, e)
    }
  }

  // Canonical loop: edges of this skin's owned cells whose other side is unowned terrain.
  const loop: number[] = []
  const cellsX = ix1 - ix0 + 1, cellsZ = iz1 - iz0 + 1
  const boxCells = new Uint8Array(cellsX * cellsZ)
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    if (!isMine(iz * cells + ix)) continue
    boxCells[(iz - iz0) * cellsX + (ix - ix0)] = 1
    const v = (x: number, z: number) => z * n + x
    if (iz === 0 || !globalOwned[(iz - 1) * cells + ix]) loop.push(v(ix, iz), v(ix + 1, iz))
    if (ix === cells - 1 || !globalOwned[iz * cells + ix + 1]) loop.push(v(ix + 1, iz), v(ix + 1, iz + 1))
    if (iz === cells - 1 || !globalOwned[(iz + 1) * cells + ix]) loop.push(v(ix + 1, iz + 1), v(ix, iz + 1))
    if (ix === 0 || !globalOwned[iz * cells + ix - 1]) loop.push(v(ix, iz + 1), v(ix, iz))
  }

  return {
    positions: Float32Array.from(pos), normals: Float32Array.from(nor), indices: Uint32Array.from(idx),
    boundaryVertices: Uint8Array.from(bnd), changedCells, ringCells, loopEdges: Uint32Array.from(loop),
    rimEdges: Uint32Array.from(rim),
    insetCells: { ix0, iz0, cellsX, cellsZ, cells: boxCells },
  }
}

/** Own the cells cavern `c` changes and a 2-cell ring round them; build the skin that replaces them. */
export function buildHoleSkin(data: TerrainData, c: CavernPlacement, owned: Uint8Array): HoleSkin {
  const n = data.resolution, cells = n - 1
  const g = c.ground
  const sample: RockSample = { value: 0, skin: 0 }
  const [yLo, yHi] = cavernYBounds(c)
  const changed = new Uint8Array(cells * cells)
  const solidRow = new Int32Array(cells)
  const ix0 = Math.max(0, g.ix0), iz0 = Math.max(0, g.iz0)
  const ix1 = Math.min(cells - 1, g.ix0 + g.nx - 2), iz1 = Math.min(cells - 1, g.iz0 + g.nz - 2)
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    if (cellChanged(data, c, ix, iz, sample, yLo, yHi, solidRow)) changed[iz * cells + ix] = 1
  }
  const ring1 = new Uint8Array(cells * cells)
  const mine = new Uint8Array(cells * cells)
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    if (!changed[iz * cells + ix]) continue
    for (let dz = -HOLE_RING_WIDTH; dz <= HOLE_RING_WIDTH; dz++) for (let dx = -HOLE_RING_WIDTH; dx <= HOLE_RING_WIDTH; dx++) {
      const jx = ix + dx, jz = iz + dz
      if (jx < 0 || jz < 0 || jx >= cells || jz >= cells) continue
      const idx = jz * cells + jx
      mine[idx] = 1
      owned[idx] = 1
      if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && !changed[idx]) ring1[idx] = 1
    }
  }
  return assembleSkinForCells(
    data, [c], changed, ring1, owned, idx => mine[idx] === 1,
    Math.max(0, ix0 - HOLE_RING_WIDTH), Math.max(0, iz0 - HOLE_RING_WIDTH),
    Math.min(cells - 1, ix1 + HOLE_RING_WIDTH), Math.min(cells - 1, iz1 + HOLE_RING_WIDTH),
  )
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
    seed: (base.seed ^ 0x5a5a5a) >>> 0, branches: undefined, loops: undefined, subBranches: undefined, chambers: undefined,
    mineralPool: undefined, skylights: undefined, hasCrystals: false, chamberS: length,
  }
  return out
}

/** The pre-carve patch a cavern placement carries, read from the heightfield as it stands (no carve). */
export function capturePatch(data: TerrainData, c: CavernPlacement, reach: number): void {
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
 * Apply real terrain openings (#705) to a generated world: restore uncarved hills over eligible
 * caverns (or the explicit `realHoleTrial()` override), optionally add the stacked crossing fixture,
 * and build disjoint cell ownership and locked 1 m bisected skins for each real-hole cavern.
 * Idempotent per `TerrainData` instance; returns null when no caverns qualify or override disables it.
 */
export function applyRealHoleOpenings(data: TerrainData): RealHoleState | null {
  const existing = states.get(data)
  if (existing) return existing
  if (!data.caverns?.length) return null
  const t = realHoleTrial()
  const indices: number[] = t
    ? [...t.caverns]
    : data.caverns.map((c, i) => (isRealHoleEligible(c) ? i : -1)).filter(i => i >= 0)
  if (indices.length === 0) return null

  const n = data.resolution, cells = n - 1, cell = data.cell, half = data.size / 2
  const chosenSet = new Set<number>()
  const chosen: number[] = []
  for (const i of indices) {
    const c: CavernPlacement | undefined = data.caverns[i]
    if (!c || chosenSet.has(i)) continue
    chosenSet.add(i)
    chosen.push(i)
  }
  if (chosen.length === 0) return null

  // Collect non-chosen caverns so restoring a real-hole cavern's pre-carve patch never overwrites
  // a cell carved by an adjacent sea cave, tide grotto or magma-pool chamber.
  const carvedOthers: CavernPlacement[] = []
  for (let i = 0; i < data.caverns.length; i++) {
    if (!chosenSet.has(i)) carvedOthers.push(data.caverns[i])
  }
  const otherLocal = { s: 0, t: 0 }
  const protectedByOther = (wx: number, wz: number): boolean => {
    for (let k = 0; k < carvedOthers.length; k++) {
      const o = carvedOthers[k]
      const dx = wrapDelta(wx, o.centreX, data.size), dz = wrapDelta(wz, o.centreZ, data.size)
      const r = o.clearRadius + 4
      if (dx * dx + dz * dz > r * r) continue
      toLocal(o, o.centreX - dx, o.centreZ - dz, otherLocal)
      if (planDistance(o, otherLocal.s, otherLocal.t) <= CAVERN_REACH + 2) return true
    }
    return false
  }

  // Restore pre-carve patches in reverse placement order, keeping tile seam edges untouched.
  for (let k = chosen.length - 1; k >= 0; k--) {
    const c = data.caverns[chosen[k]]
    const g: CavernPlacement['ground'] = c.ground
    for (let iz = 0; iz < g.nz; iz++) {
      const gz = g.iz0 + iz
      if (gz <= 0 || gz >= n - 1) continue
      const wz = -half + gz * cell
      for (let ix = 0; ix < g.nx; ix++) {
        const gx = g.ix0 + ix
        if (gx <= 0 || gx >= n - 1) continue
        if (carvedOthers.length > 0 && protectedByOther(-half + gx * cell, wz)) continue
        const at = gz * n + gx
        data.heights[at] = g.heights[iz * g.nx + ix]
        data.volcanic[at] = g.volcanic[iz * g.nx + ix]
      }
    }
    c.realHole = true
  }

  if (t?.crossing && chosen.length > 0) {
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

  const caverns = chosen.map(i => data.caverns![i])
  const sample: RockSample = { value: 0, skin: 0 }
  const globalChanged = new Uint8Array(cells * cells)
  const owner = new Int32Array(cells * cells).fill(-1)
  const owned = new Uint8Array(cells * cells)
  const globalRing1 = new Uint8Array(cells * cells)
  const bboxes: Array<[number, number, number, number]> = []
  for (let k = 0; k < chosen.length; k++) {
    const ci = chosen[k], c = caverns[k], g = c.ground
    const [yLo, yHi] = cavernYBounds(c)
    const ix0 = Math.max(0, g.ix0), iz0 = Math.max(0, g.iz0)
    const ix1 = Math.min(cells - 1, g.ix0 + g.nx - 2), iz1 = Math.min(cells - 1, g.iz0 + g.nz - 2)
    let minX = cells, minZ = cells, maxX = -1, maxZ = -1
    const solidRow = new Int32Array(cells)
    for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
      if (!cellChanged(data, c, ix, iz, sample, yLo, yHi, solidRow)) continue
      const idx = iz * cells + ix
      globalChanged[idx] = 1
      if (owner[idx] < 0) owner[idx] = ci
      if (ix < minX) minX = ix
      if (ix > maxX) maxX = ix
      if (iz < minZ) minZ = iz
      if (iz > maxZ) maxZ = iz
    }
    if (maxX >= minX) {
      for (let iz = minZ; iz <= maxZ; iz++) for (let ix = minX; ix <= maxX; ix++) {
        const src = iz * cells + ix
        if (!globalChanged[src]) continue
        for (let dz = -HOLE_RING_WIDTH; dz <= HOLE_RING_WIDTH; dz++) for (let dx = -HOLE_RING_WIDTH; dx <= HOLE_RING_WIDTH; dx++) {
          const jx = ix + dx, jz = iz + dz
          if (jx < 0 || jz < 0 || jx >= cells || jz >= cells) continue
          const dst = jz * cells + jx
          owned[dst] = 1
          if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && !globalChanged[dst]) globalRing1[dst] = 1
          if (owner[dst] < 0) owner[dst] = owner[src]
        }
      }
      bboxes.push([
        Math.max(0, minX - HOLE_RING_WIDTH), Math.max(0, minZ - HOLE_RING_WIDTH),
        Math.min(cells - 1, maxX + HOLE_RING_WIDTH), Math.min(cells - 1, maxZ + HOLE_RING_WIDTH),
      ])
    } else {
      bboxes.push([0, 0, -1, -1])
    }
  }
  // Ensure globalRing1 never stays set on any cell that became changed by a later overlapping cavern.
  for (let k = 0; k < bboxes.length; k++) {
    const [bx0, bz0, bx1, bz1] = bboxes[k]
    for (let iz = bz0; iz <= bz1; iz++) {
      const row = iz * cells
      for (let ix = bx0; ix <= bx1; ix++) {
        const idx = row + ix
        if (globalChanged[idx]) globalRing1[idx] = 0
      }
    }
  }

  const skins = new Map<number, HoleSkin>()
  const activeCaverns: number[] = []
  for (let k = 0; k < chosen.length; k++) {
    const ci = chosen[k], c = caverns[k]
    const [bx0, bz0, bx1, bz1] = bboxes[k]
    if (bx1 < bx0) {
      data.caverns[ci].realHole = undefined
      continue
    }
    // Only include other chosen caverns whose footprints can overlap this cavern's bbox.
    const localCaverns: CavernPlacement[] = [c]
    for (let j = 0; j < chosen.length; j++) {
      if (j === k) continue
      const o = caverns[j]
      const r = c.clearRadius + o.clearRadius + 16
      const dx = wrapDelta(c.centreX, o.centreX, data.size), dz = wrapDelta(c.centreZ, o.centreZ, data.size)
      if (dx * dx + dz * dz <= r * r) localCaverns.push(o)
    }
    const skin = assembleSkinForCells(data, localCaverns, globalChanged, globalRing1, owned, idx => owner[idx] === ci, bx0, bz0, bx1, bz1)
    if (skin.insetCells.cellsX === 0) {
      data.caverns[ci].realHole = undefined
      continue
    }
    activeCaverns.push(ci)
    skins.set(ci, skin)
  }
  if (activeCaverns.length === 0) return null
  const state: RealHoleState = { owned, caverns: activeCaverns, skins }
  states.set(data, state)
  return state
}

/** Compatibility entry point for tests calling `applyRealHoleTrial(data)` directly. */
export function applyRealHoleTrial(data: TerrainData): RealHoleState | null {
  return applyRealHoleOpenings(data)
}

/**
 * Where a cave stands in the list of this ground, or -1. A stroke far from a cave keeps the cave as it was built and its
 * placement with it, while the new ground brings a fresh list: there the same cave is another object, and may have
 * another place. So its seed and its centre tell it when the object does not (#1383).
 */
export function cavernIndex(data: TerrainData, c: CavernPlacement): number {
  const list = data.caverns ?? [], own = list.indexOf(c)
  return own >= 0 ? own : list.findIndex(o => o.seed === c.seed && o.centreX === c.centreX && o.centreZ === c.centreZ)
}

/** Per-cavern owned terrain cell mask for terrainInsets.ts -> clipmap / RTIN / mesh fallback. */
export function realHoleOwnSurface(data: TerrainData, c: CavernPlacement): InsetCells | null {
  const state = states.get(data)
  if (!state || !data.caverns) return null
  const idx = cavernIndex(data, c)
  if (idx < 0) return null
  const skin = state.skins.get(idx)
  return skin && skin.insetCells.cellsX > 0 ? skin.insetCells : null
}

/** Per-cavern HoleSkin for visual mesh assembly in cavernVolume.ts. */
export function realHoleSkinFor(data: TerrainData, c: CavernPlacement): HoleSkin | null {
  const state = states.get(data)
  if (!state || !data.caverns) return null
  const idx = cavernIndex(data, c)
  if (idx < 0) return null
  return state.skins.get(idx) ?? null
}

/** How far the strip under a skin's outer edge runs on beneath the ground beside it (m), at most half a cell. */
export const BORDER_STRIP_WIDTH = 1
/** How far under that ground the strip's far edge lies (m). */
export const BORDER_STRIP_DEPTH = 0.02

/**
 * A strip that carries a skin's outer edge on just under the ground beside it (#1383).
 *
 * On that edge the skin has only the grid's corners. The clipmap also has vertices between them
 * wherever it is drawn finer than the grid, and the planet's curve lifts each one a few millimetres
 * off the skin's straight edge. The sky showed through the slit as rows of single pixels. The spacing
 * changes with distance and quality, so no fixed set of vertices on the skin could match it: the strip
 * lies behind the slit instead. It starts on the skin's own edge vertices and follows the neighbouring
 * cell's two triangles, folded where that cell is folded, so it cannot rise through a sharp brow. It
 * wears the ground's normals. Drawn only: never part of the skin that wheels and rays meet.
 *
 * Indices below the skin's vertex count are the skin's own; the strip's new vertices follow them.
 */
export function borderStrip(data: TerrainData, skin: HoleSkin): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const n = data.resolution, cell = data.cell, half = data.size / 2, first = skin.positions.length / 3
  const reach = Math.min(BORDER_STRIP_WIDTH, cell / 2)
  const corner = new Map<number, number>()
  for (let v = 0; v < first; v++) {
    if (!skin.boundaryVertices[v]) continue
    corner.set(Math.round((skin.positions[v * 3 + 2] + half) / cell) * n + Math.round((skin.positions[v * 3] + half) / cell), v)
  }
  const pos: number[] = [], nor: number[] = [], idx: number[] = [], normal = [0, 0, 0]
  // The tile wraps: ground beyond its border is read from the far side.
  const wrap = (p: number) => p < -half ? p + data.size : p > half ? p - data.size : p
  const under = (x: number, z: number): number => {
    const sx = wrap(x), sz = wrap(z)
    pos.push(x, terrainSurfaceAt(data, sx, sz) - BORDER_STRIP_DEPTH, z)
    terrainNormalAt(data, sx, sz, normal, 0)
    nor.push(normal[0], normal[1], normal[2])
    return first + pos.length / 3 - 1
  }
  for (let e = 0; e < skin.loopEdges.length; e += 2) {
    const ga = skin.loopEdges[e], gb = skin.loopEdges[e + 1], a = corner.get(ga), b = corner.get(gb)
    if (a === undefined || b === undefined) continue
    const ax = -half + (ga % n) * cell, az = -half + Math.floor(ga / n) * cell
    // Along the edge, and out of the skin across it (loopEdges runs round the owned cells).
    const tx = Math.sign(gb % n - ga % n), tz = Math.sign(Math.floor(gb / n) - Math.floor(ga / n)), ox = tz, oz = -tx
    // The neighbouring cell folds along the diagonal that leaves this edge at one of its ends.
    const fold = tx !== 0 ? reach : cell - reach
    const outA = under(ax + ox * reach, az + oz * reach)
    const mid = under(ax + tx * fold + ox * reach, az + tz * fold + oz * reach)
    const outB = under(ax + tx * cell + ox * reach, az + tz * cell + oz * reach)
    if (tx !== 0) idx.push(a, b, outB, a, outB, mid, a, mid, outA)
    else idx.push(a, b, mid, a, mid, outA, b, outB, mid)
  }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nor), indices: Uint32Array.from(idx) }
}

/** What `supportBelow` found: the ground's height and where it came from. */
export interface Support { y: number; kind: 'exterior' | 'cave' | 'none' }

const supportLocal = { s: 0, t: 0 }
const supportSample: RockSample = { value: 0, skin: 0 }
/**
 * Maximum outward plan distance past the un-relieved `planDistance === 0` outline where `rockField`
 * smooth-min joins (tunnel/chamber/branches), asymmetric profiles, and wall relief can still carve
 * open air or contactable wall skin inside a real-hole cavern (#705).
 */
const CAVITY_WALL_REACH = 3.5
const SURFACE_REACH = 14
// The camera can make hundreds of probes on a single arm. Reuse the same
// conservative plan boxes as the cutter. A new cave plan gets new bounds.
const supportBoxes = new WeakMap<CavernPlacement, number[]>()
/**
 * Signed-distance allowance (metres) on the 3D cavity `rockField` past `planDistance > 0`:
 * negative is open air inside a wall alcove or tunnel-to-chamber smooth-min join; the positive
 * margin covers Surface Nets mesh offset and transient chassis contact against a curving rock wall
 * so `Vehicle.guardGround` never teleports a wall-scraping vehicle onto the hill roof overhead.
 */
const CAVITY_WALL_ROCK_TOL = 0.85

// The camera tests the same shaft from several heights. The first ledge
// depends on the cut and the column, never on the height of the observer.
// Keep a bounded set per cut. A hash collision only costs another walk.
interface Ledge { c: CavernPlacement; s: number; t: number; h: number; floor: number; y: number }
const ledges = new WeakMap<RealHoleState, Ledge[]>()
function shaftLedge(state: RealHoleState, c: CavernPlacement, s: number, t: number, h: number, floor: number): number {
  let slots = ledges.get(state)
  if (!slots) ledges.set(state, slots = [])
  const index = (Math.floor(s * 113) ^ Math.floor(t * 193)) & 255
  const old = slots[index]
  if (old && old.c === c && old.s === s && old.t === t && old.h === h && old.floor === floor) return old.y
  let y = h
  while (y > floor) {
    y = Math.max(floor, y - 0.5)
    if (rockField(c, s, t, y, h, supportSample).value >= CAVITY_WALL_ROCK_TOL) break
  }
  slots[index] = { c, s, t, h, floor, y }
  return y
}

/** On reload a floor beneath the saved point can belong to a tunnel
 * several metres below it. Check the point against every open cavity,
 * since a second tunnel or a chimney may also pass through this column. */
export function buriedInCaveRock(data: TerrainData, x: number, y: number, z: number, h: number): boolean {
  const state = states.get(data)
  if (!state) return false
  const ground = Math.max(h, y + 6) // Same exterior slope exclusion as supportBelowAt.
  for (const i of state.caverns) {
    const c = data.caverns![i]
    const wx = c.centreX - wrapDelta(x, c.centreX, data.size)
    const wz = c.centreZ - wrapDelta(z, c.centreZ, data.size)
    const { s, t } = toLocal(c, wx, wz, supportLocal)
    if (rockField(c, s, t, y, ground, supportSample).value < CAVITY_WALL_ROCK_TOL) return false
  }
  return true
}

/**
 * The highest ground at or just below height `y` at (x, z) on a world with real holes, from the
 * terrain's heights and the trial caves' own shapes, on the CPU, whether or not a cave's collider
 * is built: the terrain's surface unless a trial cave opens it there, and the floor of any trial
 * tunnel whose carved cavity holds the point. `h` is the terrain's height there. `kind` 'none'
 * only where neither applies (the exterior's height is still returned, so callers keep their old
 * answer).
 */
export function supportBelowAt(data: TerrainData, x: number, y: number, z: number, h: number, filterDistant = false): Support {
  if (!Number.isFinite(x + y + z)) return { y: Number.isFinite(h) ? h : 0, kind: 'exterior' }
  const state = states.get(data)
  if (!state) return { y: h, kind: 'exterior' }
  const tol = 0.5
  let best = -Infinity, kind: Support['kind'] = 'none'
  let nearestCaveFloor = Infinity
  let opened = false
  for (const i of state.caverns) {
    const c = data.caverns![i]
    const dx = wrapDelta(x, c.centreX, data.size), dz = wrapDelta(z, c.centreZ, data.size)
    const wx = c.centreX - dx, wz = c.centreZ - dz
    toLocal(c, wx, wz, supportLocal)
    if (filterDistant) {
      let boxes = supportBoxes.get(c)
      if (!boxes) {
        boxes = planReachBoxes(c, SURFACE_REACH)
        supportBoxes.set(c, boxes)
      }
      if (outsidePlanReach(boxes, supportLocal.s, supportLocal.t)) continue
    }
    const pd = planDistance(c, supportLocal.s, supportLocal.t)
    if (pd > c.clearRadius) continue
    const floor = springBed(c, wx, wz, (c.deep ? deepFloorUnder(c.deep, supportLocal.s, supportLocal.t, y) : floorAt(c, supportLocal.s)) + FLOOR_LIFT)
    let inCavity = pd <= 0
    if (!inCavity && pd <= CAVITY_WALL_REACH && floor <= h + 0.15) {
      const maxCrown = (c.deep ? Math.max(floor + c.tunnelHeight, deepRoofAt(c.deep, supportLocal.s, supportLocal.t)) : floor + Math.max(c.tunnelHeight, c.chamberHeight)) + 2.5
      if (y >= floor - 2.0 && y <= maxCrown) {
        const probeY = y > floor + 0.4 ? y : floor + 0.4
        // Pass ground >= probeY + 6 so hill = ground - probeY stays deep inside rock and
        // rockField evaluates purely the carved cavity SDF (never air above an exterior slope).
        const cavityGround = h > probeY + 6 ? h : probeY + 6
        if (rockField(c, supportLocal.s, supportLocal.t, probeY, cavityGround, supportSample).value < CAVITY_WALL_ROCK_TOL) {
          inCavity = true
        }
      }
    }
    if (inCavity && floor <= h + 0.15) {
      // A cave's rock floor only exists inside the hill (below or flush with the terrain surface);
      // outside a downhill portal where the slope drops below `floor`, rockField clips the cave
      // against the hill, so never return a phantom cave floor hovering above exterior ground.
      if (floor <= y + tol && floor > best) { best = floor; kind = 'cave' }
      else if (floor > y + tol && floor - y <= 3.5 && floor < nearestCaveFloor) nearestCaveFloor = floor
    }
    if (pd >= SURFACE_REACH || surfaceField(data, c, wx, wz, 0, supportSample) >= 0) continue
    opened = true
    if (inCavity || floor > h) continue
    // A flared shaft can cut through the hill beyond the plan of its
    // chamber. Follow that cut down to the first solid ledge or the floor.
    // Use the same allowance for contact with the meshed wall as above.
    const ledge = shaftLedge(state, c, supportLocal.s, supportLocal.t, h, floor)
    if (ledge > best && ledge <= y + tol) { best = ledge; kind = 'cave' }
  }
  if (!opened && h <= y + tol && h > best) { best = h; kind = 'exterior' }
  if (best > -Infinity) return { y: best, kind }
  if (nearestCaveFloor < Infinity) return { y: nearestCaveFloor, kind: 'cave' }
  return { y: h, kind: 'none' }
}

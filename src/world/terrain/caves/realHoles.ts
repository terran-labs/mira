/**
 * Real terrain openings & stacked-crossing support (#705, owner approved general rollout).
 *
 * Eligible dry caverns (hillside caverns, through-tunnels, burrows, dry volcano chambers/lava tubes,
 * and Alpine cliff shelters) keep their hill uncarved in `data.heights` while owning whole 4 m
 * terrain cells where they open or collar the surface plus a 2-cell ring of plain cells round them.
 * The terrain gives those cells up in drawing (via terrainInsets.ts -> clipmap sink bits, fragment
 * `holeMask`, far RTIN cell omission, and chunked fallback) and in collision (collider.ts chunked
 * heightfield/trimesh colliders), and each cavern draws its cut cells through the clipmap's own
 * ground material:
 *
 *  - changed cells (where the cave's field leaves the hill's surface anywhere, by any amount) are
 *    drawn and collided by the cave's own mesh (cavernVolume.ts), which there is the hill and the
 *    lip and the tunnel as one welded skin. That mesh ends on the changed cells' outer edges, on the
 *    terrain's own 1 m lattice points, to the bit (#817: the cut and the cave used to be two meshes
 *    on two lattices joined by overlap, and a triangle could go missing where their rules disagreed);
 *  - inner ring (1 cell out) as fans from each cell's centre, sharing those 1 m lattice points with
 *    changed neighbours and only the 4 m corners with outer cells;
 *  - outer ring (2 cells out) as plain 2-triangle 4 m terrain cells so every corner of every
 *    changed cell has clipmap sink level >= 2 across both 1-2 m and 4 m clipmap rings, while the
 *    outer boundary loop carries only the 4 m corners (zero T-junctions, zero LOD cracks).
 *
 * Flooded/liquid caverns (submerged sea/lake caves, coastal tide-grottos, magma-pool chambers, and
 * spring outlets) remain on their carved heightfield path so `liquidBodyAt`, water/lava buoyancy,
 * underwater fog, and `#572` spring outlets stay untouched. `setRealHoleTrial` remains available for
 * explicit cavern selection, stacked-crossing test fixtures, or opt-out in tests.
 */
import type { TerrainData } from '../generate'
import { wrapDelta } from '../../../../shared/wrap'
import { CAVERN_REACH, FLOOR_LIFT, type CavernPlacement, type RockSample, floorAt, isSpringOutlet, planDistance, rockField, toLocal } from './cavernShape'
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
 * Excludes spring outlets (carved river channel / `#572` pilot), sea/lake caves & coastal
 * tide-grottos (flooded floors where `liquidBodyAt` reads `data.heights`), and volcano chambers
 * containing interior magma pools.
 */
export function isRealHoleEligible(c: CavernPlacement): boolean {
  if (isSpringOutlet(c)) return false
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
      skin.insetCells.cells.buffer,
      skin.changedMask.buffer,
    )
    if (skin.cluster) out.push(skin.cluster.cells.buffer)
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

/** The cave's rock field at the terrain's surface: negative where the cave opens the surface (metres). */
export function surfaceField(data: TerrainData, c: CavernPlacement, x: number, z: number, dy = 0, sample: RockSample = { value: 0, skin: 0 }): number {
  toLocal(c, x, z, fieldLocal)
  const h = terrainSurfaceAt(data, x, z)
  const v = rockField(c, fieldLocal.s, fieldLocal.t, h + dy, h, sample).value
  // Ground at or below the tunnel's floor is ground, not an opening: in front of a mouth the hill falls
  // away under the floor's height, the tunnel's profile is air over it, and cutting it would leave
  // nothing under a wheel (measured: Mire 944053 cavern 2, 2 to 6 m before its east mouth).
  if (dy <= 0 && h + dy <= floorAt(c, fieldLocal.s) + FLOOR_LIFT) return v > 0.01 ? v : 0.01
  return v
}

/** Lattice steps across one terrain cell: the 1 m lattice the ring and the cave's mesh share on a 4 m grid. */
export const LATTICE = 4
/** How far above and below the surface a cell is probed for rock that stands proud or air that opens it. */
const PROBE = 0.05
/**
 * The hill's surface is the cave's business wherever the field's skin measure there is under this:
 * the lip's rounding reaches the surface (cavernShape.ts rockField, `skin`). Just short of 1 so a
 * cell is taken whenever the cave's mesh would leave the terrain at all inside it.
 */
const SKIN_UNDISTURBED = 0.9999
/**
 * The visual lift of every ring vertex off the outer loop, and of the cave's hill vertices: keeps the
 * inset clear of a coarser clipmap ring that has not sunk (cavernVolume.ts). The collider has none.
 */
export const HOLE_SKIN_LIFT = 0.02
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
): boolean {
  const n = data.resolution, cell = data.cell, half = data.size / 2, h = data.heights
  const i0 = iz * n + ix
  const h00 = h[i0], h10 = h[i0 + 1], h01 = h[i0 + n], h11 = h[i0 + n + 1]
  const lo = Math.min(h00, h10, h01, h11), hi = Math.max(h00, h10, h01, h11)
  if (lo > maxCaveY || hi < minCaveY) return false
  const x0 = -half + ix * cell, z0 = -half + iz * cell
  const local = { s: 0, t: 0 }
  toLocal(c, x0 + cell / 2, z0 + cell / 2, local)
  if (planDistance(c, local.s, local.t) > 14) return false
  for (let j = 0; j <= LATTICE; j++) for (let i = 0; i <= LATTICE; i++) {
    const x = x0 + i * cell / LATTICE, z = z0 + j * cell / LATTICE
    if (surfaceField(data, c, x, z, -PROBE, sample) < 0) return true // air under the surface: an opening
    if (surfaceField(data, c, x, z, PROBE, sample) > 0) return true // rock over the surface: a collar
    // The lip's rounding reaches the surface here: the cave's mesh leaves the hill, however little.
    toLocal(c, x, z, local)
    const h = terrainSurfaceAt(data, x, z)
    if (rockField(c, local.s, local.t, h, h, sample).skin < SKIN_UNDISTURBED) return true
  }
  return false
}

function cavernYBounds(c: CavernPlacement): [number, number] {
  const yLo = Math.min(c.y, c.exitY ?? c.y) - 10
  const yHi = Math.max(c.y, c.exitY ?? c.y) + Math.max(c.tunnelHeight, c.chamberHeight) + 14
  // A skylight's chimney opens the hill far above the roof, and on a steep slope above its own rim:
  // no height is too high for one. Without this the cells its upper side cuts stayed the terrain's,
  // and the chimney's wall ended on nothing there (#817: Tropic 751482, lava tube and volcano chamber).
  if (c.skylights?.length) return [yLo, Infinity]
  return [yLo, yHi]
}

export interface HoleSkin {
  /** World positions, normals (the terrain's), and triangle indices. */
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  /** 1 for vertices lying on the outer canonical 4 m perimeter loop shared with surrounding terrain. */
  boundaryVertices: Uint8Array
  /** Cells the cave's own mesh draws (no triangles here), and the ring cells (inner fans + outer 4 m ring). */
  changedCells: number
  ringCells: number
  /** 1 where a cell of `insetCells` is a changed cell: the cave's mesh draws it and ends on its outer edges. */
  changedMask: Uint8Array
  /**
   * The other real-opening caves, by index in data.caverns, joined to this one through cells their
   * openings share, directly or through a third: one cluster, cut out of one rock.
   */
  partners: number[]
  /** This cave's index in data.caverns. */
  index: number
  /**
   * With partners: the cluster's changed cells over their common box. 1 where this cave's mesh draws
   * the cell, 2 where a partner's does. Without partners it is absent and `changedMask` says it all.
   */
  cluster?: InsetCells
  /** The loop: grid vertex index pairs of every edge this skin's cells share with unowned terrain. */
  loopEdges: Uint32Array
  /** Bounding cell mask for terrainInsets.ts (insetHoleCells / insetSinkLevels / RTIN / mesh fallback). */
  insetCells: InsetCells
}

/** Build a HoleSkin from precomputed global changed/owned masks and a cavern's owner ID within a tight bbox. */
function assembleSkinForCells(
  data: TerrainData,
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
      boundaryVertices: new Uint8Array(0), changedCells: 0, ringCells: 0, loopEdges: new Uint32Array(0),
      insetCells: { ix0: 0, iz0: 0, cellsX: 0, cellsZ: 0, cells: new Uint8Array(0) },
      changedMask: new Uint8Array(0), partners: [], index: -1,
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
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    const ci = iz * cells + ix
    if (!isMine(ci)) continue
    const x0 = -half + ix * cell, z0 = -half + iz * cell
    if (globalChanged[ci]) {
      // The cave's own mesh draws a changed cell whole: hill, lip and tunnel as one skin that ends on
      // this cell's outer edges, on the same 1 m lattice points the fans beside it use (#817).
      continue
    } else if (globalRing1[ci]) {
      // Inner ring cell: fan from its centre so it shares 1 m lattice vertices with any changed
      // neighbour and only the 4 m corners with outer ring cells (zero T-junctions).
      const ring: number[] = []
      const edge = (fx0: number, fz0: number, fx1: number, fz1: number, nx: number, nz: number) => {
        const neighbourChanged = nx >= 0 && nz >= 0 && nx < cells && nz < cells && globalChanged[nz * cells + nx] === 1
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
  const changedMask = new Uint8Array(cellsX * cellsZ)
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    if (!isMine(iz * cells + ix)) continue
    boxCells[(iz - iz0) * cellsX + (ix - ix0)] = 1
    if (globalChanged[iz * cells + ix]) changedMask[(iz - iz0) * cellsX + (ix - ix0)] = 1
    const v = (x: number, z: number) => z * n + x
    if (iz === 0 || !globalOwned[(iz - 1) * cells + ix]) loop.push(v(ix, iz), v(ix + 1, iz))
    if (ix === cells - 1 || !globalOwned[iz * cells + ix + 1]) loop.push(v(ix + 1, iz), v(ix + 1, iz + 1))
    if (iz === cells - 1 || !globalOwned[(iz + 1) * cells + ix]) loop.push(v(ix + 1, iz + 1), v(ix, iz + 1))
    if (ix === 0 || !globalOwned[iz * cells + ix - 1]) loop.push(v(ix, iz + 1), v(ix, iz))
  }

  return {
    positions: Float32Array.from(pos), normals: Float32Array.from(nor), indices: Uint32Array.from(idx),
    boundaryVertices: Uint8Array.from(bnd), changedCells, ringCells, loopEdges: Uint32Array.from(loop),
    insetCells: { ix0, iz0, cellsX, cellsZ, cells: boxCells },
    changedMask, partners: [], index: -1,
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
  // a cell carved by an adjacent sea cave, tide grotto, magma-pool chamber, or spring outlet.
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
  /** Caves whose openings share cells: each meshes the other's field too, so the shared lip is one surface. */
  const partnerSets = new Map<number, Set<number>>()
  const pair = (a: number, b: number) => {
    if (a === b || a < 0 || b < 0) return
    let sa = partnerSets.get(a); if (!sa) partnerSets.set(a, sa = new Set())
    let sb = partnerSets.get(b); if (!sb) partnerSets.set(b, sb = new Set())
    sa.add(b); sb.add(a)
  }
  for (let k = 0; k < chosen.length; k++) {
    const ci = chosen[k], c = caverns[k], g = c.ground
    const [yLo, yHi] = cavernYBounds(c)
    const ix0 = Math.max(0, g.ix0), iz0 = Math.max(0, g.iz0)
    const ix1 = Math.min(cells - 1, g.ix0 + g.nx - 2), iz1 = Math.min(cells - 1, g.iz0 + g.nz - 2)
    let minX = cells, minZ = cells, maxX = -1, maxZ = -1
    for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
      if (!cellChanged(data, c, ix, iz, sample, yLo, yHi)) continue
      const idx = iz * cells + ix
      globalChanged[idx] = 1
      if (owner[idx] < 0) owner[idx] = ci
      else pair(owner[idx], ci)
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
    const ci = chosen[k]
    const [bx0, bz0, bx1, bz1] = bboxes[k]
    if (bx1 < bx0) {
      data.caverns[ci].realHole = undefined
      continue
    }
    const skin = assembleSkinForCells(data, globalChanged, globalRing1, owned, idx => owner[idx] === ci, bx0, bz0, bx1, bz1)
    skin.index = ci
    if (skin.insetCells.cellsX === 0) {
      data.caverns[ci].realHole = undefined
      continue
    }
    activeCaverns.push(ci)
    skins.set(ci, skin)
  }
  // Clusters: caves joined through shared cells, however many links apart, mesh one combined rock
  // and divide its surface between them, so each must know every cell any of them draws.
  const clusterOf = new Map<number, number[]>()
  for (const ci of activeCaverns) {
    if (clusterOf.has(ci)) continue
    const members: number[] = [], queue = [ci]
    const seen = new Set<number>([ci])
    while (queue.length) {
      const a = queue.pop()!
      if (skins.has(a)) members.push(a)
      for (const b of partnerSets.get(a) ?? []) if (!seen.has(b)) { seen.add(b); queue.push(b) }
    }
    members.sort((p, q) => p - q)
    for (const m of members) clusterOf.set(m, members)
  }
  for (const ci of activeCaverns) {
    const members = clusterOf.get(ci)!
    if (members.length < 2) continue
    const skin = skins.get(ci)!
    skin.partners = members.filter(m => m !== ci)
    let cx0 = cells, cz0 = cells, cx1 = -1, cz1 = -1
    for (const m of members) {
      const box = skins.get(m)!.insetCells
      cx0 = Math.min(cx0, box.ix0); cz0 = Math.min(cz0, box.iz0)
      cx1 = Math.max(cx1, box.ix0 + box.cellsX - 1); cz1 = Math.max(cz1, box.iz0 + box.cellsZ - 1)
    }
    const cellsX = cx1 - cx0 + 1, cellsZ = cz1 - cz0 + 1
    const mask = new Uint8Array(cellsX * cellsZ)
    for (let iz = cz0; iz <= cz1; iz++) for (let ix = cx0; ix <= cx1; ix++) {
      const idx = iz * cells + ix
      if (!globalChanged[idx]) continue
      mask[(iz - cz0) * cellsX + (ix - cx0)] = owner[idx] === ci ? 1 : members.includes(owner[idx]) ? 2 : 0
    }
    skin.cluster = { ix0: cx0, iz0: cz0, cellsX, cellsZ, cells: mask }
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

/** Per-cavern owned terrain cell mask for terrainInsets.ts -> clipmap / RTIN / mesh fallback. */
export function realHoleOwnSurface(data: TerrainData, c: CavernPlacement): InsetCells | null {
  const state = states.get(data)
  if (!state || !data.caverns) return null
  const idx = data.caverns.indexOf(c)
  if (idx < 0) return null
  const skin = state.skins.get(idx)
  return skin && skin.insetCells.cellsX > 0 ? skin.insetCells : null
}

/** Per-cavern HoleSkin for visual mesh assembly in cavernVolume.ts. */
export function realHoleSkinFor(data: TerrainData, c: CavernPlacement): HoleSkin | null {
  const state = states.get(data)
  if (!state || !data.caverns) return null
  const idx = data.caverns.indexOf(c)
  if (idx < 0) return null
  return state.skins.get(idx) ?? null
}

/** What the cave's mesher needs to end its mesh exactly where the ring begins (#817). */
export interface RealHoleZone {
  /** Whole-grid cell box of this cave's changed cells (inclusive), for sizing the meshed volume. */
  ix0: number; iz0: number; ix1: number; iz1: number
  /** Lowest and highest terrain height at any corner of a changed cell. */
  yMin: number; yMax: number
  /** True where whole-grid cell (ix, iz) is one this cave's mesh draws. */
  changed(ix: number, iz: number): boolean
  /** Who draws whole-grid cell (ix, iz): 0 the terrain, 1 this cave's mesh, 2 a partner's. */
  drawnBy(ix: number, iz: number): 0 | 1 | 2
  /** The other real-opening caves whose field this cave's mesh includes, and their indices in data.caverns. */
  partners: CavernPlacement[]
  partnerIndices: number[]
  /** This cave's index in data.caverns. */
  index: number
}

/** The cells a real-opening cave's own mesh draws, or null where it is not one. */
export function realHoleZoneFor(data: TerrainData, c: CavernPlacement): RealHoleZone | null {
  const skin = realHoleSkinFor(data, c)
  if (!skin || skin.insetCells.cellsX === 0) return null
  const { ix0: bx, iz0: bz, cellsX, cellsZ } = skin.insetCells
  const mask = skin.changedMask
  const n = data.resolution, h = data.heights
  let ix0 = Infinity, iz0 = Infinity, ix1 = -Infinity, iz1 = -Infinity, yMin = Infinity, yMax = -Infinity
  for (let j = 0; j < cellsZ; j++) for (let i = 0; i < cellsX; i++) {
    if (!mask[j * cellsX + i]) continue
    const ix = bx + i, iz = bz + j
    if (ix < ix0) ix0 = ix
    if (ix > ix1) ix1 = ix
    if (iz < iz0) iz0 = iz
    if (iz > iz1) iz1 = iz
    const at = iz * n + ix
    yMin = Math.min(yMin, h[at], h[at + 1], h[at + n], h[at + n + 1])
    yMax = Math.max(yMax, h[at], h[at + 1], h[at + n], h[at + n + 1])
  }
  if (ix1 < ix0) return null
  const changed = (ix: number, iz: number): boolean => {
    const i = ix - bx, j = iz - bz
    return i >= 0 && j >= 0 && i < cellsX && j < cellsZ && mask[j * cellsX + i] === 1
  }
  const group = skin.cluster
  const drawnBy = (ix: number, iz: number): 0 | 1 | 2 => {
    if (!group) return changed(ix, iz) ? 1 : 0
    const i = ix - group.ix0, j = iz - group.iz0
    if (i < 0 || j < 0 || i >= group.cellsX || j >= group.cellsZ) return 0
    return group.cells[j * group.cellsX + i] as 0 | 1 | 2
  }
  const partnerIndices = skin.partners.filter(i => data.caverns![i])
  const partners = partnerIndices.map(i => data.caverns![i])
  return { ix0, iz0, ix1, iz1, yMin, yMax, changed, drawnBy, partners, partnerIndices, index: skin.index }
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
/**
 * Signed-distance allowance (metres) on the 3D cavity `rockField` past `planDistance > 0`:
 * negative is open air inside a wall alcove or tunnel-to-chamber smooth-min join; the positive
 * margin covers Surface Nets mesh offset and transient chassis contact against a curving rock wall
 * so `Vehicle.guardGround` never teleports a wall-scraping vehicle onto the hill roof overhead.
 */
const CAVITY_WALL_ROCK_TOL = 0.85

/**
 * The highest ground at or just below height `y` at (x, z) on a world with real holes, from the
 * terrain's heights and the trial caves' own shapes, on the CPU, whether or not a cave's collider
 * is built: the terrain's surface unless a trial cave opens it there, and the floor of any trial
 * tunnel whose carved cavity holds the point. `h` is the terrain's height there. `kind` 'none'
 * only where neither applies (the exterior's height is still returned, so callers keep their old
 * answer).
 */
export function supportBelowAt(data: TerrainData, x: number, y: number, z: number, h: number): Support {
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
    const pd = planDistance(c, supportLocal.s, supportLocal.t)
    if (pd > c.clearRadius) continue
    const floor = floorAt(c, supportLocal.s) + FLOOR_LIFT
    let inCavity = pd <= 0
    if (!inCavity && pd <= CAVITY_WALL_REACH && floor <= h + 0.15) {
      const maxCrown = floor + Math.max(c.tunnelHeight, c.chamberHeight) + 2.5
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
    if (pd < 14 && surfaceField(data, c, wx, wz) < 0) opened = true
  }
  if (!opened && h <= y + tol && h > best) { best = h; kind = 'exterior' }
  if (best > -Infinity) return { y: best, kind }
  if (nearestCaveFloor < Infinity) return { y: nearestCaveFloor, kind: 'cave' }
  return { y: h, kind: 'none' }
}

/**
 * Terrain insets (#762, stage S2): one contract for anything set into the terrain rather than
 * stood on top of it. Caves are the insets today; overhanging rock bricks are next.
 *
 * An inset declares four things:
 *
 *  - its footprint: a bounding circle, and a plan test of how near a point is to it;
 *  - the floor it lowers the grid to. The grid is only ever lowered, never raised, and the
 *    lowered grid stays the drivable floor: `heightAt`, the Rapier heightfield, the chase camera,
 *    bots and the nets for broken states all stand on it. This module changes no heights; the
 *    families still carve in their own passes (cavernLayout.ts carveCavern);
 *  - the cells where it draws its own surface (`ownSurface`). There the terrain grid under it is
 *    hidden: the clipmap sinks it out of the way (clipmapField.ts, HOLE_FLAG) and the chunked
 *    fallback leaves it out (mesh.ts), so the pit under a cavern's hill neither doubles the
 *    surface nor casts shadows. Each family leaves a rim of at least one cell to the grid;
 *  - a roof query: the height of the rock over a point, for whoever must not put something
 *    inside it (the camera lens, a vehicle re-seated on a rebuild, scenery).
 *
 * Families, and what each declares today:
 *
 *  - `cavern` (`data.caverns`: hillside caverns, through tunnels, volcano chambers, burrows
 *    and sea caves): every part. The plan test is `nearOneCavern`, the roof is the
 *    uncarved hill (`cavernRoofAt`), the own surface is `cavernOwnSurface`.
 *  - `spring-cave` (`data.caves`): footprint and plan test of an open spring's hollow. It is carved
 *    ground under open sky (#819), so it declares no own surface and no roof (NaN).
 *
 * Pure TypeScript with no Three.js, DOM or Rapier imports, deterministic.
 */
import { drain, type SliceStep } from '../../core/sliced'
import type { TerrainData } from './generate'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { wrapDelta } from '../../../shared/wrap'
import { CAVERN_REACH, type CavernPlacement, planDistance, toLocal } from './caves/cavernShape'
import { nearOneCavern } from './caves/cavernLayout'
import { type InsetCells, cavernOwnSurface, cavernRoofAt } from './caves/cavernVolume'
import type { SpringCavePlacement } from './springCaveLayout'

export type { InsetCells }

/**
 * No grid cell an inset lowers may lie nearer a road's centreline than this (m): a carve never
 * reaches a road. Held by the burrow survey (caves/hillsideBurrows.ts verifyCarveCellsSafe).
 */
export const INSET_CARVE_ROAD_CLEAR = 23
/**
 * No rock surface an inset or a cliff draws in place of the plain grid (a re-split cliff cell, an
 * overhanging brick) may stand nearer a road's centreline than this (m): the road keeps its flat
 * and shoulder, and a margin. The chunked mesh's cliff diagonals hold it (mesh.ts).
 */
export const INSET_SURFACE_ROAD_CLEAR = ROAD_FLAT_HALF + ROAD_SHOULDER + 2

export type InsetFamily = 'cavern' | 'spring-cave'

export interface TerrainInset {
  readonly family: InsetFamily
  /** Centre and radius of everything the inset touches, canonical tile metres. */
  readonly x: number
  readonly z: number
  readonly reach: number
  /**
   * True where (x, z) is within `margin` metres of the inset in plan. With `belowRoofAt`, only
   * where a point at that height is under the inset's roof.
   */
  near(data: TerrainData, x: number, z: number, margin: number, belowRoofAt?: number): boolean
  /** True where (x, z) is within `margin` metres in plan of ground that has the inset's rock over it. */
  roofed(data: TerrainData, x: number, z: number, margin: number): boolean
  /**
   * Height of the inset's rock surface over (x, z), or NaN where it has none. (x, z) must be the
   * image of the point nearest the inset (wrap first).
   */
  roofAt(data: TerrainData, x: number, z: number, cameraGround?: number): number
  /** Terrain cells the inset draws itself, or null where it draws none. Reads `data.heights` now. */
  ownSurface(data: TerrainData): InsetCells | null
  /** The placement the inset was made from. */
  readonly source: CavernPlacement | SpringCavePlacement
}

const roofLocal = { s: 0, t: 0 }

function cavernInset(c: CavernPlacement): TerrainInset {
  return {
    family: 'cavern',
    x: c.centreX,
    z: c.centreZ,
    reach: c.clearRadius,
    source: c,
    near: (data, x, z, margin, belowRoofAt) => nearOneCavern(data, c, x, z, margin, belowRoofAt),
    roofed(data, x, z, margin) {
      const dx = wrapDelta(x, c.centreX, data.size), dz = wrapDelta(z, c.centreZ, data.size)
      const r = c.clearRadius + margin
      if (dx * dx + dz * dz > r * r) return false
      toLocal(c, c.centreX - dx, c.centreZ - dz, roofLocal)
      if (planDistance(c, roofLocal.s, roofLocal.t) >= margin) return false
      return roofLocal.s >= c.portal && (c.exitPortal === undefined || roofLocal.s <= c.exitPortal)
    },
    roofAt(data, x, z, cameraGround) {
      // The lens ignores roofs within a metre of its support. Check the
      // cheap height first, before measuring every branch in the plan.
      let roof: number | undefined
      if (cameraGround !== undefined) {
        roof = cavernRoofAt(data, c, x, z)
        if (roof - cameraGround <= 1) return NaN
      }
      toLocal(c, x, z, roofLocal)
      if (planDistance(c, roofLocal.s, roofLocal.t) >= CAVERN_REACH) return NaN
      return roof ?? cavernRoofAt(data, c, x, z)
    },
    ownSurface: data => cavernOwnSurface(data, c),
  }
}

/** Distance in plan from (dx, dz), relative to the mouth, to a spring's hollow and pool. */
function springCavePlan(c: SpringCavePlacement, dx: number, dz: number): number {
  // Along the stream: from the rear chamber wall (depthBack upstream) to the brow (depthFront down).
  const along = dx * c.dirX + dz * c.dirZ
  const across = Math.abs(dz * c.dirX - dx * c.dirZ)
  const clamped = along < -c.depthBack ? -c.depthBack : along > c.depthFront ? c.depthFront : along
  const vault = Math.hypot(along - clamped, Math.max(0, across - c.halfWidth - c.wallThick))
  const px = c.x + dx - c.poolX, pz = c.z + dz - c.poolZ
  const chamber = Math.hypot(px, pz) - c.chamberRadius - c.wallThick
  return Math.min(vault, chamber)
}

function springCaveInset(c: SpringCavePlacement): TerrainInset {
  return {
    family: 'spring-cave',
    x: c.x,
    z: c.z,
    reach: c.clearRadius,
    source: c,
    near(data, x, z, margin) {
      const dx = wrapDelta(x, c.x, data.size), dz = wrapDelta(z, c.z, data.size)
      const r = c.clearRadius + margin
      return dx * dx + dz * dz < r * r
    },
    roofed(data, x, z, margin) {
      const dx = wrapDelta(x, c.x, data.size), dz = wrapDelta(z, c.z, data.size)
      return springCavePlan(c, dx, dz) <= margin
    },
    roofAt: () => NaN,
    ownSurface: () => null,
  }
}

interface Registry {
  caverns: readonly CavernPlacement[] | undefined
  cavernCount: number
  caves: readonly SpringCavePlacement[] | undefined
  caveCount: number
  insets: readonly TerrainInset[]
}
const registries = new WeakMap<TerrainData, Registry>()
const NONE: readonly TerrainInset[] = []

/**
 * Every inset in a world. Cached per terrain data and rebuilt when its cave lists change, so it is
 * cheap to call from a placement loop. Empty with `terrain.caves` off.
 */
export function terrainInsets(data: TerrainData): readonly TerrainInset[] {
  if (!data.settings?.caves) return NONE
  const caverns = data.caverns, caves = data.caves
  const cached = registries.get(data)
  if (cached && cached.caverns === caverns && cached.cavernCount === (caverns?.length ?? 0)
    && cached.caves === caves && cached.caveCount === (caves?.length ?? 0)) return cached.insets
  const insets: TerrainInset[] = []
  for (const c of caverns ?? []) insets.push(cavernInset(c))
  for (const c of caves ?? []) insets.push(springCaveInset(c))
  registries.set(data, { caverns, cavernCount: caverns?.length ?? 0, caves, caveCount: caves?.length ?? 0, insets })
  return insets
}

/** True where (x, z) is within `margin` metres in plan of ground with an inset's rock over it: nothing grows there. */
export function underInsetRoof(data: TerrainData, x: number, z: number, margin = 0): boolean {
  const insets = terrainInsets(data)
  for (let i = 0; i < insets.length; i++) if (insets[i].roofed(data, x, z, margin)) return true
  return false
}

/**
 * The highest inset rock surface over (x, z), any image of the tile, or NaN where none is. The
 * general roof query: a lens, a re-seated vehicle or a placed thing at (x, z) below this height is
 * inside an inset.
 */
export function insetRoofAt(data: TerrainData, x: number, z: number, cameraGround?: number): number {
  const insets = terrainInsets(data)
  let roof = NaN
  for (let i = 0; i < insets.length; i++) {
    const inset = insets[i]
    const dx = wrapDelta(x, inset.x, data.size), dz = wrapDelta(z, inset.z, data.size)
    const r = inset.reach + CAVERN_REACH
    if (dx * dx + dz * dz > r * r) continue
    const h = inset.roofAt(data, inset.x - dx, inset.z - dz, cameraGround)
    if (h === h && !(h <= roof)) roof = h
  }
  return roof
}

/** True where a grid cell an inset lowers would sit too near a road (INSET_CARVE_ROAD_CLEAR). */
export function insetCarveTooNearRoad(data: TerrainData, gridIndex: number): boolean {
  return data.roadDist[gridIndex] < INSET_CARVE_ROAD_CLEAR
}

/** Mask over the whole grid's cells ((resolution - 1)^2, row-major) of cells some inset draws itself; null where none does. */
export function insetHoleCells(data: TerrainData): Uint8Array | null {
  return drain(insetHoleCellsSteps(data))
}

/** `insetHoleCells`, an inset at a time: a brush stroke asks for it while the game goes on (#1557). */
export function* insetHoleCellsSteps(data: TerrainData): Generator<SliceStep, Uint8Array | null> {
  const insets = terrainInsets(data)
  const n = data.resolution - 1
  let mask: Uint8Array | null = null
  for (const inset of insets) {
    const own = inset.ownSurface(data)
    if (!own) continue
    yield
    for (let iz = 0; iz < own.cellsZ; iz++) {
      const gz = own.iz0 + iz
      if (gz < 0 || gz >= n) continue
      for (let ix = 0; ix < own.cellsX; ix++) {
        const gx = own.ix0 + ix
        if (gx < 0 || gx >= n || !own.cells[iz * own.cellsX + ix]) continue
        mask ??= new Uint8Array(n * n)
        mask[gz * n + gx] = 1
      }
    }
  }
  return mask
}

/** Largest sink level a lattice point can carry: two bits in the clipmap atlas (clipmapField.ts). */
export const MAX_SINK_LEVEL = 3

/**
 * Per lattice point of the clipmap atlas (n x n, wrapping, n = resolution - 1), how far the hidden
 * cells reach round it: level k when every cell within k cells of the point (the 2k x 2k block
 * centred on it) is drawn by an inset, up to MAX_SINK_LEVEL. Level 0 points are never moved, so
 * every triangle that touches the visible ground keeps its shape. A vertex at spacing `s` cells
 * sinks only where the level reaches the reach of its triangles (clipmapField.ts), so no sunk
 * triangle spans a cell the grid still draws.
 */
export function insetSinkLevels(data: TerrainData, holes: Uint8Array | null = insetHoleCells(data)): Uint8Array | null {
  if (!holes) return null
  const n = data.resolution - 1
  const wrap = (i: number) => ((i % n) + n) % n
  const level = new Uint8Array(n * n)
  for (let pz = 0; pz < n; pz++) {
    for (let px = 0; px < n; px++) {
      let k = 0
      // Level k + 1 adds the ring of cells between the k block and the k + 1 block.
      while (k < MAX_SINK_LEVEL) {
        const r = k + 1
        let all = true
        for (let dz = -r; dz < r && all; dz++) {
          const onEdge = dz === -r || dz === r - 1
          for (let dx = -r; dx < r; dx += onEdge ? 1 : 2 * r - 1) {
            if (!holes[wrap(pz + dz) * n + wrap(px + dx)]) { all = false; break }
          }
        }
        if (!all) break
        k = r
      }
      level[pz * n + px] = k
    }
  }
  return level
}

/**
 * Ground kept free for the planet's base (#1009). The base is planned after the roads, the rivers, the monument and the
 * ramps, and on a mountain world the places it can stand are few: with every road going somewhere, one new Alpine world
 * in five had none left that a player could drive away from. So its place is chosen once the trunk roads are laid
 * (spaceBaseLayout.ts, keepBasePlace), and what is laid after them goes round it: the outer roads, hill roads, ramps,
 * hot springs, inland lakes, the monument and its road. Before those did, they took the place in more than a quarter of
 * new Alpine worlds, and the base was searched for a second time. The rivers do not go round it: where one crosses it
 * the place is chosen again (keepBasePlaceOffRivers).
 */
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import type { TerrainData } from './generate'

declare module './generate' {
  interface TerrainData {
    /** Where room was kept for the planet's base, and its heading. The base pass asks for this first. */
    keptBase?: { x: number; z: number; yaw: number }
    /** The ground kept. Dropped once the base is stood. */
    keptGround?: KeptGround
  }
}

interface KeptGround {
  /** Every point the base needs, and the box round them. */
  points: readonly { x: number; z: number }[]
  minX: number; maxX: number; minZ: number; maxZ: number
  /** The points and a road's reach round each, on a square lattice KEPT_STEP apart. */
  lattice: Uint8Array
}

/** Water keeps this far (m) from the ground a base needs: the 14 m its site is checked for (spaceBaseLayout.ts, liquidClear), and one over. */
export const KEPT_WATER_CLEAR = 15

/** Metres between points of the lattice. */
const KEPT_STEP = 8
const across = (size: number) => Math.floor(size / KEPT_STEP) + 1

/** Keep every point given, and as far round each as a road's level strip and its blend reach. */
export function keepGround(data: TerrainData, points: readonly { x: number; z: number }[]): void {
  const half = data.size / 2, n = across(data.size), kept = new Uint8Array(n * n), asked = new Uint8Array(n * n)
  const clear = (ROAD_FLAT_HALF + ROAD_SHOULDER) / KEPT_STEP, reach = Math.ceil(clear)
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (const p of points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z)
    const ci = Math.round((p.x + half) / KEPT_STEP), cj = Math.round((p.z + half) / KEPT_STEP)
    if (ci < 0 || cj < 0 || ci >= n || cj >= n || asked[cj * n + ci]) continue
    asked[cj * n + ci] = 1
    for (let j = Math.max(0, cj - reach); j <= Math.min(n - 1, cj + reach); j++) {
      for (let i = Math.max(0, ci - reach); i <= Math.min(n - 1, ci + reach); i++) {
        if ((i - ci) * (i - ci) + (j - cj) * (j - cj) <= clear * clear) kept[j * n + i] = 1
      }
    }
  }
  data.keptGround = { points, minX, maxX, minZ, maxZ, lattice: kept }
}

/** Whether a road's middle here would touch the kept ground. */
export function onKeptGround(data: TerrainData, x: number, z: number): boolean {
  const kept = data.keptGround?.lattice
  if (!kept) return false
  const n = across(data.size), i = Math.round((x + data.size / 2) / KEPT_STEP), j = Math.round((z + data.size / 2) / KEPT_STEP)
  return i >= 0 && j >= 0 && i < n && j < n && kept[j * n + i] === 1
}

/** Whether a point the base needs lies within `reach` (m) of here: for round things, which ask with their own clearance. */
export function nearKeptGround(data: TerrainData, x: number, z: number, reach: number): boolean {
  const kept = data.keptGround
  if (!kept || x < kept.minX - reach || x > kept.maxX + reach || z < kept.minZ - reach || z > kept.maxZ + reach) return false
  return kept.points.some(p => (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < reach * reach)
}

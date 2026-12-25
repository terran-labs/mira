/**
 * Ground kept free for the planet's base (#1009). The base is planned after the roads, the rivers, the monument and the
 * ramps, and on a mountain world the places it can stand are few: with every road going somewhere, one new Alpine world
 * in five had none left that a player could drive away from. So its place is chosen once the trunk roads are laid
 * (spaceBaseLayout.ts, keepBaseSite), and the outer roads, hill roads, ramps and
 * the monument's site go round it. The monument's own road and the rivers do not.
 */
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import type { TerrainData } from './generate'

declare module './generate' {
  interface TerrainData {
    /** Where room was kept for the planet's base, and its heading. The base pass asks for this first. */
    keptBase?: { x: number; z: number; yaw: number }
    /** The ground kept, on a square lattice KEPT_STEP apart. Dropped once the base is stood. */
    keptGround?: Uint8Array
  }
}

/** Metres between points of the lattice. */
const KEPT_STEP = 8
const across = (size: number) => Math.floor(size / KEPT_STEP) + 1

/** Keep every point given, and as far round each as a road's level strip and its blend reach. */
export function keepGround(data: TerrainData, points: readonly { x: number; z: number }[]): void {
  const half = data.size / 2, n = across(data.size), kept = data.keptGround = new Uint8Array(n * n), asked = new Uint8Array(n * n)
  const clear = (ROAD_FLAT_HALF + ROAD_SHOULDER) / KEPT_STEP, reach = Math.ceil(clear)
  for (const p of points) {
    const ci = Math.round((p.x + half) / KEPT_STEP), cj = Math.round((p.z + half) / KEPT_STEP)
    if (ci < 0 || cj < 0 || ci >= n || cj >= n || asked[cj * n + ci]) continue
    asked[cj * n + ci] = 1
    for (let j = Math.max(0, cj - reach); j <= Math.min(n - 1, cj + reach); j++) {
      for (let i = Math.max(0, ci - reach); i <= Math.min(n - 1, ci + reach); i++) {
        if ((i - ci) * (i - ci) + (j - cj) * (j - cj) <= clear * clear) kept[j * n + i] = 1
      }
    }
  }
}

export function onKeptGround(data: TerrainData, x: number, z: number): boolean {
  const kept = data.keptGround
  if (!kept) return false
  const n = across(data.size), i = Math.round((x + data.size / 2) / KEPT_STEP), j = Math.round((z + data.size / 2) / KEPT_STEP)
  return i >= 0 && j >= 0 && i < n && j < n && kept[j * n + i] === 1
}

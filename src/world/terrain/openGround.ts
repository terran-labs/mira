import { forestOccupancy } from './forest'
import type { TerrainData } from './generate'
import { SceneryOccupancy } from './sceneryOccupancy'
import type { TerrainStaticObstacle } from '../Terrain'

/** What stands on a world: the circles the bots steer round, and where whole cliffs of rock are. */
interface Standing {
  obstacles(): readonly TerrainStaticObstacle[]
  rockOver?(x: number, z: number, r: number): boolean
}

/**
 * Where an animal may walk: whether the ground within `r` of a spot is clear of every trunk, boulder and
 * stone, and of all of a cliff's rock, not only the circle in its middle that the bots go round (#820).
 */
export function openGround(data: TerrainData, standing: readonly (Standing | null | undefined)[]) {
  const forest = forestOccupancy(data), rocks = new SceneryOccupancy(data.size)
  for (const things of standing) for (const { x, z, radius } of things?.obstacles() ?? []) {
    rocks.register({ x, z, radius, clearance: 0, category: 'rock' })
  }
  const clear = (x: number, z: number, r: number) => !forest.overlaps(x, z, r) && !rocks.overlaps(x, z, r)
  const open = (x: number, z: number, r: number) => clear(x, z, r) && !standing.some(things => things?.rockOver?.(x, z, r))
  return { clear, open }
}

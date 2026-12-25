/**
 * Nothing is laid on the ground kept for a planet's base (#1009).
 *
 * The bug this catches: a new Alpine world picks its base a place, and then a hot spring, a lake or the monument's
 * road is laid across it. The base is left with whatever other shelf there is, and in 4 of 48 new worlds there was none
 * a player could drive away from. In world 30 a hot spring and the monument's road took the place, in world 19 a lake.
 *
 * Rivers are left out on purpose: they are routed over the whole mountain and do cross a kept place in some worlds.
 * Read when the monument's pass is done, because the base's own pass drops what was kept.
 */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { defaultPasses, generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { onKeptGround } from '../../src/world/terrain/keptGround'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

/** The middle of the kept ground: every point with kept ground 24 m each way, so its margin is not counted. */
function middleOfKeptGround(data: TerrainData): { x: number; z: number }[] {
  const points: { x: number; z: number }[] = [], half = data.size / 2, ways = [-24, -16, -8, 0, 8, 16, 24]
  for (let z = -half; z <= half; z += 8) for (let x = -half; x <= half; x += 8) {
    if (onKeptGround(data, x, z) && ways.every(dx => ways.every(dz => onKeptGround(data, x + dx, z + dz)))) points.push({ x, z })
  }
  return points
}

describe('nothing is laid on the ground kept for a base (#1009)', () => {
  it.each([19, 30])('alpine seed %i: springs, lakes, the monument and its road go round it', seed => {
    applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
    snapSeaLevel()
    const all = defaultPasses()
    const data = generateTerrain(seed, currentTerrainSettings(), { passes: all.slice(0, all.findIndex(pass => pass.name === 'monument') + 1) })
    const kept = middleOfKeptGround(data)
    expect(kept.length, 'a place was kept').toBeGreaterThan(20)

    const monument = data.monument!, road = data.roads[data.monumentRoad?.road ?? -1]
    const laid = [
      ...data.lava.pools.filter(pool => pool.hotSpring).map(pool => ({ what: 'hot spring', x: pool.x, z: pool.z, reach: pool.radius })),
      ...(data.inlandLakes ?? []).map(lake => ({ what: 'lake', x: lake.x, z: lake.z, reach: lake.radius })),
      { what: 'monument', x: monument.x, z: monument.z, reach: monument.radius },
      ...(road?.points ?? []).map(p => ({ what: 'monument road', x: p.x, z: p.z, reach: ROAD_FLAT_HALF })),
    ]
    const onIt = laid.filter(thing => kept.some(p => Math.hypot(p.x - thing.x, p.z - thing.z) < thing.reach)).map(thing => thing.what)
    expect([...new Set(onIt)]).toEqual([])
  })
})

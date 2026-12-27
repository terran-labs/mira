/**
 * #1225: the Moon is dry and draws no sea, but its deepest craters lie under its sea setting, so the game's lookup answered
 * "water" there, with nothing drawn. A dry world holds only the liquids it lists.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { lampDepth } from '../../src/vehicles/effects/lamps'
import { PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { waterBodyAt } from '../../src/world/water/waterBody'
import { sharedTerrain } from './sharedTerrain'

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved); snapSeaLevel() })

/** The game's own lookup on a finished world, without the meshes and the renderer it is usually built with. */
function world(id: string, seed: number) {
  applyPlanet(id, seed, { source: 'preset', resetWorld: true }); snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data)
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
    data, sampler, version: 1, hCacheVer: -1, inlandBoundsVer: -1, liquidCacheVer: -1, liquidCacheSea: NaN, riversCacheVer: -1, riversCacheSea: NaN,
    bodies: { sea: { kind: 'sea', liquid: 'water', frozen: false }, inland: { kind: 'inland', liquid: 'water', frozen: false } },
  }) as ProceduralTerrain
  const wet: { x: number; z: number; ground: number }[] = [], half = data.size / 2
  let lowest = Infinity
  for (let x = -half + 4; x < half; x += 8) for (let z = -half + 4; z < half; z += 8) {
    const ground = sampler.heightAt(x, z)
    lowest = Math.min(lowest, ground)
    if (terrain.liquidKindAt(x, z) !== null || terrain.liquidLevelAt(x, z) > ground) wet.push({ x, z, ground })
  }
  return { data, wet, lowest }
}

describe('a dry world has no sea', () => {
  const dry = PLANETS.filter((p) => Number(p.values['terrain.dry'] ?? 0) > 0).map((p) => p.id)

  it.each(dry.flatMap((id) => [[id, 7], [id, 4242]] as [string, number][]))('%s, seed %i: no liquid but in the bodies it lists', (id, seed) => {
    const { data, wet, lowest } = world(id, seed)
    const unlisted = wet.filter((p) => !waterBodyAt(data, p.x, p.z, p.ground, seaLevel(), worldSeaKind.value as number))
    expect(unlisted.length, `spots with liquid nobody lists, the first ${JSON.stringify(unlisted[0])}`).toBe(0)
    expect(lampDepth(lowest), 'a lamp on the lowest ground is not under water').toBe(-Infinity)
  })

  it.each(['ares', 'desert'])('%s keeps its water', (id) => {
    expect(world(id, 7).wet.length).toBeGreaterThan(0)
  })
})

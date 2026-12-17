import { expect, it, vi } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { ALPINE_VALLEY_SEED } from '../../src/world/terrain/alpineValley'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { worldSeaKind } from '../../src/world/terrain/settings'

it('finds the Alpine Ascent lake and keeps the lakeside road dry after terrain transfer', async () => {
  const recipe = PLANETS.find(planet => planet.id === 'alpine')!
  const settings = { ...settingsForRecipe(recipe), alpineAscent: 1, treeCover: 0.7 }
  type Request = { key: string; seed: number; settings: typeof settings }
  type Reply = { data?: TerrainData; error?: string }
  const inbox: { reply?: Reply } = {}
  // Run the production worker handler and send its reply through the same structured
  // clone and transfer list, without starting a separate worker in Vitest.
  const scope = {
    onmessage: null as ((event: { data: Request }) => void) | null,
    postMessage(reply: Reply, transfer?: Transferable[]) {
      inbox.reply = structuredClone(reply, { transfer })
    },
  }
  const savedSea = worldLavaAltitude.value
  const savedKind = worldSeaKind.value
  vi.stubGlobal('self', scope)
  try {
    await import('../../src/world/terrain/terrainWorker')
    scope.onmessage?.({ data: { key: 'alpine-ascent', seed: ALPINE_VALLEY_SEED, settings } })
    const data = inbox.reply?.data
    if (!data) throw new Error(inbox.reply?.error ?? 'The terrain worker produced no reply')
    const ascent = data.alpineAscent
    const lake = ascent?.lake
    if (!ascent || !lake) throw new Error('The Alpine Ascent lake was missing from the worker reply')
    const roadPoints = ascent.route.slice(1)
    const distanceToLake = (point: { x: number; z: number }) => Math.hypot(point.x - lake.x, point.z - lake.z)
    const road = roadPoints.reduce((nearest, point) => distanceToLake(point) < distanceToLake(nearest) ? point : nearest)

    params.set(worldLavaAltitude.def.id, Number(recipe.values[worldLavaAltitude.def.id]))
    params.set(worldSeaKind.def.id, Number(recipe.values[worldSeaKind.def.id]))
    snapSeaLevel()
    const sampler = new HeightSampler(data)
    // Like world-water.test.ts, use the real terrain methods without constructing
    // renderer systems. The liquid query initializes its caches on first use.
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
      data, sampler, version: 1,
      bodies: {
        sea: { kind: 'sea', liquid: 'water', frozen: false },
        inland: { kind: 'inland', liquid: 'water', frozen: false },
      },
    }) as ProceduralTerrain

    expect(terrain.liquidBodyAt(lake.x, lake.z)).toEqual({ kind: 'inland', liquid: 'water', frozen: false })
    expect(terrain.liquidLevelAt(lake.x, lake.z)).toBe(lake.surface)
    expect(terrain.liquidHeightAt(lake.x, lake.z)).toBeGreaterThan(sampler.heightAt(lake.x, lake.z))
    expect(terrain.liquidBodyAt(road.x, road.z)).toBeNull()
    expect(terrain.liquidHeightAt(road.x, road.z)).toBeLessThanOrEqual(sampler.heightAt(road.x, road.z))
    expect(terrain.liquidKindAt(lake.x, lake.z)).toBe('water')
  } finally {
    vi.unstubAllGlobals()
    params.set(worldLavaAltitude.def.id, savedSea)
    params.set(worldSeaKind.def.id, savedKind)
    snapSeaLevel()
  }
})

/**
 * Watch your world being made (#873): the share of a world's build that is done, counted from
 * the terrain worker's stage reports.
 *
 * The bugs this catches: a planet drawn as made before its ground is (reports for another world
 * counted, or the count running ahead), and a planet that stays bare rock after its world has
 * arrived or its worker has failed, which the dive would then fly into.
 */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, passesForWorld } from '../../src/world/terrain/generate'
import { requestTerrain, type TerrainWorkerLike } from '../../src/world/terrain/terrainWorkerClient'
import { beginMaking, finishMaking, makingNow, stageMade, watchWorldMade } from '../../src/world/terrain/worldMaking'

describe('watch your world being made (#873)', () => {
  it('is off unless the player turns it on', () => {
    expect(watchWorldMade.def.default).toBe(0)
  })

  it('counts only this world, never backwards, and is whole only when the world arrives', () => {
    beginMaking('a', ['shape', 'lava', 'roads'])
    expect(makingNow()!.made).toBe(0)
    stageMade('b', 'roads')
    expect(makingNow()!.made).toBe(0)
    stageMade('a', 'lava')
    const afterLava = makingNow()!.made
    expect(afterLava).toBeGreaterThan(0)
    stageMade('a', 'shape')
    expect(makingNow()!.made).toBe(afterLava)
    stageMade('a', 'a stage nobody listed')
    stageMade('a', 'roads')
    stageMade('a', 'another')
    // Every stage reported, and the world still has to arrive.
    expect(makingNow()!.made).toBeLessThan(1)
    finishMaking('b')
    expect(makingNow()!.finished).toBe(false)
    finishMaking('a')
    expect(makingNow()).toMatchObject({ key: 'a', made: 1, finished: true })
  })

  it('names the stages a real build reports, in the order it reports them', () => {
    applyPlanet('volcanic', 4, { nameSeed: 1, fresh: true })
    const settings = { ...currentTerrainSettings() }
    const listed = passesForWorld({ settings }).map(pass => pass.name)
    const reported: string[] = []
    generateTerrain(4, settings, { onPass: name => reported.push(name) })
    expect(reported).toEqual(listed)
    applyPlanet('volcanic', 1, { nameSeed: 0 })
  })

  it('hears the worker through the same request the terrain makes', async () => {
    const listeners = new Set<(event: Event) => void>()
    const worker: TerrainWorkerLike = {
      postMessage: () => {
        queueMicrotask(() => {
          for (const l of listeners) l({ data: { key: 'w', progress: 'shape' } } as MessageEvent)
          for (const l of listeners) l({ data: { key: 'w', error: 'stopped here' } } as MessageEvent)
        })
      },
      addEventListener: (type, listener) => { if (type === 'message') listeners.add(listener) },
      removeEventListener: (_type, listener) => { listeners.delete(listener) },
    }
    beginMaking('w', ['shape', 'lava'])
    await requestTerrain(worker, 'w', 1, {} as never)
    expect(makingNow()!.made).toBeCloseTo(1 / 3)
  })
})

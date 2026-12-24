/**
 * Watch your world being made (#873): the share of a world's build that is done, counted from
 * the terrain worker's stage reports.
 *
 * The bugs this catches: a planet drawn as made before its ground is (reports for another world
 * counted, or the count running ahead), and a planet that stays bare rock after its world has
 * arrived or its worker has failed, which the dive would then fly into. Two worlds can be
 * building at once (the one dived into and the room's own): neither may move the other's count.
 */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, passesForWorld } from '../../src/world/terrain/generate'
import { requestTerrain, type TerrainWorkerLike, WORKER_LAST_STAGE } from '../../src/world/terrain/terrainWorkerClient'
import { beginMaking, finishMaking, makingNow, stageMade, workerStages } from '../../src/world/terrain/worldMaking'

describe('watch your world being made (#873)', () => {
  it('counts only this world, never backwards, and stops being watched only when the world arrives', () => {
    beginMaking('a', ['shape', 'lava', 'roads'])
    expect(makingNow('a')!.made).toBe(0)
    stageMade('b', 'roads')
    expect(makingNow('a')!.made).toBe(0)
    stageMade('a', 'lava')
    const afterLava = makingNow('a')!.made
    expect(afterLava).toBeGreaterThan(0)
    stageMade('a', 'shape')
    expect(makingNow('a')!.made).toBe(afterLava)
    stageMade('a', 'a stage nobody listed')
    stageMade('a', 'roads')
    stageMade('a', 'another')
    // Every stage reported, and the world still has to arrive.
    expect(makingNow('a')!.made).toBeLessThan(1)
    finishMaking('b')
    expect(makingNow('a')).not.toBeNull()
    finishMaking('a')
    // Arrived: nothing is being made, and the dive shows the world whole.
    expect(makingNow('a')).toBeNull()
  })

  it('keeps two worlds building at once apart', () => {
    // The world dived into, then the room's own asked for while the first is still building.
    beginMaking('dived', ['shape', 'lava'])
    stageMade('dived', 'shape')
    const before = makingNow('dived')!.made
    beginMaking('room', ['shape', 'lava'])
    expect(makingNow('dived')!.made).toBe(before)
    expect(makingNow('room')!.made).toBe(0)
    stageMade('room', 'lava')
    expect(makingNow('dived')!.made).toBe(before)
    // The other world arriving does not finish this one.
    finishMaking('room')
    expect(makingNow('dived')!.made).toBe(before)
    expect(makingNow('a world nobody asked for')).toBeNull()
    finishMaking('dived')
  })

  it('names the stages a real build reports, in the order it reports them', () => {
    applyPlanet('volcanic', 4, { nameSeed: 1, fresh: true })
    const settings = { ...currentTerrainSettings() }
    const listed = passesForWorld({ settings }).map(pass => pass.name)
    const reported: string[] = []
    generateTerrain(4, settings, { onPass: name => reported.push(name) })
    expect(reported).toEqual(listed)
    // The worker sends one more after the passes (terrainWorker.ts). Counted in the order a real
    // build sends them, every report moves the count on, and the world is still not whole.
    const stages = workerStages(listed)
    expect(stages).toEqual([...reported, WORKER_LAST_STAGE])
    beginMaking('real', stages)
    let last = 0
    for (const stage of stages) {
      stageMade('real', stage)
      expect(makingNow('real')!.made).toBeGreaterThan(last)
      last = makingNow('real')!.made
    }
    expect(last).toBeLessThan(1)
    finishMaking('real')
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
    expect(makingNow('w')!.made).toBeCloseTo(1 / 3)
    finishMaking('w')
  })
})

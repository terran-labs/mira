import { afterEach, expect, it, vi } from 'vitest'
import { Galaxy } from '../../src/ui/galaxy/Galaxy'
import { PresentClock } from '../../src/ui/galaxy/presentClock'
afterEach(() => vi.unstubAllGlobals())
it('restores the recipe slot and Custom cache after a saved flight and rejects late paint', () => {
  const workers: any[] = []
  class Worker {
    onmessage?: (event: any) => void
    jobs: any[] = []
    constructor() { workers.push(this) }
    postMessage(job: unknown) { this.jobs.push(job) }
    terminate() {}
  }
  vi.stubGlobal('Worker', Worker)
  const parent = { id: 'alpine', seed: 4, land: 1, sea: 2, glow: false }
  const custom = { id: 'custom', seed: 7, recipe: 'desert', overrides: { 'world.seaKind': 0 }, mapVariant: 'custom-current' }
  const original = structuredClone(parent), customBefore = structuredClone(custom), cache = { data: new Uint8Array([4]) }
  const g: any = Object.assign(Object.create(Galaxy.prototype), {
    options: { worlds: [parent, custom] }, maps: new Map([['custom:retained:1024', cache]]), queue: [], worker: null,
    painting: false, active: true, chosen: -1, layers: ['old'], closeKey: 'custom:retained:1024', present: new PresentClock(0),
    // Relief heights (planetRelief.ts) as the constructor leaves them, with the slot's old height layer up.
    reliefLayers: ['old'], reliefCloseIndex: 0, reliefRefused: new Set(),
  })
  const release = g.savedWorldTarget('alpine', 99, { 'world.seaKind': 1 }, 'saved-id')
  expect(parent.seed).toBe(99)
  // The slot's heights belong to the world flown from: they are dropped with its colour.
  expect(g.reliefLayers[0]).toBe('')
  expect(g.reliefCloseIndex).toBe(-1)
  const worker = workers[0], obsolete = worker.jobs[0]
  expect(obsolete.overrides).toEqual({ 'world.seaKind': 1 })
  release(); release()
  expect(parent).toEqual(original); expect(custom).toEqual(customBefore)
  // Back home, the saved world's heights are not taken for the recipe's: the layer waits for its own.
  expect(g.reliefLayers[0]).toBe('')
  expect(g.reliefCloseIndex).toBe(-1)
  expect(g.maps.get('custom:retained:1024')).toBe(cache)
  worker.onmessage({ data: { ...obsolete, data: new Uint8ClampedArray(4) } })
  expect(g.maps.has(obsolete.key)).toBe(false)
  expect(g.queue.every((job: any) => !job.key.includes('saved-id'))).toBe(true)
  expect(g.savedTarget).toBe(false)
})

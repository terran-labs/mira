import { afterEach, expect, it, vi } from 'vitest'
import { Galaxy, siteObserver } from '../../src/ui/galaxy/Galaxy'
import { planetMapSite } from '../../src/world/planetMapSite'
import { sunSpatialScale, sunTilt } from '../../src/world/sky/skyParams'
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

it('aims a dive into a saved world at its remembered landing before its globe is painted (#1004)', () => {
  vi.stubGlobal('Worker', class { postMessage() {} terminate() {} })
  const world = { id: 'volcanic', seed: 4, land: 1, sea: 2, glow: false }, before = structuredClone(world), landing = planetMapSite(700, -200, 2048)
  const g: any = Object.assign(Object.create(Galaxy.prototype), {
    options: { worlds: [world] }, maps: new Map(), queue: [], worker: null, painting: false, active: false, chosen: 0, layers: [''], closeKey: '',
    present: new PresentClock(0), reliefLayers: [''], reliefCloseIndex: -1, reliefRefused: new Set(), flight: { start: 0, duration: 2400 },
  })
  const release = g.savedWorldTarget('volcanic', 99, {}, 'saved-id', landing)
  expect(g.landingObserver(world)).toEqual(siteObserver(landing, sunSpatialScale.def.default, sunTilt.def.default))
  release()
  expect(world).toEqual(before)
})

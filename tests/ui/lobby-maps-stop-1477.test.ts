import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Galaxy, siteObserver } from '../../src/ui/galaxy/Galaxy'
import { Shell } from '../../src/ui/Shell'

// Painting a lobby planet generates a terrain, and a rolled seed one whole world more. While a world is being
// entered that work ran beside it and slowed all of it on a phone (#1477).
interface Job { key: string; worldId: string; seed: number; width: number; site?: number[] }
class FakeWorker {
  onmessage?: (event: { data: unknown }) => void
  jobs: Job[] = []
  ended = false
  constructor() { workers.push(this) }
  postMessage(job: Job) { this.jobs.push(job) }
  terminate() { this.ended = true }
}
let workers: FakeWorker[] = []
const SITE = [0.6, 0, 0.8]
/** The job being worked on, or undefined when no worker is alive with one. */
const busy = () => { const worker = workers.at(-1); return worker && !worker.ended ? worker.jobs.at(-1) : undefined }
const finish = (site: number[] = SITE) => {
  const worker = workers.at(-1)!, job = worker.jobs.at(-1)!
  worker.onmessage!({ data: { key: job.key, width: job.width, height: job.width / 2, data: new Uint8ClampedArray(4), site } })
}
beforeEach(() => { workers = []; vi.stubGlobal('Worker', FakeWorker); vi.stubGlobal('cancelAnimationFrame', () => {}); vi.stubGlobal('requestAnimationFrame', () => 0) })
afterEach(() => vi.unstubAllGlobals())

const IDS = ['volcanic', 'ice', 'desert', 'alpine']
function lobby() {
  const g: any = Object.assign(Object.create(Galaxy.prototype), {
    // Rolled seeds: none has its landing in the table.
    options: { worlds: IDS.map((id, i) => ({ id, seed: 1000 + i, land: 0, sea: 0, glow: false })) },
    maps: new Map(), queue: [], worker: null, painting: false, active: true, chosen: -1, diving: false,
    gl: { isContextLost: () => false }, reliefRefused: new Set(), present: { now: 0, resume() {} }, target: [0, 0, 0],
    lookOf: () => null, startReturn: () => {}, release: () => {},
    syncPresence: () => {}, releaseRevealHold: () => {}, acquire: () => {},
  })
  // Only the part of choose() that asks for a map: the rest needs the page.
  g.choose = (id: string) => { g.chosen = IDS.indexOf(id); g.request(g.options.worlds[g.chosen], [1024, 512], true) }
  return g
}

it('a tap ends the map being painted and paints only the planet flown to', () => {
  const g = lobby(); g.paintMaps()
  finish(); expect(busy()?.worldId).toBe('ice')
  const interrupted = workers.at(-1)!
  void g.descend('desert')
  expect(interrupted.ended).toBe(true)
  expect(busy()?.worldId).toBe('desert')
  finish(); expect(busy()?.worldId).toBe('desert')
  finish(); expect(busy()).toBeUndefined()
  expect([...new Set(g.queue.map((job: Job) => job.worldId))].sort()).toEqual(['alpine', 'ice'])
})

it('does not interrupt the planet flown to, and aims at the landing of its rolled seed when the map arrives', () => {
  const g = lobby(); g.paintMaps()
  const own = workers.at(-1)!
  void g.descend('volcanic')
  expect(own.ended).toBe(false)
  const world = g.options.worlds[0]
  g.present.now = 900
  expect(g.landingObserver(world)).toEqual({ longitude: 0, latitude: 0 })
  finish()
  const { scale, tilt } = g.siteSettings(world), landing = siteObserver(SITE as [number, number, number], scale, tilt)
  // No jump: the turn to the landing starts from where the dive was heading.
  expect(g.landingObserver(world).longitude).toBeCloseTo(0, 10)
  g.present.now = g.flight.duration
  expect(g.landingObserver(world).longitude).toBeCloseTo(landing.longitude, 10)
  expect(g.landingObserver(world).latitude).toBeCloseTo(landing.latitude, 10)
})

it('paints nothing under the cover', () => {
  const g = lobby(); g.paintMaps()
  void g.descend('desert')
  expect(busy()?.worldId).toBe('desert')
  g.finishDivePresentation(true)
  expect(workers.every(worker => worker.ended)).toBe(true)
  const made = workers.length
  g.next()
  expect(workers).toHaveLength(made)
})

it('a dive that ends in the lobby goes on with the missing maps and keeps the finished ones', () => {
  const g = lobby(); g.paintMaps()
  finish()
  const fire = g.maps.get(g.mapKey(g.options.worlds[0], [512, 256]))
  void g.descend('desert'); g.finishDivePresentation(true); g.home()
  const painted: string[] = []
  for (let job = busy(); job; job = busy()) { painted.push(`${job.worldId}:${job.width}`); finish() }
  expect(painted.sort()).toEqual(['alpine:512', 'desert:1024', 'desert:512', 'ice:512'])
  expect(g.maps.get(g.mapKey(g.options.worlds[0], [512, 256]))).toBe(fire)
})

it('going back to the resting view stops or repeats nothing', () => {
  const g = lobby(); g.paintMaps()
  const worker = workers.at(-1)!
  g.home()
  expect(workers).toEqual([worker])
  expect(worker.jobs).toHaveLength(1)
})

it('a visit straight into a world paints nothing until the lobby is opened', () => {
  const g = lobby()
  g.stopMaps(); g.paintMaps(); g.home()
  expect(workers).toHaveLength(0)
  // The world is entered, and later the player comes back to the lobby.
  g.enabled = false; g.queue.length = 0
  g.enabled = true; g.paintMaps()
  expect(busy()?.worldId).toBe('volcanic')
})

it('a visit straight into a world that never gets in has its planets painted', () => {
  vi.useFakeTimers()
  try {
    for (const dropping of [false, true]) {
      workers = []
      const g = lobby(), shell = Object.assign(Object.create(Shell.prototype), { galaxy: g })
      shell.holdMapsForEntry(); g.paintMaps()
      expect(workers).toHaveLength(0)
      shell.dropping = dropping
      vi.runAllTimers()
      // An entry under way by then keeps the painter out.
      expect(busy()?.worldId).toBe(dropping ? undefined : 'volcanic')
    }
  } finally { vi.useRealTimers() }
})

it('the close map takes its landing from the small one, so the world is not generated again for it', () => {
  const g = lobby(); g.paintMaps()
  expect(busy()?.site).toBeUndefined()
  finish(); g.stopMaps()
  void g.descend('volcanic')
  expect(busy()).toMatchObject({ worldId: 'volcanic', width: 1024, site: SITE })
})

it('the worker answers with the landing it was given', async () => {
  const scope: any = { postMessage: vi.fn() }
  vi.stubGlobal('self', scope)
  await import('../../src/world/terrain/terrainWorker')
  scope.onmessage({ data: { kind: 'planetMap', key: 'k', id: 'volcanic', seed: 1001, width: 64, height: 32, site: SITE } })
  expect(scope.postMessage.mock.calls[0][0]).toMatchObject({ key: 'k', site: SITE })
})

it.each([[true, 0], [false, 1]])('entering without a flight stops the maps; entered: %s', async (entered, resumed) => {
  vi.stubGlobal('document', { documentElement: { classList: { toggle() {}, add() {}, remove() {} } }, hidden: false })
  const galaxy = { stopMaps: vi.fn(), resumeMaps: vi.fn() }
  const shell = Object.assign(Object.create(Shell.prototype), {
    galaxy, game: {}, overlay: {}, abort: new AbortController(), audio: { holdLoadingAudio: () => () => {}, roomArrival() {} },
    waitForEntryWorld: async () => { expect(galaxy.stopMaps).toHaveBeenCalledOnce() }, warmEntryGraphics: async () => {},
    closeMenu: vi.fn(), showHelp: vi.fn(), element: { classList: { add() {}, remove() {} }, querySelector: () => null },
  })
  await shell.enterWithoutFlight(() => entered)
  expect(galaxy.stopMaps).toHaveBeenCalledOnce()
  expect(galaxy.resumeMaps).toHaveBeenCalledTimes(resumed)
})

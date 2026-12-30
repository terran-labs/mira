import { beforeEach, expect, it, vi } from 'vitest'
import { makeColony, type ColonyPart, type ColonySite } from '../../src/world/riftTraffic/colony'

const build = vi.hoisted(() => ({
  port: vi.fn(), town: vi.fn(), fleet: vi.fn(), frame: vi.fn(), task: vi.fn(),
}))

vi.mock('../../src/world/spaceport/index', () => ({ makeSpaceport: build.port }))
vi.mock('../../src/world/architecture/riftColony/index', () => ({ makeTown: build.town }))
vi.mock('../../src/world/riftTraffic/fleet', () => ({ makeFleet: build.fleet }))
vi.mock('../../src/core/sliced', () => ({ nextFrame: build.frame, nextTask: build.task }))

const site = {} as ColonySite
let cancelled: boolean
let events: string[]

function part(name: string): ColonyPart {
  events.push(name)
  return {
    fixedUpdate() {}, draw() {}, meshes: () => [],
    dispose() { events.push('drop ' + name) },
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  cancelled = false
  events = []
  build.port.mockImplementation(() => part('port'))
  build.town.mockImplementation(async () => ({ ...part('town'), roads: {} }))
  build.fleet.mockImplementation(async () => part('fleet'))
  build.frame.mockImplementation(async () => { events.push('frame') })
  build.task.mockResolvedValue(undefined)
})

it('lets the cover paint between builds and gives the fleet the finished town roads', async () => {
  const colony = await makeColony(site, () => cancelled)
  expect(events).toEqual(['port', 'frame', 'town', 'frame', 'fleet'])
  expect(build.fleet.mock.calls[0][4]).toHaveProperty('roads')
  colony!.dispose()
  expect(events.slice(-3)).toEqual(['drop fleet', 'drop town', 'drop port'])
})

it('releases the port when the town stops building during a world change', async () => {
  build.town.mockImplementation(async (_site, stale) => {
    await Promise.resolve()
    cancelled = true
    return stale() ? undefined : part('town')
  })
  expect(await makeColony(site, () => cancelled)).toBeUndefined()
  expect(events).toEqual(['port', 'frame', 'drop port'])
  expect(build.fleet).not.toHaveBeenCalled()
})

it('drops both sites if a player leaves before the fleet starts', async () => {
  build.frame.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => { cancelled = true })
  expect(await makeColony(site, () => cancelled)).toBeUndefined()
  expect(events).toEqual(['port', 'town', 'drop town', 'drop port'])
  expect(build.fleet).not.toHaveBeenCalled()
})

it('cleans up the port if building the town fails', async () => {
  build.town.mockRejectedValue(new Error('town construction failed'))
  await expect(makeColony(site, () => false)).rejects.toThrow('town construction failed')
  expect(events).toEqual(['port', 'frame', 'drop port'])
})

it('keeps the cover waiting while the convoy yields to the scenery', async () => {
  build.fleet.mockImplementation(async () => ({
    ...part('fleet'),
    async warm() { await Promise.resolve(); await Promise.resolve(); events.push('convoy') },
  }))
  const colony = await makeColony(site, () => cancelled)
  await colony!.warm!({ draw() {}, yieldFrame: async () => {} })
  expect(events.at(-1)).toBe('convoy')
  colony!.dispose()
})

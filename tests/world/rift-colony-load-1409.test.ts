import { beforeEach, expect, it, vi } from 'vitest'
import { makeColony, type ColonyPart, type ColonySite } from '../../src/world/riftTraffic/colony'

const build = vi.hoisted(() => ({
  dropTrucks: vi.fn(), port: vi.fn(), town: vi.fn(), fleet: vi.fn(), task: vi.fn(),
}))

vi.mock('../../src/world/spaceport/index', () => ({ makeSpaceport: build.port }))
vi.mock('../../src/world/architecture/riftColony/index', () => ({ makeTown: build.town }))
vi.mock('../../src/world/riftTraffic/fleet', () => ({ makeFleet: build.fleet, prepareTrucks: async () => ({ dispose: build.dropTrucks }) }))
vi.mock('../../src/core/sliced', () => ({ nextTask: build.task }))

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
  build.task.mockResolvedValueOnce(undefined).mockImplementation(async () => { events.push('task') })
})

it('lets the cover paint between builds and gives the fleet the finished town roads', async () => {
  const colony = await makeColony(site, () => cancelled)
  expect(events).toEqual(['port', 'task', 'town', 'task', 'fleet'])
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
  expect(events).toEqual(['port', 'task', 'drop port'])
  expect(build.fleet).not.toHaveBeenCalled()
  expect(build.dropTrucks).toHaveBeenCalledOnce()
})

it('drops both sites if a player leaves before the fleet starts', async () => {
  build.task.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => { cancelled = true })
  expect(await makeColony(site, () => cancelled)).toBeUndefined()
  expect(events).toEqual(['port', 'town', 'drop town', 'drop port'])
  expect(build.fleet).not.toHaveBeenCalled()
  expect(build.dropTrucks).toHaveBeenCalledOnce()
})

it('cleans up the port if building the town fails', async () => {
  build.town.mockRejectedValue(new Error('town construction failed'))
  await expect(makeColony(site, () => false)).rejects.toThrow('town construction failed')
  expect(events).toEqual(['port', 'task', 'drop port'])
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

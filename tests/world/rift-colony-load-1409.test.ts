import { beforeEach, expect, it, vi } from 'vitest'
import { makeColony, type ColonyPart, type ColonySite } from '../../src/world/riftTraffic/colony'

const build = vi.hoisted(() => ({
  port: vi.fn(), town: vi.fn(), task: vi.fn(),
}))

vi.mock('../../src/world/spaceport/index', () => ({ makeSpaceport: build.port }))
vi.mock('../../src/world/architecture/marsMetropolis/index', () => ({ makeMarsMetropolis: build.town }))
vi.mock('../../src/core/sliced', () => ({ nextTask: build.task }))

// A world without a race crater: the colony is the port and the town, nothing else.
const site = { ground: { data: {} } } as unknown as ColonySite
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
  build.task.mockResolvedValueOnce(undefined).mockImplementation(async () => { events.push('task') })
})

it('lets the cover paint between builds', async () => {
  const colony = await makeColony(site, () => cancelled)
  expect(events).toEqual(['port', 'task', 'town', 'task'])
  colony!.dispose()
  expect(events.slice(-2)).toEqual(['drop town', 'drop port'])
})

it('releases the port when the town stops building during a world change', async () => {
  build.town.mockImplementation(async (_site, stale) => {
    await Promise.resolve()
    cancelled = true
    return stale() ? undefined : part('town')
  })
  expect(await makeColony(site, () => cancelled)).toBeUndefined()
  expect(events).toEqual(['port', 'task', 'drop port'])
})

it('drops both sites if a player leaves at the last yield', async () => {
  build.task.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => { cancelled = true })
  expect(await makeColony(site, () => cancelled)).toBeUndefined()
  expect(events).toEqual(['port', 'town', 'drop town', 'drop port'])
})

it('cleans up the port if building the town fails', async () => {
  build.town.mockRejectedValue(new Error('town construction failed'))
  await expect(makeColony(site, () => false)).rejects.toThrow('town construction failed')
  expect(events).toEqual(['port', 'task', 'drop port'])
})

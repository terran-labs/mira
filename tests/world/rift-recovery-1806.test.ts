import { Mesh } from 'three/webgpu'
import { afterEach, expect, it, vi } from 'vitest'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import type { TerrainLandmark } from '../../src/world/Terrain'

afterEach(() => {
  vi.useRealTimers()
  vi.doUnmock('../../src/world/riftTraffic/colony')
})

function visit() {
  const withdraw = vi.fn()
  let warmed = () => {}
  const warmHiddenMeshes = vi.fn((_meshes: Mesh[], ready: () => void) => { warmed = ready; return withdraw })
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
    version: 1, landmarksVer: -1, spaceBases: { built: [] }, worldArchSite: () => undefined,
    sunken: { sites: () => [] }, grottos: { grottoSites: () => [] },
    data: { size: 2048, settings: { dry: 1 }, layout: {}, lava: { pools: [] },
      riftTraffic: { town: { x: -628, z: -52 } } },
    game: { add: (s: unknown) => s, warmHiddenMeshes },
  })
  const mark = () => terrain.landmarks().some((m: TerrainLandmark) => m.baseKind === 'spoketown')
  const meshes = [new Mesh(), new Mesh()]
  const part = { stand: vi.fn(), fixedUpdate: vi.fn(), draw: vi.fn(), dispose: vi.fn(), meshes: () => meshes }
  const draw = vi.fn()
  return { terrain, mark, draw, part, meshes, warmHiddenMeshes, withdraw, finish: () => warmed() }
}

it('reports a failed survey without advertising a town or blaming an unplanned world', () => {
  const { terrain, mark } = visit()
  delete terrain.data.riftTraffic
  terrain.data.timings = {}
  expect(terrain.spoketownStatus).toBeUndefined()
  terrain.data.timings.riftTraffic = 0
  expect(terrain.spoketownStatus).toContain('no safe town and port route')
  expect(mark()).toBe(false)
})

it('retries a rejected import during the same cover and opens both sites together', async () => {
  const { terrain, draw, part } = visit()
  const build = vi.fn(() => part)
  let requests = 0
  vi.doMock('../../src/world/riftTraffic/colony', () => {
    requests++
    throw Error('brief outage')
  })
  terrain.prepareColony()
  const pending = terrain.colonyLifetime.warmAfterScenery({ draw })
  void pending.catch(() => {})
  await vi.waitFor(() => expect(requests).toBe(1))
  vi.doUnmock('../../src/world/riftTraffic/colony')
  vi.doMock('../../src/world/riftTraffic/colony', () => ({ makeColony: build }))
  await pending
  expect(build).toHaveBeenCalledOnce()
  expect(draw).toHaveBeenCalledBefore(part.stand)
  expect(terrain.spoketownStatus).toBe('ready')
  terrain.colonyLifetime.dispose()
})

it('releases the cover within a second of a five second outage and opens the town after hidden preparation', async () => {
  vi.useFakeTimers()
  const { terrain, part, draw, warmHiddenMeshes, finish } = visit()
  const start = performance.now()
  terrain.loadColony = vi.fn(async () => {
    if (performance.now() - start < 5000) throw Error('connection lost')
    return { makeColony: () => part }
  })
  terrain.prepareColony()
  const continued = vi.fn()
  const cover = terrain.colonyLifetime.warmAfterScenery({ draw, wait: (p: Promise<void>) => p }).then(continued)
  await vi.advanceTimersByTimeAsync(1000)
  expect(continued).toHaveBeenCalledOnce()
  await cover
  expect(draw).not.toHaveBeenCalled()
  expect(terrain.spoketownStatus).toBe('building')
  terrain.game.worldInView = true
  await vi.advanceTimersByTimeAsync(9000)
  terrain.colonyLifetime.update(.016)
  expect(warmHiddenMeshes).toHaveBeenCalledOnce()
  expect(part.stand).not.toHaveBeenCalled()
  finish()
  expect(part.stand).toHaveBeenCalledWith(true)
  expect(terrain.spoketownStatus).toBe('ready')
  terrain.colonyLifetime.dispose()
})

it.each(['recover', 'offline', 'leave'])('keeps an interrupted visit building until the last retry: %s', async action => {
  vi.useFakeTimers()
  const { terrain, mark, part, draw } = visit()
  const load = terrain.loadColony = vi.fn().mockRejectedValue(Error('connection lost'))
  terrain.prepareColony()
  const ready = terrain.colonyReady
  await vi.advanceTimersByTimeAsync(10000)
  expect(load).toHaveBeenCalledTimes(4)
  expect(terrain.spoketownStatus).toBe('building')
  expect(mark()).toBe(true)
  if (action === 'leave') terrain.colonyLifetime.dispose()
  if (action === 'recover') load.mockResolvedValueOnce({ makeColony: () => part })
  await vi.advanceTimersByTimeAsync(20000)
  await ready
  if (action === 'leave') {
    expect(load).toHaveBeenCalledTimes(4)
    expect(mark()).toBe(false)
    return
  }
  expect(load).toHaveBeenCalledTimes(5)
  if (action === 'recover') {
    await terrain.colonyLifetime.warmAfterScenery({ draw })
    expect(terrain.spoketownStatus).toBe('ready')
  } else {
    expect(terrain.spoketownStatus).toMatch(/failed.*connection lost/)
    expect(mark()).toBe(false)
  }
  terrain.colonyLifetime.dispose()
})

it('finishes out of sight if a deadline skips the entire scenery sweep', async () => {
  const { terrain, warmHiddenMeshes, finish, part } = visit()
  vi.doMock('../../src/world/riftTraffic/colony', () => ({ makeColony: () => part }))
  terrain.prepareColony()
  await terrain.colonyReady
  terrain.game.worldInView = true
  terrain.colonyLifetime.update()
  terrain.colonyLifetime.update()
  expect(warmHiddenMeshes).toHaveBeenCalledOnce()
  expect(part.stand).not.toHaveBeenCalled()
  finish()
  expect(part.stand).toHaveBeenCalledOnce()
  terrain.colonyLifetime.dispose()
})

it('removes the cached marker after failure and retries on the next entry', async () => {
  const { terrain, mark, draw, part } = visit()
  const makeColony = vi.fn().mockRejectedValueOnce(Error('bad port')).mockResolvedValue(part)
  vi.doMock('../../src/world/riftTraffic/colony', () => ({ makeColony }))
  terrain.prepareColony()
  expect(mark()).toBe(true)
  await terrain.colonyReady
  expect(terrain.spoketownStatus).toMatch(/failed.*bad port/)
  expect(mark()).toBe(false)
  await terrain.colonyLifetime.warmAfterScenery({ draw })
  expect(mark()).toBe(true)
  expect(terrain.spoketownStatus).toBe('ready')
  terrain.colonyLifetime.dispose()
})

it.each(['stay', 'leave during build', 'leave during warm'])('finishes a timed-out cover safely: %s', async action => {
  const { terrain, part, mark, meshes, finish, warmHiddenMeshes, withdraw } = visit()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const makeColony = vi.fn(async () => { await gate; return part })
  vi.doMock('../../src/world/riftTraffic/colony', () => ({ makeColony }))
  terrain.prepareColony()
  const ready = terrain.colonyReady, lifetime = terrain.colonyLifetime
  await vi.waitFor(() => expect(makeColony).toHaveBeenCalledOnce())
  const deadline = Error('Scenery deadline')
  await expect(lifetime.warmAfterScenery({ wait: () => Promise.reject(deadline) })).rejects.toBe(deadline)
  if (action === 'leave during build') lifetime.dispose()
  release()
  await ready
  expect(part.stand).not.toHaveBeenCalled()
  if (action === 'leave during build') {
    expect(warmHiddenMeshes).not.toHaveBeenCalled()
  } else {
    expect(terrain.spoketownStatus).toBe('building')
    expect(mark()).toBe(true)
    expect(warmHiddenMeshes.mock.calls[0][0]).toEqual(meshes)
    if (action === 'leave during warm') lifetime.dispose()
    finish()
    if (action === 'stay') {
      expect(part.stand).toHaveBeenCalledOnce()
      expect(terrain.spoketownStatus).toBe('ready')
      lifetime.dispose()
    } else expect(part.stand).not.toHaveBeenCalled()
    expect(withdraw).toHaveBeenCalledOnce()
  }
  expect(part.dispose).toHaveBeenCalledOnce()
  expect(makeColony).toHaveBeenCalledOnce()
  expect(mark()).toBe(false)
})

import { isDeepStrictEqual } from 'node:util'
import { Mesh, Scene, Vector3 } from 'three/webgpu'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Game } from '../../src/core/Game'
import { FarGroup } from '../../src/core/farGroup'
import { params, worldLavaAltitude } from '../../shared/params'
import { settingsForRecipe } from '../../src/world/planetMap'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { terrainKey } from '../../src/world/terrain/bootTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { surveyLaunch } from '../../src/world/architecture/riftColony/roads'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { currentTerrainSettings, TERRAIN_PARAM_IDS } from '../../src/world/terrain/settings'
import { requestTerrain } from '../../src/world/terrain/terrainWorkerClient'

it('keeps distant alders out of the first sweep that can see a late colony without requeuing existing groups', () => {
  const tree = new Mesh(), roof = new Mesh(), rock = new Mesh()
  const group = (mesh: Mesh, visible: boolean) => new FarGroup('site', () => [mesh], () => 900, () => visible, 'hidden')
  const town: FarGroup[] = []
  const warmHiddenMeshes = vi.fn(() => () => {})
  const game = Object.assign(Object.create(Game.prototype), {
    scene: new Scene(), camera: { position: new Vector3() }, warmHiddenMeshes,
    systems: [{ farGroups: () => [group(rock, false)] }, { warmAfterScenery: async () => {}, farGroups: () => town }],
  })
  const pending = new Set()
  const far = game.leaveFar(pending)
  expect([...far]).toEqual([rock])
  town.push(group(tree, false), group(roof, true))
  game.leaveFar(pending, far)
  expect([...far]).toEqual([rock, tree])
  expect(pending.size).toBe(0)
  expect(warmHiddenMeshes).toHaveBeenCalledTimes(2)
})

it('releases the previous colony without requesting a builder for a world with no plan', async () => {
  const dispose = vi.fn(), add = vi.fn()
  const load = vi.fn(() => ({ makeColony: vi.fn() }))
  vi.doMock('../../src/world/riftTraffic/colony', load)
  try {
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
      data: {}, game: { add }, colony: { dispose }, colonyReady: Promise.resolve(),
    })
    terrain.prepareColony()
    await terrain.colonyReady
    expect(dispose).toHaveBeenCalledOnce()
    expect(terrain.colonyReady).toBeUndefined()
    expect(add).not.toHaveBeenCalled()
    expect(load).not.toHaveBeenCalled()
  } finally {
    vi.doUnmock('../../src/world/riftTraffic/colony')
  }
})

it('keeps absent Cyber windows out of the colony landing wait', async () => {
  const game = Object.assign(Object.create(Game.prototype), {
    scene: new Scene(), camera: { position: new Vector3() }, systems: [] as unknown[],
    add(system: unknown) { this.systems.push(system); return system },
  })
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), { data: { riftTraffic: {} }, game })
  terrain.prepareColony()
  const building = terrain.colonyReady
  const late = game.lateByName()
  terrain.data = {}
  terrain.prepareColony()
  await building
  expect(late('cyber-glass showroom 2')).toBe(true)
  expect(late('instanced vehicle surface')).toBe(true)
  expect(game.lateByName()('cyber-glass showroom 2'), 'switched to a world without traffic').toBe(true)
})

it('discards a replaced build and warms only the second visit, even with the same ground', async () => {
  const old = { dispose: vi.fn(), warm: vi.fn(), lights: [{x:40,z:2,r:10}] }
  const next = { dispose: vi.fn(), warm: vi.fn(), draw: vi.fn(), fixedUpdate: vi.fn(), meshes: () => [], lights: [{x:12,z:8,r:16}] }
  const near = vi.fn(), far = vi.fn()
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const makeColony = vi.fn().mockImplementationOnce(async () => { await pending; return old }).mockResolvedValue(next)
  vi.doMock('../../src/world/riftTraffic/colony', () => ({ makeColony }))
  try {
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
      data: { riftTraffic: {} }, game: { add: (system: unknown) => system }, spaceBases: {},
      look: { setGardenLights: far }, clip: { look: { setGardenLights: near } },
    })
    terrain.prepareColony()
    await vi.waitFor(() => expect(makeColony).toHaveBeenCalledOnce())
    const lifetime = terrain.colonyLifetime
    const first = lifetime.warmAfterScenery({})
    // Only a replacement, not a cover deadline, invalidates the first build.
    terrain.prepareColony()
    await lifetime.warmAfterScenery({ draw: vi.fn() })
    release()
    await first
    expect(old.dispose).toHaveBeenCalledOnce()
    expect(old.warm).not.toHaveBeenCalled()
    expect(next.warm).toHaveBeenCalledOnce()
    lifetime.dispose()
    for (const setLights of [near,far]) expect(setLights.mock.calls).toEqual([[next.lights],[[]]])
    expect(next.dispose).toHaveBeenCalledOnce()
    expect(terrain.colonyReady).toBeUndefined()
  } finally {
    release()
    vi.doUnmock('../../src/world/riftTraffic/colony')
  }
})

it('leaves other recipes and their terrain keys alone during a Rift tap', async () => {
  const worker = Object.assign(new EventTarget(), {
    postMessage(message: { key: string }) {
      expect(message).not.toHaveProperty('arrivalSea')
      worker.dispatchEvent(new MessageEvent('message', { data: { key: message.key, data: {} } }))
    },
  })
  for (const recipe of PLANETS) {
    if (recipe.id === 'ares') continue
    const settings = settingsForRecipe(recipe)
    const key = terrainKey(4, settings)
    expect(settings).not.toHaveProperty('arrivalSea')
    const result = await requestTerrain(worker, key, 4, settings)
    expect(result).toHaveProperty('data')
    expect(terrainKey(4, settings)).toBe(key)
  }
})

describe('Rift roads before descent and after flooding', () => {
  const seed = 102488
  const scope = {
    onmessage: null as null | ((event: MessageEvent) => void),
    postMessage(data: unknown) { worker.dispatchEvent(new MessageEvent('message', { data })) },
  }
  const worker = Object.assign(new EventTarget(), {
    postMessage(data: unknown) { scope.onmessage!(new MessageEvent('message', { data })) },
  })
  const select = (id: string) => applyPlanet(id, seed, { fresh: true, resetWorld: true })
  let rift: ReturnType<typeof currentTerrainSettings>
  let key: string
  let direct: Awaited<ReturnType<typeof build>>

  async function build(settings = rift) {
    const reply = await requestTerrain(worker, key, seed, settings)
    if (!('data' in reply)) throw Error(JSON.stringify(reply))
    const { heights, riftStart, riftTraffic } = reply.data
    expect(riftTraffic).toBeDefined()
    expect(riftTraffic!.launch).toEqual(surveyLaunch(riftTraffic!.town, new HeightSampler(reply.data),
      [...riftTraffic!.rocks, ...reply.data.marsRocks ?? []], riftTraffic!.townPad))
    return { heights, riftStart, riftTraffic }
  }

  // Share only the reference landing. Each arrival still runs the real worker
  // and grades its own roads, with one world per test or hook.
  beforeAll(async () => {
    vi.stubGlobal('self', scope)
    try {
      await import('../../src/world/terrain/terrainWorker')
    } finally {
      vi.unstubAllGlobals()
    }
    select('ares')
    rift = currentTerrainSettings()
    key = terrainKey(seed, rift)
    direct = await build()
  })

  it.each(['volcanic', 'alpine'])('builds identical Rift roads on descent from %s', async origin => {
    select(origin)
    expect(isDeepStrictEqual(await build(), direct), origin).toBe(true)
  })

  it('builds identical Rift roads after the host floods a lane', async () => {
    select('ares')
    const originalSea = worldLavaAltitude.value
    try {
      params.set(worldLavaAltitude.def.id, 30)
      expect(worldLavaAltitude.value).toBeGreaterThan(direct.riftTraffic!.port.y)
      expect(TERRAIN_PARAM_IDS.has(worldLavaAltitude.def.id)).toBe(false)
      const joining = currentTerrainSettings()
      expect(terrainKey(seed, joining)).toBe(key)
      expect(isDeepStrictEqual(await build(joining), direct)).toBe(true)
    } finally {
      params.set(worldLavaAltitude.def.id, originalSea)
    }
  })
})

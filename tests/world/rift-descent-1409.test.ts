import { isDeepStrictEqual } from 'node:util'
import { Mesh, Scene, Vector3 } from 'three/webgpu'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { wrapDistance } from '../../shared/wrap'
import { Game } from '../../src/core/Game'
import { FarGroup } from '../../src/core/farGroup'
import { params, worldLavaAltitude } from '../../shared/params'
import { settingsForRecipe } from '../../src/world/planetMap'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { terrainKey } from '../../src/world/terrain/bootTerrain'
import { GroundTiles } from '../../src/world/terrain/groundTiles'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { surveyPlots } from '../../src/world/architecture/riftColony/plots'
import { mastAt } from '../../src/world/riftTraffic/mast'
import { canyonCrossing, flightGround, groundedPortSite } from '../../src/world/spaceport/site'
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
  const old = { dispose: vi.fn(), warm: vi.fn() }
  const next = { dispose: vi.fn(), warm: vi.fn(), draw: vi.fn(), fixedUpdate: vi.fn() }
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const makeColony = vi.fn().mockImplementationOnce(async () => { await pending; return old }).mockResolvedValue(next)
  vi.doMock('../../src/world/riftTraffic/colony', () => ({ makeColony }))
  try {
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
      data: { riftTraffic: {} }, game: { add: (system: unknown) => system }, spaceBases: {},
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

it('leaves the town standing through a stroke elsewhere and builds it again when its ground moves (#2180)', () => {
  const size = 2048, riftTraffic = { town: { x: 100, z: 0 }, port: { x: 900, z: 0 } }
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), { data: { size, riftTraffic }, colony: {} })
  const moved = (x: number, z: number) => { const tiles = new GroundTiles(size); tiles.mark(x, z); return tiles }
  expect(terrain.colonyStands(moved(-500, 600))).toBe(true)
  for (const x of [100, 500, 900]) expect(terrain.colonyStands(moved(x, 0)), String(x)).toBe(false)
  // Another world, or a town that is still being built.
  expect(terrain.colonyStands(null)).toBe(false)
  expect(Object.assign(terrain, { colony: undefined }).colonyStands(moved(-500, 600))).toBe(false)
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

  async function make(settings = rift, work?: Parameters<typeof requestTerrain>[7]) {
    const reply = await requestTerrain(worker, key, seed, settings, undefined, undefined, false, work)
    if (!('data' in reply)) throw Error(JSON.stringify(reply))
    return reply
  }

  async function build(settings = rift) {
    const reply = await make(settings)
    const { heights, riftStart, riftTraffic } = reply.data
    expect(riftTraffic).toBeDefined()
    const plots = surveyPlots(riftTraffic!.town, new HeightSampler(reply.data))
    expect(isDeepStrictEqual(riftTraffic!.plots, plots), 'plots on the finished ground').toBe(true)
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

  // Whoever came after the first built piece got a world without the landing, road, town and port,
  // and up to 46 m of other ground under the same room.
  it('builds the same Rift for whoever arrives after somebody has built', async () => {
    select('ares')
    const { x, z } = direct.riftStart!
    const { data } = await make(rift, { keepOut: [{ x: x + 41, z, x2: x + 41, z2: z, r: 6 }], made: true })
    expect(data.built).toHaveLength(1)
    for (const world of [data, data.made!]) {
      const { heights, riftStart, riftTraffic } = world
      expect(isDeepStrictEqual({ heights, riftStart, riftTraffic }, direct)).toBe(true)
    }
  })

  it('keeps the ground of the town, the port and the landing under a brush, and the road where it was', async () => {
    select('ares')
    const { riftStart, riftTraffic } = direct, { town, port, townPad, points, beacon } = riftTraffic!
    const { size } = (await make()).data, held = [riftStart!, town, port, townPad, mastAt(town, beacon!, size)]
    const far = (p: { x: number; z: number }) => Math.min(...held.map(h => wrapDistance(p.x, p.z, h.x, h.z, size)))
    const open = points.reduce((a, b) => far(b) > far(a) ? b : a)
    const r = 50, sculpt = [...held, open].map(p => ({ t: SCULPT.raise, x: p.x, z: p.z, r, a: 12 }))
    const { data } = await make(rift, { sculpt, made: true })
    expect(isDeepStrictEqual(data.riftTraffic, riftTraffic)).toBe(true)
    expect(isDeepStrictEqual(data.riftStart, riftStart)).toBe(true)
    const shaped = new HeightSampler(data), before = new HeightSampler(data.made!)
    for (const p of held) expect(shaped.heightAt(p.x, p.z)).toBe(before.heightAt(p.x, p.z))
    expect(shaped.heightAt(open.x, open.z)).toBeGreaterThan(before.heightAt(open.x, open.z) + 5)
  })

  // The first player kept the old flights, and whoever joined planned higher ones over the new hill.
  it('plans the same flights for everybody over a hill raised ahead of the landing', async () => {
    select('ares')
    const { x, z, heading } = direct.riftStart!, { port, townPad, town } = direct.riftTraffic!
    const hill = { t: SCULPT.raise, x: x - 90 * Math.sin(heading), z: z - 90 * Math.cos(heading), r: 40, a: 12 }
    const { data } = await make(rift, { sculpt: [hill], made: true })
    const live = new HeightSampler(data), planet = new HeightSampler(data.made!)
    const flights = (ground: HeightSampler) => {
      const site = groundedPortSite(port, town.yaw, data.size, townPad, port.y + 115, live)
      canyonCrossing(site, ground)
      return [site.crossing, site.entry, site.approachLift]
    }
    expect(flights(live)).not.toEqual(flights(planet))
    expect(flights(flightGround(live))).toEqual(flights(planet))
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

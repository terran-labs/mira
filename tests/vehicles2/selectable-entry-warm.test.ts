import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { newTrucks } from '../../shared/previewParams'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { BotRenderWarm } from '../../src/bots/BotRenderWarm'
import * as vehicles from '../../src/vehicles'
import { isVehicleAvailable, isVehicleSelectable } from '../../src/vehicles'
import { setCreatorSession } from '../../src/vehicles/available'
import { Cyber, cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { createVehicleSwapper } from '../../src/vehicles/swap'
import type { Terrain } from '../../src/world/Terrain'

beforeAll(initPhysics)

function stubBrowserSkins() {
  const create = vehicles.createVehicle
  return vi.spyOn(vehicles, 'createVehicle').mockImplementation((game, terrain, kind, position, heading, config = 0) => {
    if (kind === 'buggy') return new MiraBuggy(game, terrain, position, heading, kind, () => new MiraBuggySkin())
    if (kind === 'cyber') {
      const build = cyberBuildFor(config)
      return new Cyber(game, terrain, position, heading, () => new CyberSkin(build.wheels, build.shape, build.config), build.config)
    }
    return create(game, terrain, kind, position, heading, config)
  })
}

function makeWorld() {
  const physics = createWorld(9.81)
  physics.createCollider(
    RAPIER.ColliderDesc.cuboid(200, 0.5, 200)
      .setTranslation(0, -0.5, 0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )
  const systems: System[] = []
  const camera = new T.PerspectiveCamera()
  camera.position.set(0, 12, 30)
  const game = {
    world: physics,
    scene: new T.Scene(),
    camera,
    frames: 1,
    renderer: { toneMappingExposure: 1 },
    input: { state: emptyInput(), external: {}, suspended: false },
    precompile() {},
    add<S extends System>(s: S) { systems.push(s); return s },
    remove(s: System, dispose = true) {
      const i = systems.indexOf(s)
      if (i >= 0) systems.splice(i, 1)
      if (dispose) s.dispose?.()
    },
  } as unknown as Game
  const terrain = {
    size: 400,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new T.Vector3(0, 2, 0), heading: 0 }),
    dispose() {},
  } as unknown as Terrain
  physics.step()
  return { physics, game, terrain, systems }
}

describe('selectable cold-entry warming (#151)', () => {
  const initialTrucks = newTrucks.value

  afterEach(() => {
    setCreatorSession(null)
    params.set(newTrucks.def.id, initialTrucks)
  })

  it('warms Cyber, Omega and Rey for guests, keeping track pods and on-demand remote creation', async () => {
    params.set(newTrucks.def.id, 1)
    setCreatorSession(false)
    expect(isVehicleAvailable('cyber')).toBe(true)
    expect(isVehicleAvailable('rey')).toBe(true)
    expect(isVehicleSelectable('omega')).toBe(true)
    expect(isVehicleSelectable('cyber')).toBe(true)
    expect(isVehicleSelectable('rey')).toBe(true)

    const factory = stubBrowserSkins()
    const w = makeWorld()
    const buggy = w.game.add(vehicles.createVehicle(w.game, w.terrain, 'buggy', new T.Vector3(0, 2, 0), 0))
    buggy.isLocal = true
    const slot = new PlayerSlot(buggy)
    const swapper = createVehicleSwapper(w.game, w.terrain, slot)
    const botWarm = new BotRenderWarm(w.game, w.terrain)
    const cacheSystem = w.systems.find(s => typeof s.warmEntryFleet === 'function')!
    try {
      cacheSystem.prefetchEntryFleet?.('join')
      await vi.waitFor(() => expect(swapper.cached('omega', 0)).toBeDefined())
      expect(swapper.cached('jet', 0)).toBeUndefined()
      expect(swapper.cached('hovercraft', 0)).toBeUndefined()
      expect(swapper.cached('rey', 0)).toBeUndefined()
      cacheSystem.prefetchEntryFleet?.('world')
      const kinds = (['cyber', 'omega', 'jet', 'hovercraft', 'tank', 'rey'] as const).filter(isVehicleSelectable)
      await vi.waitFor(() => {
        for (const kind of kinds) expect(swapper.cached(kind, 0), kind).toBeDefined()
      })
      const parked = kinds.map(kind => [kind, swapper.cached(kind, 0)] as const)

      const playerKeys: string[] = []
      await cacheSystem.warmEntryFleet!({
        yieldFrame: async () => {},
        draw: (_kind, _root, key) => { if (key) playerKeys.push(key) },
      })
      expect(playerKeys).toContain('player:omega')
      expect(playerKeys).toContain('player:buggy')
      expect(playerKeys).toContain('player:jet')
      expect(playerKeys).toContain('player:hovercraft')
      expect(playerKeys).toContain('player:cyber')
      expect(playerKeys).toContain('player:rey')
      for (const [kind, vehicle] of parked) expect(swapper.cached(kind, 0)).toBe(vehicle)

      const cpuLabels: string[] = []
      await cacheSystem.warmCpuDuringBatch!(async label => { if (label) cpuLabels.push(label) })
      expect(cpuLabels).toContain('Warming Cyber tyres')
      expect(cpuLabels).toContain('Warming Omega tyres')
      expect(cpuLabels).toContain('Warming track pods')

      const botKeys: string[] = []
      await botWarm.warmEntryFleet({
        yieldFrame: async () => {},
        draw: (_kind, _root, key) => { if (key) botKeys.push(key) },
      })
      expect(botKeys).toContain('bot:omega:near')
      expect(botKeys).toContain('bot:cyber:near')
      expect(botKeys).toContain('bot:rey:near')

      // Remote craft still build cleanly on demand via isVehicleAvailable.
      const remoteCyber = vehicles.createVehicle(w.game, w.terrain, 'cyber', new T.Vector3(10, 2, 0), 0)
      const remoteRey = vehicles.createVehicle(w.game, w.terrain, 'rey', new T.Vector3(20, 2, 0), 0)
      try {
        expect(remoteCyber.kind).toBe('cyber')
        expect(remoteRey.kind).toBe('rey')
      } finally {
        remoteCyber.dispose()
        remoteRey.dispose()
      }
    } finally {
      botWarm.dispose()
      swapper.dispose()
      buggy.dispose()
      factory.mockRestore()
      w.physics.free()
    }
  })

  it('builds no vehicle for the dive, and each only once however often an entry starts (#866)', async () => {
    params.set(newTrucks.def.id, 1)
    setCreatorSession(false)
    const factory = stubBrowserSkins()
    const w = makeWorld()
    const buggy = w.game.add(vehicles.createVehicle(w.game, w.terrain, 'buggy', new T.Vector3(0, 2, 0), 0))
    buggy.isLocal = true
    const swapper = createVehicleSwapper(w.game, w.terrain, new PlayerSlot(buggy))
    const cacheSystem = w.systems.find(s => typeof s.warmEntryFleet === 'function')!
    const built = () => factory.mock.calls.map(call => call[2]).filter(kind => kind === 'cyber' || kind === 'omega').sort()
    try {
      const lobby = { lobby: true, yieldFrame: async () => {}, draw: () => {} }
      const bots = new BotRenderWarm(w.game, w.terrain)
      try {
        await cacheSystem.warmCovered!(lobby)
        await bots.warm(lobby)
        expect(built()).toEqual([])
      } finally {
        bots.dispose()
      }
      // The player taps a planet, turns back in the dive and taps another.
      cacheSystem.shapeEntryFleet!()
      cacheSystem.shapeEntryFleet!()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(built()).toEqual([])
      expect(swapper.cached('omega', 0)).toBeUndefined()

      // Under the cloud, then away before the bodies are there, and in again.
      cacheSystem.prefetchEntryFleet!()
      cacheSystem.shapeEntryFleet!()
      cacheSystem.prefetchEntryFleet!()
      // They come a turn at a time. The entry's own preparation starts before they are all there.
      expect(built()).toEqual([])
      await cacheSystem.warmEntryFleet!({ yieldFrame: async () => {}, draw: () => {} })
      expect(built()).toEqual(['cyber', 'omega'])
    } finally {
      swapper.dispose()
      buggy.dispose()
      factory.mockRestore()
      w.physics.free()
    }
  })

  it('makes no truck for a player who has gone, and one at once for a player who picks it (#866)', async () => {
    params.set(newTrucks.def.id, 1)
    setCreatorSession(false)
    const factory = stubBrowserSkins()
    const w = makeWorld()
    const buggy = w.game.add(vehicles.createVehicle(w.game, w.terrain, 'buggy', new T.Vector3(0, 2, 0), 0))
    buggy.isLocal = true
    const built = () => factory.mock.calls.map(call => call[2]).filter(kind => kind === 'cyber' || kind === 'omega').sort()
    const later = () => new Promise(resolve => setTimeout(resolve, 20))
    try {
      const gone = createVehicleSwapper(w.game, w.terrain, new PlayerSlot(buggy))
      w.systems.find(s => typeof s.warmEntryFleet === 'function')!.prefetchEntryFleet!()
      gone.dispose()
      await later()
      expect(built()).toEqual([])
      expect(gone.cached('omega', 0)).toBeUndefined()

      const next = createVehicleSwapper(w.game, w.terrain, new PlayerSlot(buggy))
      try {
        w.systems.filter(s => typeof s.warmEntryFleet === 'function').at(-1)!.prefetchEntryFleet!()
        await next.prepare('omega', 0)
        const picked = next.cached('omega', 0)
        expect(picked).toBeDefined()
        await later()
        expect(next.cached('omega', 0)).toBe(picked)
        expect(built()).toEqual(['cyber', 'omega'])
      } finally { next.dispose() }
    } finally {
      buggy.dispose()
      factory.mockRestore()
      w.physics.free()
    }
  })

  it('warms Cyber and Rey across swapper, treadWarm, and BotRenderWarm for authenticated creator sessions', async () => {
    params.set(newTrucks.def.id, 1)
    setCreatorSession(true)
    expect(isVehicleSelectable('cyber')).toBe(true)
    expect(isVehicleSelectable('rey')).toBe(true)

    const factory = stubBrowserSkins()
    const w = makeWorld()
    const buggy = w.game.add(vehicles.createVehicle(w.game, w.terrain, 'buggy', new T.Vector3(0, 2, 0), 0))
    buggy.isLocal = true
    const slot = new PlayerSlot(buggy)
    const swapper = createVehicleSwapper(w.game, w.terrain, slot)
    const botWarm = new BotRenderWarm(w.game, w.terrain)
    const cacheSystem = w.systems.find(s => typeof s.warmEntryFleet === 'function')!
    try {
      cacheSystem.prefetchEntryFleet?.()
      await vi.waitFor(() => expect(swapper.cached('omega', 0)).toBeDefined())
      expect(swapper.cached('cyber', 0)).toBeDefined()

      const playerKeys: string[] = []
      await cacheSystem.warmEntryFleet!({
        yieldFrame: async () => {},
        draw: (_kind, _root, key) => { if (key) playerKeys.push(key) },
      })
      expect(playerKeys).toContain('player:cyber')
      expect(playerKeys).toContain('player:rey')
      expect(playerKeys).toContain('player:omega')

      const cpuLabels: string[] = []
      await cacheSystem.warmCpuDuringBatch!(async label => { if (label) cpuLabels.push(label) })
      expect(cpuLabels).toContain('Warming Cyber tyres')
      expect(cpuLabels).toContain('Warming Omega tyres')
      expect(cpuLabels).toContain('Warming track pods')

      const botKeys: string[] = []
      await botWarm.warmEntryFleet({
        yieldFrame: async () => {},
        draw: (_kind, _root, key) => { if (key) botKeys.push(key) },
      })
      expect(botKeys).toContain('bot:cyber:near')
      expect(botKeys).toContain('bot:rey:near')
      expect(botKeys).toContain('bot:omega:near')
    } finally {
      botWarm.dispose()
      swapper.dispose()
      buggy.dispose()
      factory.mockRestore()
      w.physics.free()
    }
  })
})

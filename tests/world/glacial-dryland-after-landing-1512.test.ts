/**
 * Unseen Glacial (walruses, small ice life), Sea fauna (reef, great whales),
 * Desert (lizard courts), and Mars (Ares tumblers) residents stay
 * off the first second after landing, then build one after another in short
 * pieces while nearby landings, saved resumes, captures, and approaching
 * drivers still find them whole (#1512).
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDistance } from '../../shared/wrap'
import type { Game, System } from '../../src/core/Game'
import { resolvedQualityProfile } from '../../src/core/quality'
import { drain } from '../../src/core/sliced'
import { createAresFauna } from '../../src/world/creatures/aresFauna'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import { WALRUS_ROOM } from '../../src/world/creatures/iceFauna/walrus/site'
import { WHALE_REACH } from '../../src/world/creatures/seaFauna/whaleSite'
import { createIceFauna, SEAL_LEVELS } from '../../src/world/creatures/iceFauna'
import { createTropicSea } from '../../src/world/creatures/seaFauna'
import { reef } from '../../src/world/creatures/seaFauna/reef'
import { activeTropicWhales, greatWhales } from '../../src/world/creatures/seaFauna/whales'
import { setWorldPeople } from '../../src/world/people'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const NOW = 1_800_000_000
const waitTicks = (n = 5) => new Promise<void>(resolve => {
  let left = n
  const step = () => { if (--left <= 0) resolve(); else setTimeout(step, 4) }
  step()
})

/**
 * Let the sliced builder work until `ready`. Counted in turns of a zero timer, which is what the builder
 * waits for between its slices here, and not in seconds: on a busy computer each turn takes longer, and
 * the builder still does at least one piece of the work in each of its own (#1949).
 */
const framesUntil = async (ready: () => boolean, most = 10_000) => {
  for (let f = 0; f < most && !ready(); f++) await new Promise<void>(resolve => setTimeout(resolve, 0))
  return ready()
}

function makeMockGame() {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const systems: System[] = []
  let settled = false
  const resumes: { p: number[]; v: number[] }[] = []
  const game = {
    backend: 'webgpu', scene, camera, worldInView: false, isPaused: false, isApplyingQuality: false,
    renderer: { initTexture: vi.fn() },
    quality: { isUltraCapturing: false, preparePostChange: vi.fn() },
    get landingSettled() { return settled },
    set landingSettled(v: boolean) { settled = v },
    pendingResumes: () => resumes,
    add(system: System) { systems.push(system) },
    remove(system: System) { const i = systems.indexOf(system); if (i >= 0) systems.splice(i, 1) },
    warmHiddenMeshes: () => () => {},
  } as unknown as Game & { landingSettled: boolean; worldInView: boolean }
  return { scene, camera, systems, resumes, game }
}

const builtAnimalSkins = (root: THREE.Object3D) => {
  const out: THREE.SkinnedMesh[] = []
  root.traverse(o => {
    if (o instanceof THREE.SkinnedMesh && o.name !== 'Wildlife warm-up' && o.name !== 'Wildlife glass warm-up') out.push(o)
  })
  return out
}

afterEach(() => {
  setWorldPeople(() => [])
  setDayClock(() => Date.now() / 1000)
  setSeaLeads(false, () => Infinity, null)
  params.set(faunaRange.def.id, faunaRange.def.default)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
  vi.restoreAllMocks()
})

describe('Glacial walruses and small life (#1512)', () => {
  function stageGlacial() {
    applyPlanet('ice', 526290)
    snapSeaLevel()
    const data = sharedTerrain(526290, currentTerrainSettings()), sampler = new HeightSampler(data)
    const keeper = new LeadKeeper()
    keeper.sync(data, 1, true)
    setSeaLeads(true, (x, z) => leadEdgeAt(keeper.plan, x, z), null, keeper.plan)
    setDayClock(() => NOW)
    const mock = makeMockGame()
    const fauna = createIceFauna({ game: mock.game, data, sampler })
    const bank = fauna.walrusHome()!
    expect(bank, 'Glacial seed 526290 has a walrus haul out').toBeDefined()
    // Ensure a sample of small life positions is known.
    mock.camera.position.set(0, 500, 0)
    fauna.update(0)
    const angel = fauna.animals().find(a => a.name.startsWith('Sea angel'))!
    expect(angel, 'Glacial seed 526290 has sea angels').toBeDefined()
    const far = [-.45, -.25, -.05, .15, .35].flatMap(x => [-.45, -.25, -.05, .15, .35].map(z => ({ x: x * data.size, z: z * data.size })))
      .find(p =>
        wrapDistance(p.x, p.z, bank.x, bank.z, data.size) > 400 &&
        wrapDistance(p.x, p.z, angel.x, angel.z, data.size) > 400,
      )!
    expect(far, 'a Glacial landing far from walruses and small life').toBeDefined()
    return { ...mock, data, fauna, bank, angel, far }
  }

  it('slices walruses outside sight even while landing', async () => {
    const s = stageGlacial()
    const nowSpy = vi.spyOn(performance, 'now')
    try {
      s.camera.position.set(s.bank.x + WALRUS_ROOM + SEAL_LEVELS[2] + 30, s.bank.sea + 2, s.bank.z)
      for (const sys of s.systems) await sys.warmCpuDuringBatch?.(async () => {})
      const herd = () => builtAnimalSkins(s.scene.getObjectByName('Walrus haul out')!).length
      expect(herd()).toBe(0)
      // Node uses a zero-delay timer for each frame. Charge each yield a full
      // slice and step those frames independently of the runner's CPU load.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let elapsed = 0
      nowSpy.mockImplementation(() => elapsed += 3)
      s.game.worldInView = true
      s.fauna.update(.1)
      expect(herd()).toBe(0)
      await vi.advanceTimersToNextTimerAsync()
      expect(herd(), 'the first slice leaves work for later frames').toBe(0)
      await vi.runAllTimersAsync()
      expect(herd()).toBeGreaterThan(0)
    } finally {
      nowSpy.mockRestore()
      vi.useRealTimers()
      s.fauna.dispose()
    }
  })

  it('finishes the nursery in slices before it comes into sight', async () => {
    const s = stageGlacial()
    try {
      const mesh = s.scene.getObjectByName('Sea angels') as THREE.Mesh
      const before = mesh.geometry
      const swimmers = s.fauna.animals().filter(a => /Sea angel|Silver cod/.test(a.name))
      const outer = swimmers.reduce((a, b) => a.x > b.x ? a : b)
      s.camera.position.set(outer.x + 78, outer.y, outer.z)
      for (const sys of s.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(mesh.geometry === before).toBe(true)
      s.game.worldInView = true
      s.fauna.update(.1)
      expect(mesh.geometry === before).toBe(true)
      expect(await framesUntil(() => mesh.geometry !== before)).toBe(true)
      s.camera.position.x = outer.x
      s.fauna.update(.2)
      expect(mesh.geometry === before).toBe(false)
    } finally { s.fauna.dispose() }
  })

  it('keeps distant walruses and small life off the first second, then builds sequentially once settled', async () => {
    const s = stageGlacial()
    try {
      const walrusRoot = s.scene.getObjectByName('Walrus haul out')!
      const smallMeshReady = () => {
        let tris = 0
        s.scene.traverse(o => {
          if ((o as THREE.InstancedMesh).isInstancedMesh && (o.name.includes('angel') || o.name.includes('cod'))) {
            tris += ((o as THREE.InstancedMesh).geometry.index?.count ?? 0)
          }
        })
        return tris > 0
      }
      s.camera.position.set(s.far.x, 10, s.far.z)
      for (const sys of s.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(builtAnimalSkins(walrusRoot), 'walruses unbuilt under cover when far').toHaveLength(0)

      s.game.worldInView = true
      s.game.landingSettled = false
      for (let f = 1; f <= 30; f++) s.fauna.update(f / 60)
      await waitTicks(6)
      expect(builtAnimalSkins(walrusRoot), 'walruses stay off the first second').toHaveLength(0)

      s.game.landingSettled = true
      s.fauna.update(1.1)
      await expect.poll(() => builtAnimalSkins(walrusRoot).length, { timeout: 15_000, interval: 10 }).toBeGreaterThan(0)
      expect(smallMeshReady() || s.fauna.animals().length > 0).toBe(true)
    } finally {
      s.fauna.dispose()
    }
  }, 60_000)

  it('finishes walruses under cover for saved resumes, on approach during the first second, and on prepareWorldCapture', async () => {
    const s = stageGlacial()
    try {
      const walrusRoot = s.scene.getObjectByName('Walrus haul out')!
      s.camera.position.set(s.far.x, 10, s.far.z)
      s.resumes.push({ p: [s.bank.x, s.bank.sea + 2, s.bank.z], v: [0, 0, 0] })
      for (const sys of s.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(builtAnimalSkins(walrusRoot).length, 'walruses built under cover for saved resume').toBeGreaterThan(0)
    } finally {
      s.fauna.dispose()
    }

    const a = stageGlacial()
    try {
      const walrusRoot = a.scene.getObjectByName('Walrus haul out')!
      a.camera.position.set(a.far.x, 10, a.far.z)
      a.game.worldInView = true
      a.game.landingSettled = false
      a.fauna.update(0.1)
      expect(builtAnimalSkins(walrusRoot)).toHaveLength(0)
      a.camera.position.set(a.bank.x + 150, a.bank.sea + 3, a.bank.z)
      a.fauna.update(0.2)
      expect(builtAnimalSkins(walrusRoot).length, 'walruses finished immediately on approach').toBeGreaterThan(0)
    } finally {
      a.fauna.dispose()
    }

    const c = stageGlacial()
    try {
      const walrusRoot = c.scene.getObjectByName('Walrus haul out')!
      c.camera.position.set(c.bank.x, c.bank.sea + 3, c.bank.z)
      for (const sys of c.systems) sys.prepareWorldCapture?.()
      expect(builtAnimalSkins(walrusRoot).length, 'walruses finished on prepareWorldCapture').toBeGreaterThan(0)
    } finally {
      c.fauna.dispose()
    }
  }, 60_000)
})

describe('Sea fauna (reef and great whales) (#1512)', () => {
  it('slices great whales outside sight even while landing', async () => {
    const seed = canonicalSeed('archipelago')
    applyPlanet('archipelago', seed, { nameSeed: 1, fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings())
    const { camera, game, systems } = makeMockGame()
    const sea = createTropicSea({ data, game }, [greatWhales])
    try {
      const whales = activeTropicWhales()!, site = whales.site!
      camera.position.set(site.x + 360 + WHALE_REACH * site.scale + 30, 10, site.z)
      for (const sys of systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(whales.bodies.done).toBe(false)
      game.worldInView = true
      sea.update(.1)
      expect(whales.bodies.done).toBe(false)
      expect(whales.bodies.queuedForPlay).toBe(true)
      await expect.poll(() => whales.bodies.done, { timeout: 15_000, interval: 10 }).toBe(true)
      camera.position.x = site.x
      sea.update(.2)
      expect(whales.bodies.done).toBe(true)
    } finally { sea.dispose() }
  })

  it('keeps deferred sea fauna off the first second when play opens before covered build finishes, and finishes on approach or settle', async () => {
    const seed = canonicalSeed('archipelago')
    applyPlanet('archipelago', seed, { nameSeed: 1, fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings())
    const mock = makeMockGame()
    const sea = createTropicSea({ data, game: mock.game }, [reef, greatWhales])
    try {
      const residents: { x: number; z: number }[] = []
      forEachWildlife((x, _y, z) => { residents.push({ x, z }) })
      expect(residents.length).toBeGreaterThan(0)
      const far = [-.45, -.35, -.25, -.15, -.05, .05, .15, .25, .35, .45]
        .flatMap(x => [-.45, -.35, -.25, -.15, -.05, .05, .15, .25, .35, .45].map(z => ({ x: x * data.size, z: z * data.size })))
        .find(p => residents.every(r => wrapDistance(p.x, p.z, r.x, r.z, data.size) > 450))!
      expect(far, 'an archipelago point far from every sea resident').toBeDefined()
      mock.camera.position.set(far.x, 20, far.z)
      mock.camera.updateMatrixWorld(true)
      mock.game.worldInView = true
      mock.game.landingSettled = false
      for (let f = 1; f <= 20; f++) sea.update(f / 60)
      await waitTicks(6)
      expect(builtAnimalSkins(mock.scene), 'no sea skins built while landingSettled is false and far').toHaveLength(0)

      mock.game.landingSettled = true
      sea.update(1.1)
      await expect.poll(() => builtAnimalSkins(mock.scene).length, { timeout: 20_000, interval: 10 }).toBeGreaterThan(5)
    } finally {
      sea.dispose()
    }

    // Close enough to queue the coat, still outside every animal's sight.
    const nearMock = makeMockGame()
    const sea2 = createTropicSea({ data, game: nearMock.game }, [reef])
    try {
      const reefSites: { x: number; z: number }[] = []
      forEachWildlife((x, _y, z) => { reefSites.push({ x, z }) })
      const band = reefSites.map(p => ({ x: p.x + 100, z: p.z }))
        .find(p => reefSites.every(r => wrapDistance(p.x, p.z, r.x, r.z, data.size) > 80))!
      nearMock.camera.position.set(band.x, 10, band.z)
      for (const sys of nearMock.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(builtAnimalSkins(nearMock.scene)).toHaveLength(0)
      nearMock.game.worldInView = true
      sea2.update(.05)
      expect(builtAnimalSkins(nearMock.scene).length).toBe(0)
      expect(await framesUntil(() => builtAnimalSkins(nearMock.scene).length > 0)).toBe(true)
    } finally {
      sea2.dispose()
    }

    // Another animal can need the shared coat at this spot. Start with fresh skins.
    const approach = makeMockGame()
    const sea3 = createTropicSea({ data, game: approach.game }, [reef])
    try {
      const target = sea3.plan().puffers.dwellers[0]
      approach.camera.position.set(target.x + 80, 10, target.z)
      approach.game.worldInView = true
      expect(builtAnimalSkins(approach.scene)).toHaveLength(0)
      sea3.update(.1)
      expect(builtAnimalSkins(approach.scene).length).toBeGreaterThan(0)
    } finally { sea3.dispose() }
  }, 60_000)
})

describe('Desert lizards (#1512)', () => {
  it.each([true, false])('prepares only a court in sight during the dive (visible %s)', async visible => {
    const data = sharedTerrain(558900, settingsForRecipe(PLANETS.find(p => p.id === 'desert')!))
    const sampler = new HeightSampler(data), { stillWater } = faunaGround(sampler, 0)
    const { camera, scene, game, systems } = makeMockGame()
    camera.fov = 80
    const system = drain(LIZARDS.create({ data, sampler, stillWater, liquidHeightAt: stillWater, game }))
    try {
      const { groups } = scene.getObjectByName('Desert Lizards')!.userData.fauna
      const { site, bodies } = groups[0]
      camera.position.set(site.x + 265, site.y + 520, site.z)
      game.arrivalView = { top: camera.position.clone(), end: new THREE.Vector3(site.x + (visible ? 170 : 225), site.y + 3, site.z), startFov: 80, endFov: 64 }
      for (const sys of systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(bodies.done).toBe(visible)
      expect(groups[1].bodies.done).toBe(false)
      if (visible) return
      expect(systems.flatMap(sys => [...sys.precompileMeshes?.() ?? []])).toHaveLength(0)
      camera.position.copy(game.arrivalView.end)
      camera.fov = 64
      system.update(.01)
      game.worldInView = true
      system.update(.02)
      expect(bodies.done).toBe(false)
      camera.fov = 80
      system.update(.03)
      expect(await framesUntil(() => bodies.done)).toBe(true)
      expect(groups[1].bodies.done).toBe(false)
    } finally { system.dispose() }
  })

  it('keeps distant desert lizard courts off the first second and builds on approach or after landing settles', async () => {
    const data = sharedTerrain(558900, settingsForRecipe(PLANETS.find(p => p.id === 'desert')!))
    const sampler = new HeightSampler(data), { stillWater } = faunaGround(sampler, 0)
    const mock = makeMockGame()
    const pad = data.layout.spawns[0]
    mock.camera.position.set(pad.x, 10, pad.z)
    setWorldPeople(() => [{ id: 1, x: pad.x, y: 10, z: pad.z, radius: 2 }])
    const system = drain(LIZARDS.create({ data, sampler, stillWater, liquidHeightAt: stillWater, game: mock.game }))
    try {
      const { groups } = mock.scene.getObjectByName('Desert Lizards')!.userData.fauna
      expect(groups.length).toBeGreaterThan(0)
      for (const sys of mock.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(groups.every((g: { bodies: { done: boolean } }) => !g.bodies.done), 'distant courts unbuilt under cover').toBe(true)

      mock.game.worldInView = true
      mock.game.landingSettled = false
      for (let f = 1; f <= 20; f++) system.update(f / 60)
      await waitTicks(6)
      expect(groups.every((g: { bodies: { done: boolean } }) => !g.bodies.done), 'distant courts idle during first second').toBe(true)

      const s0 = groups[0].site
      const originalFov = mock.camera.fov
      mock.camera.fov = 64
      mock.camera.position.set(s0.x + 225, s0.y + 4, s0.z)
      system.update(.4)
      expect(groups[0].bodies.done, 'approach must leave work for the queue').toBe(false)
      mock.camera.fov = originalFov
      mock.camera.position.set(s0.x + 120, s0.y + 4, s0.z)
      system.update(0.5)
      expect(groups[0].bodies.done, 'approached court built immediately').toBe(true)

      // Settle landing -> remaining courts finish sequentially.
      mock.game.landingSettled = true
      system.update(1.2)
      await expect.poll(() => groups.every((g: { bodies: { done: boolean } }) => g.bodies.done), { timeout: 15_000, interval: 10 }).toBe(true)
    } finally {
      system.dispose()
    }
  }, 60_000)
})

describe('Mars Ares fauna (#1512)', () => {
  it('keeps distant Mars tumblers off the first second, covers saved resumes, and finishes on approach or settle', async () => {
    const seed = canonicalSeed('ares')
    const ares = PLANETS.find(r => r.id === 'ares')!
    const sea = Number(ares.values['world.lavaAltitude'])
    const data = sharedTerrain(seed, settingsForRecipe(ares)), sampler = new HeightSampler(data)
    const mock = makeMockGame()
    const fauna = createAresFauna({ data, game: mock.game, sampler, liquidHeightAt: () => sea })
    try {
      const site = fauna.plan!.site
      const farX = site.x + data.size * 0.45, farZ = site.z + data.size * 0.45
      mock.camera.position.set(farX, 10, farZ)
      for (const sys of mock.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(builtAnimalSkins(mock.scene), 'distant Mars fauna unbuilt under cover').toHaveLength(0)
      const coat = mock.scene.getObjectsByProperty('name', 'Wildlife warm-up')
        .map(mesh => (mesh as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardNodeMaterial>).material.map)
        .find(map => map?.generateMipmaps)
      expect(coat).toBeDefined()
      expect(mock.game.renderer.initTexture).toHaveBeenCalledWith(coat)

      mock.game.worldInView = true
      mock.game.landingSettled = false
      for (let f = 1; f <= 20; f++) fauna.update(f / 60)
      await waitTicks(6)
      expect(builtAnimalSkins(mock.scene), 'distant Mars fauna stays off the first second').toHaveLength(0)

      mock.game.landingSettled = true
      fauna.update(1.2)
      await expect.poll(() => builtAnimalSkins(mock.scene).length, { timeout: 15_000, interval: 10 }).toBeGreaterThan(0)
    } finally {
      fauna.dispose()
    }

    // Saved resume at site finishes under cover before reveal.
    const covered = makeMockGame()
    const fauna2 = createAresFauna({ data, game: covered.game, sampler, liquidHeightAt: () => sea })
    try {
      const site = fauna2.plan!.site
      covered.camera.position.set(site.x + data.size * 0.45, 10, site.z + data.size * 0.45)
      covered.resumes.push({ p: [site.x, 0, site.z], v: [0, 0, 0] })
      for (const sys of covered.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(builtAnimalSkins(covered.scene).length, 'Mars fauna covered for saved resume').toBeGreaterThan(0)
    } finally {
      fauna2.dispose()
    }

    // Try a direct approach and one where the queue has time to finish.
    for (const slow of [false, true]) {
      const approach = makeMockGame()
      const fauna3 = createAresFauna({ data, game: approach.game, sampler, liquidHeightAt: () => sea })
      try {
        const site = fauna3.plan!.site
        approach.camera.position.set(site.x + data.size * 0.45, 10, site.z + data.size * 0.45)
        approach.game.worldInView = true
        approach.game.landingSettled = false
        fauna3.update(0.1)
        expect(builtAnimalSkins(approach.scene)).toHaveLength(0)
        if (slow) {
          const reach = resolvedQualityProfile() === 'mobile' ? 90 : 160
          approach.camera.position.set(site.x + site.radius + 12 + reach * 1.5 + 30, 10, site.z)
          approach.game.worldInView = false
          for (const sys of approach.systems) await sys.warmCpuDuringBatch?.(async () => {})
          expect(builtAnimalSkins(approach.scene)).toHaveLength(0)
          approach.game.worldInView = true
          fauna3.update(.15)
          expect(builtAnimalSkins(approach.scene).length).toBe(0)
          expect(await framesUntil(() => builtAnimalSkins(approach.scene).length > 0)).toBe(true)
        }
        approach.camera.position.set(site.x + 100, 10, site.z)
        fauna3.update(0.2)
        expect(builtAnimalSkins(approach.scene).length, 'Mars fauna finished immediately on approach').toBeGreaterThan(0)
      } finally {
        fauna3.dispose()
      }
    }
  }, 60_000)
})

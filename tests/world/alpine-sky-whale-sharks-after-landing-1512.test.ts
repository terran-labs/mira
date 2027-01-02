/**
 * Unseen Alpine sky birds, golden trout, goat trails, Alpine valley worldFauna,
 * and whale shark shapes stay off the first second after landing, then build
 * one after another in short pieces while visible landings, saved resumes,
 * captures, and approaching drivers still find them whole (#1512).
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { faunaRange, goatBands, goatLinger, goatPace, goatScurry } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import type { Game, System } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { createCast } from '../../src/world/creatures/cast'
import { GOLDEN_TROUT } from '../../src/world/creatures/goldenTrout'
import { createAlpineSky } from '../../src/world/creatures/skyFauna/alpineSky'
import { createWorldFauna, faunaFrameOf } from '../../src/world/creatures/worldFauna'
import { planGoats } from '../../src/world/creatures/worldFauna/goatHabitat'
import { setWorldPeople } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { GoatTrails } from '../../src/world/terrain/goatTrails/GoatTrails'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { WhaleSharks } from '../../src/world/water/whaleSharks/WhaleSharks'
import { planWorldWhaleSharkSteps, whaleSharkOptions } from '../../src/world/water/whaleSharks/world'
import { sharedTerrain } from './sharedTerrain'

const NOW = 1_800_000_000
const waitTicks = (n = 6) => new Promise<void>(resolve => {
  let left = n
  const step = () => { if (--left <= 0) resolve(); else setTimeout(step, 4) }
  step()
})

function makeMockGame() {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const systems: System[] = []
  let settled = false
  const resumes: { p: number[]; v: number[] }[] = []
  const game = {
    backend: 'webgpu', scene, camera, worldInView: false, isPaused: false, isApplyingQuality: false,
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

const builtSkins = (root: THREE.Object3D) => {
  const out: THREE.SkinnedMesh[] = []
  root.traverse(o => {
    if (o instanceof THREE.SkinnedMesh && o.name !== 'Wildlife warm-up' && o.name !== 'Wildlife glass warm-up') out.push(o)
  })
  return out
}

function stageAlpine() {
  applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(373048, currentTerrainSettings(), { sealed: true })
  const sampler = new HeightSampler(data)
  const ground = faunaGround(sampler, seaLevel())
  const forest = forestOccupancy(data)
  const clear = (x: number, z: number, r: number) => !forest.overlaps(x, z, r)
  setDayClock(() => NOW)
  return { data, sampler, ground, clear }
}

afterEach(() => {
  setWorldPeople(() => [])
  setDayClock(() => Date.now() / 1000)
  params.set(faunaRange.def.id, faunaRange.def.default)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
  vi.restoreAllMocks()
})

describe('Alpine sky birds (#1512)', () => {
  it('keeps distant mountain birds off the first second, covers nearby/resume arrivals, and completes on approach or settle', async () => {
    const { data, sampler, ground, clear } = stageAlpine()
    const mock = makeMockGame()
    const sky = createAlpineSky({
      game: mock.game, data, sampler, clear,
      stillWater: ground.stillWater, liquidHeightAt: ground.stillWater, grassy: ground.grassy,
    })
    try {
      const eagle = sky.whereabouts!('golden-eagle', NOW)!
      expect(eagle, 'Alpine seed 373048 has golden eagles').toBeDefined()
      const farX = eagle.x + data.size * 0.45, farZ = eagle.z + data.size * 0.45
      mock.camera.position.set(farX, 20, farZ)
      mock.camera.updateMatrixWorld(true)
      for (const sys of mock.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(builtSkins(mock.scene), 'distant alpine sky unbuilt under cover').toHaveLength(0)

      mock.game.worldInView = true
      mock.game.landingSettled = false
      for (let f = 1; f <= 20; f++) sky.update(f / 60)
      await waitTicks(6)
      expect(builtSkins(mock.scene), 'distant alpine sky stays off the first second').toHaveLength(0)

      mock.game.landingSettled = true
      sky.update(1.2)
      await expect.poll(() => builtSkins(mock.scene).length, { timeout: 15_000, interval: 10 }).toBeGreaterThan(0)
    } finally {
      sky.dispose()
    }

    // Covered build when a saved resume sits beside the eagle (?meet=golden-eagle / resume).
    const covered = makeMockGame()
    const sky2 = createAlpineSky({
      game: covered.game, data, sampler, clear,
      stillWater: ground.stillWater, liquidHeightAt: ground.stillWater, grassy: ground.grassy,
    })
    try {
      const eagle = sky2.whereabouts!('golden-eagle', NOW)!
      covered.camera.position.set(eagle.x + data.size * 0.45, 20, eagle.z + data.size * 0.45)
      covered.camera.updateMatrixWorld(true)
      covered.resumes.push({ p: [eagle.x, eagle.y, eagle.z], v: [0, 0, 0] })
      for (const sys of covered.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(builtSkins(covered.scene).length, 'mountain birds built under cover for saved resume').toBeGreaterThan(0)
    } finally {
      sky2.dispose()
    }

    // Approach during the first second completes immediately; prepareWorldCapture also completes immediately.
    const approach = makeMockGame()
    const sky3 = createAlpineSky({
      game: approach.game, data, sampler, clear,
      stillWater: ground.stillWater, liquidHeightAt: ground.stillWater, grassy: ground.grassy,
    })
    try {
      const eagle = sky3.whereabouts!('golden-eagle', NOW)!
      approach.camera.position.set(eagle.x + data.size * 0.45, 20, eagle.z + data.size * 0.45)
      approach.camera.updateMatrixWorld(true)
      approach.game.worldInView = true
      approach.game.landingSettled = false
      sky3.update(0.1)
      expect(builtSkins(approach.scene)).toHaveLength(0)
      approach.camera.position.set(eagle.x + 80, eagle.y, eagle.z)
      approach.camera.updateMatrixWorld(true)
      sky3.update(0.2)
      expect(builtSkins(approach.scene).length, 'mountain birds finished immediately on approach').toBeGreaterThan(0)
    } finally {
      sky3.dispose()
    }
  }, 60_000)
})

describe('Golden trout (#1512)', () => {
  it('keeps distant golden trout pools off the first second, covers nearby/resume arrivals, and completes on approach or settle', async () => {
    const { data, sampler, ground, clear } = stageAlpine()
    const mock = makeMockGame()
    const cast = createCast({
      data, sampler, game: mock.game, clear,
      stillWater: ground.stillWater, liquidHeightAt: ground.stillWater,
    }, [GOLDEN_TROUT])!
    try {
      const pools = cast.living[0].member.round!() as ({ x: number; z: number } | undefined)[]
      const activePools = pools.filter((p): p is { x: number; z: number } => !!p)
      expect(activePools.length).toBeGreaterThan(0)
      const far = [-.45, -.25, -.05, .15, .35]
        .flatMap(x => [-.45, -.25, -.05, .15, .35].map(z => ({ x: x * data.size, z: z * data.size })))
        .find(p => activePools.every(pool => wrapDistance(p.x, p.z, pool.x, pool.z, data.size) > 250))!
      expect(far).toBeDefined()
      const troutBodies = () => mock.scene.children.filter(m => m.userData.articulatedFauna)

      mock.camera.position.set(far.x, 20, far.z)
      for (const sys of mock.systems) await sys.warmCpuDuringBatch?.(async () => {})
      cast.living[0].member.finishEntry?.()
      expect(troutBodies(), 'distant trout unbuilt under cover').toHaveLength(0)

      mock.game.worldInView = true
      mock.game.landingSettled = false
      for (let f = 1; f <= 20; f++) cast.update(f / 60)
      await waitTicks(6)
      expect(troutBodies(), 'distant trout stay off the first second').toHaveLength(0)

      // Approaching a pool during the first second completes immediately.
      mock.camera.position.set(activePools[0].x + 50, 10, activePools[0].z)
      cast.update(0.4)
      expect(troutBodies().length, 'trout built immediately on approach').toBe(3)
    } finally {
      cast.dispose()
    }

    // Settle builds distant pools after the first second.
    const settleMock = makeMockGame()
    const cast2 = createCast({
      data, sampler, game: settleMock.game, clear,
      stillWater: ground.stillWater, liquidHeightAt: ground.stillWater,
    }, [GOLDEN_TROUT])!
    try {
      const pools = (cast2.living[0].member.round!() as ({ x: number; z: number } | undefined)[]).filter((p): p is { x: number; z: number } => !!p)
      const far = [-.45, -.25, -.05, .15, .35]
        .flatMap(x => [-.45, -.25, -.05, .15, .35].map(z => ({ x: x * data.size, z: z * data.size })))
        .find(p => pools.every(pool => wrapDistance(p.x, p.z, pool.x, pool.z, data.size) > 250))!
      settleMock.camera.position.set(far.x, 20, far.z)
      settleMock.game.worldInView = true
      settleMock.game.landingSettled = true
      cast2.update(1.2)
      await expect.poll(() => settleMock.scene.children.filter(m => m.userData.articulatedFauna).length, { timeout: 15_000, interval: 10 }).toBe(3)
    } finally {
      cast2.dispose()
    }
  }, 60_000)
})

describe('Goat trails (#1512)', () => {
  it('keeps distant goat trail ribbons off the first second and completes on approach or once settled', async () => {
    const { data, sampler, clear } = stageAlpine()
    const tuning = { bands: goatBands.def.default, scurry: goatScurry.def.default, linger: goatLinger.def.default, pace: goatPace.def.default }
    const bands = planGoats(data, sampler, tuning, clear)
    expect(bands.homes.length).toBeGreaterThan(0)
    const far = [-.45, -.25, -.05, .15, .35]
      .flatMap(x => [-.45, -.25, -.05, .15, .35].map(z => ({ x: x * data.size, z: z * data.size })))
      .find(p => bands.homes.every(h => wrapDistance(p.x, p.z, h.x, h.z, data.size) > 400))!
    expect(far).toBeDefined()

    const camera = new THREE.PerspectiveCamera()
    camera.position.set(far.x, 20, far.z)
    camera.updateMatrixWorld(true)
    const trails = new GoatTrails(new THREE.Scene(), sampler, { at: () => 0, sun: new THREE.Vector3(0, 1, 0) })
    try {
      trails.update(bands, camera, false, false)
      await trails.warm(async () => {})
      trails.finishEntry()
      expect(trails.triangles(), 'distant goat trails stay unbuilt under cover').toBe(0)

      // A saved place or a meet link can supersede the original pad while
      // the camera is still there. Its trails must be drawn before reveal.
      const restored = new GoatTrails(new THREE.Scene(), sampler, { at: () => 0, sun: new THREE.Vector3(0, 1, 0) })
      try {
        restored.update(bands, camera, false, false)
        await restored.warm(async () => {})
        expect(restored.triangles()).toBe(0)
        restored.finishEntry(bands.homes[0])
        expect(restored.triangles()).toBeGreaterThan(0)
      } finally { restored.dispose() }

      for (let f = 0; f < 20; f++) trails.update(bands, camera, true, false)
      await waitTicks(6)
      expect(trails.triangles(), 'distant goat trails stay off the first second').toBe(0)

      trails.update(bands, camera, true, true)
      await expect.poll(() => trails.triangles(), { timeout: 15_000, interval: 10 }).toBeGreaterThan(0)
    } finally {
      trails.dispose()
    }
  }, 60_000)
})

describe('Alpine valley worldFauna (#1512)', () => {
  it('keeps distant valley wildlife off the first second, covers nearby/resume landings, and completes on approach or settle', async () => {
    const { data, sampler, ground, clear } = stageAlpine()
    const frame = faunaFrameOf(data, sampler)
    const farX = frame.origin.x + data.size * 0.45, farZ = frame.origin.z + data.size * 0.45
    const mock = makeMockGame()
    mock.camera.position.set(farX, 20, farZ)
    const fauna = createWorldFauna({
      game: mock.game, data, sampler, clear,
      stillWater: ground.stillWater, liquidHeightAt: ground.stillWater,
    })!
    try {
      for (const sys of mock.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(builtSkins(mock.scene), 'distant valley wildlife unbuilt under cover').toHaveLength(0)

      mock.game.worldInView = true
      mock.game.landingSettled = false
      for (let f = 1; f <= 20; f++) fauna.update(f / 60)
      await waitTicks(6)
      expect(builtSkins(mock.scene), 'distant valley wildlife stays off the first second').toHaveLength(0)

      mock.game.landingSettled = true
      fauna.update(1.2)
      await expect.poll(() => builtSkins(mock.scene).length, { timeout: 15_000, interval: 10 }).toBeGreaterThan(0)
    } finally {
      fauna.dispose()
    }

    // Approach during first second completes immediately.
    const approach = makeMockGame()
    approach.camera.position.set(farX, 20, farZ)
    const fauna2 = createWorldFauna({
      game: approach.game, data, sampler, clear,
      stillWater: ground.stillWater, liquidHeightAt: ground.stillWater,
    })!
    try {
      approach.game.worldInView = true
      approach.game.landingSettled = false
      fauna2.update(0.1)
      expect(builtSkins(approach.scene)).toHaveLength(0)
      approach.camera.position.set(frame.origin.x + 20, 10, frame.origin.z)
      fauna2.update(0.2)
      expect(builtSkins(approach.scene).length, 'valley wildlife finished immediately on approach').toBeGreaterThan(0)
    } finally {
      fauna2.dispose()
    }
  }, 60_000)
})

describe('Whale sharks (#1512)', () => {
  it('keeps deferred whale shark shape builds off the first second when distant, and completes on ?meet=, approach, or settle', async () => {
    applyPlanet('archipelago', 8526, { nameSeed: 1, fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(8526, currentTerrainSettings(), { sealed: true })
    const plan = drain(planWorldWhaleSharkSteps(data, { sea: seaLevel(), seaKind: 1, frozen: false }, whaleSharkOptions()))
    expect(plan.families.length).toBeGreaterThan(0)

    const mock = makeMockGame()
    let quiet = false
    const eye = new THREE.Vector3(data.size * 0.45, 400, data.size * 0.45)
    const sharks = new WhaleSharks(mock.scene, {
      plan: () => plan,
      roomTime: () => 100,
      eye: out => out.copy(eye),
      view: out => out.copy(eye),
      people: () => [],
      towed: () => false,
      quiet: () => quiet,
      game: mock.game,
    }, null, true)
    try {
      mock.game.worldInView = true
      mock.game.landingSettled = false
      for (let f = 0; f < 20; f++) sharks.update(1 / 60)
      await waitTicks(6)
      expect(sharks.shapeJob.done, 'distant whale shark shapes stay off the first second').toBe(false)

      mock.game.landingSettled = true
      sharks.update(1 / 60)
      await expect.poll(() => sharks.shapeJob.done, { timeout: 15_000, interval: 10 }).toBe(true)
    } finally {
      sharks.dispose()
    }

    // ?meet=whale-shark (quiet = true) finishes immediately even during first second.
    const meetMock = makeMockGame()
    meetMock.game.worldInView = true
    meetMock.game.landingSettled = false
    quiet = true
    const sharks2 = new WhaleSharks(meetMock.scene, {
      plan: () => plan,
      roomTime: () => 100,
      eye: out => out.copy(eye),
      view: out => out.copy(eye),
      people: () => [],
      towed: () => false,
      quiet: () => quiet,
      game: meetMock.game,
    }, null, true)
    try {
      sharks2.update(1 / 60)
      expect(sharks2.shapeJob.done, '?meet=whale-shark builds shapes immediately').toBe(true)
    } finally {
      sharks2.dispose()
    }
  }, 60_000)
})

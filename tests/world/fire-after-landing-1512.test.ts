/**
 * Fire's unseen residents stay off the first second after landing, then build
 * one after another in short pieces while nearby arrivals and approaching drivers
 * still find them whole (#1512).
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import type { Game, System } from '../../src/core/Game'
import { LateJob, type SliceStep } from '../../src/core/sliced'
import { ChimePlates } from '../../src/world/chime/ChimePlates'
import { Choir } from '../../src/world/chime/choir'
import { chimeSites, singerPlace } from '../../src/world/chime/sites'
import { mountChime } from '../../src/world/creatures/obsidianFauna/chimeSite'
import { atBank } from '../../src/world/creatures/obsidianFauna/fireBirds'
import { glassBankSteps } from '../../src/world/creatures/obsidianFauna/glassBank'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { setWorldPeople } from '../../src/world/people'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { drain } from '../../src/core/sliced'
import { sharedTerrain } from './sharedTerrain'

const volcanic = () => sharedTerrain(982014, settingsForRecipe(PLANETS.find(p => p.id === 'volcanic')!))
const waitTicks = (n = 5) => new Promise<void>(resolve => {
  let left = n
  const step = () => { if (--left <= 0) resolve(); else setTimeout(step, 4) }
  step()
})

/**
 * Let the sliced builder work until `ready`. Counted in turns of a zero timer, which is what the builder
 * waits for between its slices here, and not in seconds: on a busy computer each turn takes longer, and
 * the builder still does at least one piece of the work in each of its own (#1949, #1970).
 */
const framesUntil = async (ready: () => boolean, most = 10_000) => {
  for (let f = 0; f < most && !ready(); f++) await new Promise<void>(resolve => setTimeout(resolve, 0))
  return ready()
}

/**
 * Drive `LateJob.queued` deterministically on fake zero-delay timers and a synthetic 3 ms clock per slice,
 * preventing CPU contention on loaded runners from starving the 2 ms frame budget (#1949, #1970).
 */
async function withSyntheticFrames<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let elapsed = 0
  const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => elapsed += 3)
  try {
    return await run()
  } finally {
    try {
      // Drain any trailing nextFrame() timer scheduled by pumpQueuedLateJobs before restoring
      // real timers so module-level queuedPumpRunning never stays stuck true for later tests.
      for (let i = 0; i < 10_000 && vi.getTimerCount() > 0; i++) {
        await vi.advanceTimersToNextTimerAsync()
      }
    } finally {
      nowSpy.mockRestore()
      vi.useRealTimers()
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
  setWorldPeople(() => [])
  params.set(faunaRange.def.id, faunaRange.def.default)
  vi.restoreAllMocks()
})

describe('LateJob.queued sequential scheduling (#1512)', () => {
  it('allows only one priority slice per animation frame even when scheduler.yield resolves immediately', async () => {
    const frames: FrameRequestCallback[] = []
    const steps: number[] = []
    let elapsed = 0
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
    vi.stubGlobal('scheduler', { yield: () => Promise.resolve() })
    vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
    const job = new LateJob((function* () { steps.push(1); elapsed += 3; yield; steps.push(2) })())
    try {
      const pending = job.queued(2, undefined, true)
      expect(steps).toEqual([])
      frames.shift()!(elapsed)
      // Allow all continuations of an immediate yield to run without painting.
      await waitTicks(2)
      expect(steps).toEqual([1])
      frames.shift()!(elapsed)
      await pending
      expect(steps).toEqual([1, 2])
    } finally {
      job.drop()
      frames.shift()?.(elapsed)
      vi.unstubAllGlobals()
    }
  })

  it('promotes an approaching resident ahead of older deferred work', async () => {
    const order: string[] = []
    const job = (name: string) => new LateJob((function* () { order.push(name); yield })())
    const far = job('far'), near = job('near')
    const first = far.queued(), second = near.queued()
    void near.queued(2, undefined, true)
    expect(order).toEqual([])
    await Promise.all([first, second])
    expect(order).toEqual(['near', 'far'])
  })

  it('runs queued jobs strictly one after another, pauses when gated off, and advances past urgent .now()/.drop()', async () => {
    const order: string[] = []
    let open = false
    // One step consumes the slice. Close the gate in that step, before a poll can miss the entire job.
    let elapsed = 0
    vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
    const make = (name: string, steps: number) => new LateJob((function* (): Generator<SliceStep, void> {
      for (let i = 0; i < steps; i++) {
        order.push(`${name}:${i}`)
        elapsed++
        if (name === 'a' && i === 1) open = false
        yield
      }
    })())
    const a = make('a', 4), b = make('b', 4), c = make('c', 3), d = make('d', 3)
    const gate = () => open
    const pa = a.queued(0.001, gate)
    const pb = b.queued(0.001, gate)
    const pc = c.queued(0.001, gate)
    const pd = d.queued(0.001, gate)
    await waitTicks(4)
    expect(order, 'zero steps while gated off').toEqual([])

    open = true
    void a.queued(0.001, gate)
    expect(await framesUntil(() => order.length === 2)).toBe(true)
    expect(order).toEqual(['a:0', 'a:1'])
    expect(a.done).toBe(false)
    await waitTicks(4)
    const pausedCount = order.length
    await waitTicks(4)
    expect(order.length, 'no steps while paused').toBe(pausedCount)
    // Urgent finish on c and drop on b while paused.
    c.now()
    b.drop()
    await Promise.all([pb, pc])
    expect(b.done && c.done).toBe(true)

    // Resume and confirm a finishes before d begins.
    open = true
    void a.queued(0.001, gate)
    await Promise.all([pa, pd])
    const lastA = order.map(s => s.startsWith('a:')).lastIndexOf(true)
    const firstD = order.findIndex(s => s.startsWith('d:'))
    expect(lastA).toBeGreaterThanOrEqual(0)
    expect(firstD).toBeGreaterThan(lastA)
  })
})

describe('Fire residents deferred off the first second after landing (#1512)', () => {
  function stageFire() {
    const data = volcanic(), sampler = new HeightSampler(data)
    const home = singerPlace(data)!, site = chimeSites(data)[home.site]
    const choir = new Choir(site, data.size, data.seed, home.site)
    const bank = drain(glassBankSteps({ data, sampler, liquidHeightAt: () => -10 } as unknown as WorldFaunaContext))!
    expect(bank, 'Fire seed 982014 has a glass bird bank').toBeDefined()
    const far = [-.45, -.25, -.05, .15, .35].flatMap(x => [-.45, -.25, -.05, .15, .35].map(z => ({ x: x * data.size, z: z * data.size })))
      .find(p =>
        chimeSites(data).every(s => wrapDistance(p.x, p.z, s.x, s.z, data.size) > 560) &&
        wrapDistance(p.x, p.z, bank.x, bank.z, data.size) > 360,
      )!
    expect(far, 'a landing spot far from plates, Chime, and glass birds').toBeDefined()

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

    const plates = new ChimePlates(game, { data })
    const chime = mountChime(game, sampler, data.size, home, { choir, seed: data.seed })
    const birds = atBank({
      game, data, sampler, liquidHeightAt: () => -10,
    } as unknown as WorldFaunaContext, bank)

    const dispose = () => {
      birds.dispose()
      chime.dispose()
      plates.dispose()
    }
    return { data, sampler, home, site, choir, bank, far, scene, camera, systems, game, resumes, plates, chime, birds, dispose }
  }

  it('keeps unseen ChimePlates, Chime, and Glass Birds / Emberlings idle during the first second, then builds them sequentially after landing settles', async () => {
    const s = stageFire()
    try {
      s.camera.position.set(s.far.x, 10, s.far.z)
      s.plates.prepareCoveredDraw()
      for (const sys of s.systems) sys.prepareCoveredDraw?.()
      for (const sys of s.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(s.plates['build']?.done, 'plates stay unbuilt under cover when far').toBe(false)
      expect(s.chime.singer, 'Chime stays unbuilt under cover when far').toBeUndefined()
      expect(s.birds.skins.bodies.done, 'Glass Birds/Emberlings stay unbuilt under cover when far').toBe(false)

      // Enter play with landingSettled = false (first second).
      s.game.worldInView = true
      s.game.landingSettled = false
      for (let f = 0; f < 30; f++) {
        s.plates.update(1 / 60)
        s.chime.update(f / 60)
        s.birds.update(f / 60)
      }
      await waitTicks(6)
      expect(s.plates['build']?.done, 'plates do not build in the first second').toBe(false)
      expect(s.chime.singer, 'Chime does not build in the first second').toBeUndefined()
      expect(s.birds.skins.bodies.done, 'Glass Birds/Emberlings do not build in the first second').toBe(false)

      // Track completion order once landingSettled flips true.
      const finishedOrder: string[] = []
      const record = () => {
        if (s.plates['build']?.done && !finishedOrder.includes('plates')) finishedOrder.push('plates')
        if (s.scene.children.filter(o => o.name.startsWith('Chime ')).length === s.choir.seats.length && !finishedOrder.includes('chime')) finishedOrder.push('chime')
        if (s.birds.skins.bodies.done && !finishedOrder.includes('birds')) finishedOrder.push('birds')
      }
      s.game.landingSettled = true
      await withSyntheticFrames(async () => {
        s.plates.update(0.02)
        s.chime.update(1.1)
        s.birds.update(1.1)
        for (let f = 0; f < 10_000 && finishedOrder.length < 3; f++) {
          await vi.advanceTimersToNextTimerAsync()
          record()
        }
      })
      expect(finishedOrder, 'sequential FIFO completion order').toEqual(['plates', 'chime', 'birds'])
    } finally {
      s.dispose()
    }
  }, 60_000)

  it('finishes nearby residents under cover for camera, saved resumes, and ?meet= arrivals', async () => {
    const s = stageFire()
    try {
      // Camera far away, but saved resume is at Chime sanctuary and another at Glass Birds bank.
      s.camera.position.set(s.far.x, 10, s.far.z)
      s.resumes.push(
        { p: [s.home.x, s.home.y, s.home.z], v: [0, 0, 0] },
        { p: [s.bank.x, 0, s.bank.z], v: [0, 0, 0] },
      )
      s.plates.prepareCoveredDraw()
      for (const sys of s.systems) sys.prepareCoveredDraw?.()
      for (const sys of s.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(s.plates['build']?.done, 'plates finished under cover for saved resume').toBe(true)
      expect(s.chime.singer, 'Chime caller finished under cover for saved resume').toBeDefined()
      expect(s.scene.children.filter(o => o.name.startsWith('Chime '))).toHaveLength(s.choir.seats.length)
      expect(s.birds.skins.bodies.done, 'Glass Birds/Emberlings finished under cover for saved resume').toBe(true)
    } finally {
      s.dispose()
    }
  }, 60_000)

  it('slices approaching animals, keeps the caller audible and finishes in sight or on capture', async () => {
    const s = stageFire()
    try {
      s.camera.position.set(s.far.x, 10, s.far.z)
      s.game.worldInView = true
      s.game.landingSettled = false
      s.plates.update(0.02)
      s.chime.update(0.1)
      s.birds.update(0.1)
      expect(s.plates['build']?.done).toBe(false)
      expect(s.chime.singer).toBeUndefined()
      expect(s.birds.skins.bodies.done).toBe(false)

      // Drive into approach range of plates (450 m, outside 420 m draw reach, inside 500 m approach reach).
      s.camera.position.set(s.site.x + 450, s.site.y + 5, s.site.z)
      s.plates.update(0.02)
      expect(s.plates['build']?.done, 'plates built before entering draw reach').toBe(true)

      // Drive into approach range of Chime sanctuary (150 m, outside ~132 m draw reach, inside ~192 m approach reach).
      s.camera.position.set(s.home.x + 150, s.home.y + 2, s.home.z)
      s.game.worldInView = false
      for (const sys of s.systems) sys.prepareCoveredDraw?.()
      for (const sys of s.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(s.scene.children.filter(o => o.name.startsWith('Chime '))).toHaveLength(1)
      s.game.worldInView = true
      await withSyntheticFrames(async () => {
        s.chime.update(0.2)
        expect(s.chime.singer, 'Chime caller built before entering draw reach').toBeDefined()
        expect(s.scene.children.filter(o => o.name.startsWith('Chime '))).toHaveLength(1)
        // One slice per frame on a synthetic clock so CPU load cannot starve the 2 ms budget (#1970).
        await vi.advanceTimersToNextTimerAsync()
        expect(s.scene.children.filter(o => o.name.startsWith('Chime ')).length, 'the first slice leaves work for later frames').toBeLessThan(s.choir.seats.length)
        await vi.runAllTimersAsync()
      })
      expect(s.scene.children.filter(o => o.name.startsWith('Chime '))).toHaveLength(s.choir.seats.length)
      s.camera.position.x = s.home.x
      s.chime.update(0.3)
      expect(s.scene.children.filter(o => o.name.startsWith('Chime '))).toHaveLength(s.choir.seats.length)

      // Drive into approach range of Glass Birds / Emberlings (200 m, outside 185 m draw reach, inside 245 m approach reach).
      s.camera.position.set(s.bank.x + 200, 5, s.bank.z)
      s.game.worldInView = false
      for (const sys of s.systems) await sys.warmCpuDuringBatch?.(async () => {})
      expect(s.birds.skins.bodies.done).toBe(false)
      s.game.worldInView = true
      await withSyntheticFrames(async () => {
        s.birds.update(0.2)
        expect(s.birds.skins.bodies.done).toBe(false)
        await vi.advanceTimersToNextTimerAsync()
        expect(s.birds.skins.bodies.done, 'the first slice leaves work for later frames').toBe(false)
        await vi.runAllTimersAsync()
      })
      expect(s.birds.skins.bodies.done).toBe(true)
      s.camera.position.x = s.bank.x
      s.birds.update(0.3)
      expect(s.birds.skins.bodies.done).toBe(true)
    } finally {
      s.dispose()
    }

    // Also verify prepareWorldCapture finishes nearby unbuilt residents immediately.
    const c = stageFire()
    try {
      c.camera.position.set(c.home.x, c.home.y + 2, c.home.z)
      c.plates.prepareWorldCapture()
      for (const sys of c.systems) sys.prepareWorldCapture?.()
      expect(c.plates['build']?.done).toBe(true)
      expect(c.chime.singer).toBeDefined()
      expect(c.scene.children.filter(o => o.name.startsWith('Chime '))).toHaveLength(c.choir.seats.length)

      c.camera.position.set(c.bank.x, 5, c.bank.z)
      for (const sys of c.systems) sys.prepareWorldCapture?.()
      expect(c.birds.skins.bodies.done).toBe(true)
    } finally {
      c.dispose()
    }
  }, 60_000)

  it('slices every Fire resident build into fine-grained pieces with no multi-animal stall', () => {
    const s = stageFire()
    try {
      const measure = (job: LateJob) => {
        let steps = 0
        let maxStepMs = 0
        while (!job.done) {
          const t0 = performance.now()
          job.advanceOnce()
          const dt = performance.now() - t0
          if (dt > maxStepMs) maxStepMs = dt
          steps++
        }
        return { steps, maxStepMs }
      }
      const plateStats = measure(s.plates['build']!)
      const birdStats = measure(s.birds.skins.bodies)
      expect(plateStats.steps, 'ChimePlates yields frequently').toBeGreaterThan(25)
      expect(birdStats.steps, 'Glass Birds/Emberlings yield frequently (not once per bird)').toBeGreaterThan(100)
    } finally {
      s.dispose()
    }
  }, 60_000)
})

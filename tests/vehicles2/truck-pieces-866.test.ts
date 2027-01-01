/** The parked trucks are made in pieces, with a turn for the page between them (#866). */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Vector3, type Group, type Mesh } from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { hurry, runBreathing, workBesideMotion } from '../../src/core/sliced'
import { Omega } from '../../src/vehicles/omega/Omega'
import * as omegaShapes from '../../src/vehicles/omega/stockBase'
import { unseenBodyWait } from '../../src/vehicles/unseenBody'
import { harness } from './harness'

/** Every mesh of a shape: its name, its material and every number of its geometry. */
function meshes(root: Group) {
  const out: { name: string; material: string; index: number[] | null; attributes: Record<string, number[]> }[] = []
  root.traverse(o => {
    const mesh = o as Mesh
    if (!mesh.isMesh) return
    const { geometry } = mesh, material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
    out.push({
      name: `${mesh.parent?.name}/${mesh.name}`, material: material.name,
      index: geometry.index ? Array.from(geometry.index.array) : null,
      attributes: Object.fromEntries(Object.entries(geometry.attributes).map(([name, a]) => [name, Array.from(a.array)])),
    })
  })
  return out
}

const freshCyber = async () => { vi.resetModules(); return import('../../src/vehicles/cyber/stockBase') }

beforeAll(initPhysics)
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

/** An Omega whose files and whose shape arrive when the test says so. */
function omegaWaiting(config: number) {
  const h = harness()
  vi.stubGlobal('window', globalThis)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let loaded!: (shape: ReturnType<typeof omegaShapes.generatedOmegaShape>) => void, arrived!: () => void
  vi.spyOn(omegaShapes, 'loadOmegaShape').mockReturnValue(new Promise(resolve => { loaded = resolve }))
  vi.spyOn(omegaShapes, 'downloadOmegaShape').mockReturnValue(new Promise(resolve => { arrived = resolve }))
  const truck = new Omega(h.game, h.terrain, new Vector3(0, 2, 0), 0, config)
  return { h, truck, loaded, arrived, limit: unseenBodyWait.value * 1000 }
}

describe('trucks made in pieces (#866)', () => {
  it('makes the same Cyber in pieces as in one go, vertex for vertex', async () => {
    const [pieces] = await (await freshCyber()).loadCyberShape(0)
    const whole = (await freshCyber()).stockCyberBase()
    expect(whole).not.toBe(pieces)
    const a = meshes(pieces), b = meshes(whole)
    expect(a.length).toBeGreaterThan(8)
    expect(a.map(m => [m.name, m.material])).toEqual(b.map(m => [m.name, m.material]))
    // Compared as strings: a mismatch would otherwise print every vertex.
    a.forEach((m, i) => expect(JSON.stringify(m) === JSON.stringify(b[i]), m.name).toBe(true))
  }, 30_000)

  it('gives trucks that load at the same time one whole shape, even when one is wanted at once', async () => {
    const module = await freshCyber()
    const first = module.loadCyberShape(0), second = module.loadCyberShape(0)
    await new Promise(resolve => setTimeout(resolve, 0))
    const now = module.stockCyberBase(), parts = now.children.length
    expect((await first)[0]).toBe(now)
    expect((await second)[0]).toBe(now)
    expect(now.children).toHaveLength(parts)
    expect(new Set(now.children.map(child => child.name)).size).toBe(parts)
  }, 30_000)

  it('takes no further turns once the player waits for the truck', async () => {
    const turns = vi.spyOn(globalThis, 'MessageChannel')
    function* job() { for (let i = 0; i < 6; i++) yield; return 'whole' }
    expect(await runBreathing(job(), 0)).toBe('whole')
    expect(turns.mock.calls.length).toBeGreaterThanOrEqual(6)

    turns.mockClear()
    const run = runBreathing(job(), 0)
    hurry(run)
    expect(await run).toBe('whole')
    // The one turn it was already taking.
    expect(turns).toHaveBeenCalledTimes(1)
  })

  describe('beside the dive', () => {
    // The scheduler remembers the last turn. A new dive must start after it even when fake frames outrun real time.
    let now = 0
    /** Frames that begin when the test says so. `work` is what the frame does itself, `piece` what one step costs. */
    function dive(piece: number) {
      now = Math.ceil(Math.max(now, performance.now())) + 1000
      let frame: FrameRequestCallback[] = []
      const timeline = { currentTime: now }
      vi.spyOn(performance, 'now').mockImplementation(() => now)
      vi.stubGlobal('document', { hidden: false, timeline, addEventListener: () => {}, removeEventListener: () => {} })
      vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frame.push(run))
      vi.stubGlobal('cancelAnimationFrame', () => {})
      const done: string[] = []
      function* job(name: string, steps: number) { for (let i = 0; i < steps; i++) { now += piece; done.push(name); yield } return name }
      /** One frame, and the pieces it was given. */
      const next = async (work: number) => {
        timeline.currentTime = now = Math.ceil((now + 1) / 16) * 16
        const due = frame, before = done.length
        frame = []
        now += work
        due.forEach(run => run(timeline.currentTime))
        for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0))
        return done.slice(before)
      }
      return { job, next }
    }
    afterEach(() => workBesideMotion(false))

    it('takes at most four milliseconds of a frame, and none of a frame that is used already', async () => {
      const { job, next } = dive(2)
      workBesideMotion(true)
      const run = runBreathing(job('truck', 5))
      expect(await next(1)).toEqual(['truck', 'truck'])
      expect(await next(9)).toEqual([])
      expect(await next(30)).toEqual([])
      expect(await next(7)).toEqual(['truck', 'truck'])
      expect(await next(1)).toEqual(['truck'])
      expect(await run).toBe('truck')
    })

    it('gives no frame to both trucks', async () => {
      const { job, next } = dive(4)
      workBesideMotion(true)
      const both = Promise.all([runBreathing(job('cyber', 2)), runBreathing(job('omega', 2))])
      const frames: string[][] = []
      for (let i = 0; i < 6; i++) frames.push(await next(1))
      expect(Math.max(...frames.map(frame => frame.length))).toBe(1)
      expect(frames.flat().sort()).toEqual(['cyber', 'cyber', 'omega', 'omega'])
      expect(await both).toEqual(['cyber', 'omega'])
    })

    it('goes on in long turns once the cloud covers the view, also when no frame ever had room', async () => {
      const { job, next } = dive(2)
      workBesideMotion(true)
      const run = runBreathing(job('truck', 6))
      expect(await next(20)).toEqual([])
      workBesideMotion(false)
      expect(await next(20)).toHaveLength(6)
      expect(await run).toBe('truck')
    })
  })

  // The bug: on a slow or busy phone the player drove up to the plain body, because the page's own work
  // counted against the time allowed for the download.
  it('the Omega ends with its sculpted body on a page busy for longer than the limit', async () => {
    const { h, limit, loaded, arrived, truck } = omegaWaiting(1)
    const mount = vi.spyOn(truck, 'mountSculpted'), sculpt = omegaShapes.generatedOmegaShape(1)[0].clone()
    sculpt.name = 'omega-hybrid-source'
    try {
      // The page was held past the limit: its overdue timer comes first, then the news that the files are here.
      vi.advanceTimersToNextTimer()
      arrived()
      // Building takes longer than the limit as well.
      await vi.advanceTimersByTimeAsync(limit * 5)
      expect(truck.bodyReady).toBe(false)
      loaded([sculpt, omegaShapes.generatedOmegaShape(1)[1]])
      expect(await truck.waitForCoveredBody()).toBe(true)
      expect(mount.mock.calls.map(call => call[0])).toEqual([sculpt])
    } finally { truck.dispose(); h.world.free() }
  })

  it('the Omega takes its generated body when the files never come', async () => {
    // Another build: a loaded body is kept for the next truck of the same one.
    const { h, limit, truck } = omegaWaiting(3)
    try {
      await vi.advanceTimersByTimeAsync(limit - 1)
      expect(truck.bodyReady).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(truck.bodyReady).toBe(true)
    } finally { truck.dispose(); h.world.free() }
  })
})

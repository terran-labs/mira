import { afterEach, describe, expect, it, vi } from 'vitest'
import { Vector2, Vector3 } from 'three/webgpu'
import { arrivalPath, ARRIVAL_START_FOV } from '../../src/core/arrival'
import { drain, runSliced } from '../../src/core/sliced'
import { ViewFit } from '../../src/core/viewFit'

describe('runSliced hidden-tab handoff and budget guards', () => {
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancelRaf = globalThis.cancelAnimationFrame
  const prevDoc = globalThis.document

  afterEach(() => {
    if (prevRaf === undefined) delete (globalThis as Record<string, unknown>).requestAnimationFrame
    else globalThis.requestAnimationFrame = prevRaf
    if (prevCancelRaf === undefined) delete (globalThis as Record<string, unknown>).cancelAnimationFrame
    else globalThis.cancelAnimationFrame = prevCancelRaf
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document
    else globalThis.document = prevDoc
  })

  it('continues via timer instead of hanging when the tab hides after requestAnimationFrame was queued', async () => {
    let hidden = false
    const listeners = new Set<() => void>()
    const cancelled: number[] = []
    let nextId = 1

    // Simulate a browser that never fires queued rAF callbacks once the tab goes hidden.
    globalThis.requestAnimationFrame = vi.fn(() => nextId++) as unknown as typeof requestAnimationFrame
    globalThis.cancelAnimationFrame = vi.fn((id: number) => { cancelled.push(id) }) as unknown as typeof cancelAnimationFrame
    ;(globalThis as unknown as { document: unknown }).document = {
      get hidden() { return hidden },
      addEventListener(type: string, fn: () => void) { if (type === 'visibilitychange') listeners.add(fn) },
      removeEventListener(type: string, fn: () => void) { if (type === 'visibilitychange') listeners.delete(fn) },
    }

    let steps = 0
    function* job() {
      steps++; yield
      steps++; yield
      steps++
    }

    const done = runSliced(job(), 6)
    // Tab hides while the initial rAF is still pending.
    hidden = true
    for (const fn of [...listeners]) fn()

    await done
    expect(steps).toBe(3)
    expect(cancelled.length).toBeGreaterThanOrEqual(1)
    expect(listeners.size).toBe(0)
  })

  it('repaints during consecutive covered slices and waits for a frame for visible work', async () => {
    const turns: string[] = []
    let time = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => time)
    vi.stubGlobal('scheduler', { yield: async () => { turns.push('task') } })
    vi.stubGlobal('requestAnimationFrame', (paint: FrameRequestCallback) => {
      turns.push('frame')
      queueMicrotask(() => paint(time))
      return 1
    })
    function* build() {
      yield 'task' as const // Still inside the budget.
      for (let i = 0; i < 5; i++) {
        time += 10
        yield 'task' as const
      }
      time += 5
      yield
    }
    try {
      await runSliced(build(), 5)
      expect(turns).toEqual(['frame', 'task', 'task', 'task', 'frame', 'task', 'frame'])
    } finally {
      clock.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('normalizes non-finite budgetMs and drains synchronously in drain()', async () => {
    let ran = 0
    function* job() { ran++; yield; ran++ }
    drain(job())
    expect(ran).toBe(2)

    let slicedRan = 0
    function* job2() { slicedRan++; yield; slicedRan++ }
    await runSliced(job2(), Number.NaN)
    expect(slicedRan).toBe(2)
  })

  it('asks a budget given as a function again for every frame, and takes 6 ms for nonsense', async () => {
    // Every piece takes 2 ms of a clock that only the job moves.
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      /** The pieces done in each frame of a job of 12, by the budgets each frame is given. */
      const frames = async (budgets: number | number[]): Promise<number[]> => {
        const done: number[] = []
        globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => { done.push(0); queueMicrotask(() => cb(now)); return done.length }
        let asked = 0
        function* job() { for (let i = 0; i < 12; i++) { now += 2; done[done.length - 1]++; yield } }
        await runSliced(job(), typeof budgets === 'number' ? budgets : () => budgets[Math.min(asked++, budgets.length - 1)])
        return done
      }
      // The first is asked before the first frame.
      expect(await frames([8, 4, 2, 100])).toEqual([4, 2, 1, 5])
      expect(await frames([Number.NaN, 0, -3, Number.POSITIVE_INFINITY])).toEqual([3, 3, 3, 3, 0])
      // A plain number is the same in every frame.
      expect(await frames(4)).toEqual([2, 2, 2, 2, 2, 2, 0])
    } finally { clock.mockRestore() }
  })
})

describe('arrivalPath non-finite t guard', () => {
  it('clamps NaN and Infinity t safely without producing NaN camera vectors or fov', () => {
    const path = arrivalPath({ x: 10, z: -20, heading: 0.5, floor: 5, altitude: 1, arm: 10, heightRatio: 0.4, fov: 60 })
    const pos = new Vector3()
    const look = new Vector3()

    const fovNan = path.pose(Number.NaN, pos, look)
    expect(fovNan).toBe(ARRIVAL_START_FOV)
    expect(pos.distanceTo(path.top)).toBeLessThan(1e-9)
    expect(Number.isFinite(pos.x + pos.y + pos.z + look.x + look.y + look.z)).toBe(true)

    const fovNegInf = path.pose(Number.NEGATIVE_INFINITY, pos, look)
    expect(fovNegInf).toBe(ARRIVAL_START_FOV)
    expect(pos.distanceTo(path.top)).toBeLessThan(1e-9)

    const fovPosInf = path.pose(Number.POSITIVE_INFINITY, pos, look)
    expect(fovPosInf).toBe(ARRIVAL_START_FOV)
    expect(pos.distanceTo(path.top)).toBeLessThan(1e-9)
  })
})

describe('ViewFit non-finite dimension and NaN aspect guards', () => {
  it('ignores non-finite dimensions in measure() and marks NaN camera aspect as stale', () => {
    const renderer = {
      w: 800,
      h: 600,
      getSize: (t: Vector2) => t.set(renderer.w, renderer.h),
      setSize(w: number, h: number) { renderer.w = w; renderer.h = h },
    }
    const camera = { aspect: 800 / 600, updateProjectionMatrix: vi.fn() }
    const fit = new ViewFit(renderer, camera, new Vector2())

    fit.measure(800, 600)
    fit.measure(Number.POSITIVE_INFINITY, 600)
    fit.measure(800, Number.NaN)
    expect([fit.width, fit.height]).toEqual([800, 600])

    camera.aspect = Number.NaN
    expect(fit.stale).toBe(true)
    expect(fit.fit()).toBe(true)
    expect(camera.aspect).toBeCloseTo(800 / 600, 5)
    expect(fit.stale).toBe(false)
  })
})

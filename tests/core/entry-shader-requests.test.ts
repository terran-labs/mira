import { afterEach, describe, expect, it, vi } from 'vitest'
import { Scene, type WebGPURenderer } from 'three/webgpu'
import { CoveredPipelines } from '../../src/core/coveredPipelines'
import { flashSwitches } from '../../src/core/flashSwitches'
import { Game, SCENERY_HOLD_MS, type System } from '../../src/core/Game'
import { RequestSender, SEND_EVERY_MS } from '../../src/core/requestSender'

// ?sendShaders=1 and ?holdScenery=1 (#904). Bugs caught: an entry that builds other shaders, or in another order, because
// of a switch; sends that go on once the player drives; a send on a lost device; an entry that hangs on the scenery hold.

afterEach(() => {
  flashSwitches.sendShaders = flashSwitches.holdScenery = false
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks()
})

type Pending = Promise<unknown>[] | null

/** One covered entry whose every frame asks for the shaders not yet asked for, built `buildMs` later. */
function world(buildMs: number) {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const scene = new Scene()
  const asked: string[] = [], events: string[] = []
  const submit = vi.fn(() => { events.push('send') })
  const parts = ['sky', 'terrain', 'rock', 'tree', 'grass', 'water'].map(name => ({ object: {}, scene, pipeline: {}, geometry: {}, material: { name } }))
  const built = new Set<string>()
  const backend = {
    device: { queue: { onSubmittedWorkDone: async () => {}, submit } },
    createRenderPipeline(object: { material: { name: string } }, promises: Pending) {
      const { name } = object.material
      asked.push(name); events.push(name)
      promises?.push(new Promise<void>(resolve => setTimeout(() => { built.add(name); resolve() }, buildMs)))
    },
    draw: vi.fn(),
  }
  let builtWhenSceneryRan = -1, sceneryAt = -1, start = 0
  const system: System = { warmCpuDuringBatch: async () => { builtWhenSceneryRan = built.size; sceneryAt = performance.now() - start } }
  const requested = new Set<string>()
  const renderer = { render: vi.fn(), _nodes: { nodeFrame: { frameId: 0 } }, backend }
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [system], scene, backend: 'webgpu', renderer,
    quality: { governor: { level: 3, auto: false, levelPinned: true } },
    postChain: { render: vi.fn(() => {
      for (const part of parts) if (!requested.has(part.material.name)) {
        requested.add(part.material.name)
        backend.createRenderPipeline(part, null)
      }
    }) },
  })
  const enter = async (ms: number) => {
    let done = false
    start = performance.now()
    const run = game.precompile().then(() => { done = true })
    await vi.advanceTimersByTimeAsync(ms)
    expect(done).toBe(true)
    await run
  }
  return { game, backend, parts, asked, events, submit, enter, scenery: () => ({ built: builtWhenSceneryRan, at: sceneryAt }) }
}

const arms = [[false, false], [true, false], [false, true], [true, true]] as const

describe('a covered entry with the shader switches', () => {
  it('asks for the same shaders in the same order whichever is on, and sends nothing with both off', async () => {
    const orders: string[][] = []
    for (const [send, hold] of arms) {
      Object.assign(flashSwitches, { sendShaders: send, holdScenery: hold })
      const w = world(50)
      await w.enter(3_000)
      expect(w.asked.length).toBe(w.parts.length)
      expect(w.submit.mock.calls.length > 0).toBe(send)
      orders.push(w.asked)
    }
    for (const order of orders) expect(order).toEqual(orders[0])
  })

  it('sends the ground the moment it is asked for, and nothing once the player drives', async () => {
    flashSwitches.sendShaders = true
    const w = world(50)
    await w.enter(3_000)
    expect(w.events[w.events.indexOf('terrain') + 1]).toBe('send')
    const sent = w.submit.mock.calls.length
    expect(w.submit.mock.calls.every(call => JSON.stringify(call) === '[[]]')).toBe(true)
    w.parts.forEach(part => w.backend.createRenderPipeline(part, null))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.submit.mock.calls.length).toBe(sent)
    expect(w.game.entrySender).toBeNull()
  })

  it('holds the scenery work until the shaders are built, and no longer than the limit', async () => {
    const off = world(1_000)
    await off.enter(8_000)
    expect(off.scenery().built).toBe(0)
    flashSwitches.holdScenery = true
    const quick = world(1_000)
    await quick.enter(8_000)
    expect(quick.scenery().built).toBe(quick.parts.length)
    const slow = world(SCENERY_HOLD_MS + 3_000)
    await slow.enter(SCENERY_HOLD_MS + 8_000)
    expect(slow.scenery().built).toBe(0)
    expect(slow.scenery().at).toBeGreaterThanOrEqual(SCENERY_HOLD_MS)
    expect(slow.scenery().at).toBeLessThan(SCENERY_HOLD_MS + 1_000)
  })
})

describe('the request sender', () => {
  const rig = () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const submit = vi.fn()
    const renderer = { backend: { device: { queue: { submit } } }, _isDeviceLost: false }
    return { submit, renderer, sender: RequestSender.forRenderer(renderer)!, pass: (ms: number) => { now += ms } }
  }

  it('sends what has gathered, once a batch and not once a shader', () => {
    const { submit, sender, pass } = rig()
    for (let i = 0; i < 50; i++) { sender.request(false); pass(SEND_EVERY_MS / 10) }
    expect(sender.asked).toBe(50)
    expect(submit.mock.calls.length).toBe(5)
  })

  it('does nothing on WebGL, on a lost device, after a throw or once closed', () => {
    expect(RequestSender.forRenderer({ backend: {} })).toBeNull()
    expect(RequestSender.forRenderer({ backend: { device: null } })).toBeNull()
    const lost = rig()
    lost.renderer._isDeviceLost = true
    lost.sender.request(true)
    expect(lost.submit).not.toHaveBeenCalled()
    const broken = rig()
    broken.submit.mockImplementation(() => { throw new Error('lost') })
    expect(() => { broken.sender.request(true); broken.sender.request(true) }).not.toThrow()
    expect(broken.submit).toHaveBeenCalledOnce()
    const closed = rig()
    closed.sender.close()
    closed.sender.request(true)
    expect(closed.submit).not.toHaveBeenCalled()
  })

  it('leaves the order and the promises of a batch alone', async () => {
    const scene = {}
    const order: number[] = []
    const { submit, renderer } = rig()
    const backend = Object.assign(renderer.backend, {
      createRenderPipeline: (object: { id: number }, pending: Pending) => { order.push(object.id); pending!.push(Promise.resolve()) },
      draw: vi.fn(),
    })
    const batch = CoveredPipelines.forRenderer(Object.assign(renderer, { _nodes: { nodeFrame: { frameId: 0 } } }) as unknown as WebGPURenderer, scene)!
    batch.sender = RequestSender.forRenderer(renderer)
    batch.run(true, () => { for (let id = 0; id < 5; id++) backend.createRenderPipeline({ id, scene, material: { name: id === 3 ? 'terrain' : 'part' } } as never, null) })
    expect(order).toEqual([0, 1, 2, 3, 4])
    expect(batch.pendingCount).toBe(5)
    expect(submit.mock.calls.length).toBe(2)
    expect(await batch.ready()).toBe(true)
  })
})

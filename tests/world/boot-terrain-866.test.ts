import { afterEach, describe, expect, it, vi } from 'vitest'
import { settleBootTerrain, startBootTerrain, terrainKey } from '../../src/world/terrain/bootTerrain'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { WORKER_TIMEOUT_MS } from '../../src/world/terrain/terrainWorkerClient'

/**
 * The first world is asked of the terrain worker at boot (#866), the worst moment to judge a
 * worker: its script is still loading. A request that fails must cost that one request and
 * nothing after it. The bug these hold off: a phone on a slow link starts slower than before and
 * then generates every later world on the main thread, with the page frozen, for the whole visit,
 * or waits on a worker that will not answer every time it dives.
 */
class FakeWorker {
  static made: FakeWorker[] = []
  terminated = false
  posted: { key: string }[] = []
  private readonly listeners = new Map<string, Set<(event: Event) => void>>()
  constructor() { FakeWorker.made.push(this) }
  postMessage(message: unknown) { this.posted.push(message as { key: string }) }
  addEventListener(type: string, l: (event: Event) => void) { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(l) }
  removeEventListener(type: string, l: (event: Event) => void) { this.listeners.get(type)?.delete(l) }
  terminate() { this.terminated = true }
  /** The worker says something. */
  say(data: unknown) { for (const l of [...(this.listeners.get('message') ?? [])]) l({ data } as MessageEvent) }
  /** The worker's script failed to load or threw. */
  fail() { for (const l of [...(this.listeners.get('error') ?? [])]) l(new Event('error')) }
}

/** A terrain with only what prepare() uses: its worker and the worlds it has been given. */
function terrainWith(worker: unknown): { terrain: ProceduralTerrain; prepared: Map<string, unknown> } {
  const prepared = new Map<string, unknown>()
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype),
    { prepared, preparing: new Map(), worker, silentWorkers: 0, unansweredKey: null }) as ProceduralTerrain
  return { terrain, prepared }
}
const latest = () => FakeWorker.made[FakeWorker.made.length - 1]
/** Settings for a world whose trees need no worker of their own. */
const settings = () => ({ ...currentTerrainSettings(), alpineAscent: 0 })
const world = (key: string) => ({ key, data: { heights: new Float32Array(4) }, seam: 0, ms: 1 })

/** Boot a world whose worker says nothing within `timeoutMs`, and hand over what the terrain is given. */
async function bootThatTimesOut(seed: number, timeoutMs: number) {
  const boot = startBootTerrain(seed, timeoutMs)!
  const worker = FakeWorker.made[FakeWorker.made.length - 1]
  const settled = settleBootTerrain(boot)
  await vi.advanceTimersByTimeAsync(timeoutMs + 1)
  return { worker, ground: (await settled)! }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); FakeWorker.made.length = 0 })

function arrange() {
  vi.useFakeTimers()
  vi.stubGlobal('Worker', FakeWorker)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
}

describe('the first world from the terrain worker (#866)', () => {
  it('a boot that times out ends that worker, and the next world gets a fresh one and comes from it', async () => {
    arrange()
    const { worker, ground } = await bootThatTimesOut(7, 50)
    // The terrain generates this world itself. The abandoned job is ended, so it neither runs
    // beside that build nor stands in the queue ahead of the first dive.
    expect(ground.result).toBeNull()
    expect(worker.terminated).toBe(true)
    // "None yet", not "never": the terrain makes another worker when it next needs one.
    expect(ground.worker).toBeUndefined()
    const { terrain, prepared } = terrainWith(ground.worker)
    const next = terrain.prepare(11, settings())
    expect(FakeWorker.made).toHaveLength(2)
    const fresh = latest()
    expect(fresh).not.toBe(worker)
    fresh.say(world(fresh.posted[0].key))
    await next
    expect(prepared.has(terrainKey(11, settings()))).toBe(true)
    expect(fresh.terminated).toBe(false)
  })

  it('a worker silent at the first dive is replaced once: one wait per world, two silent workers at most', async () => {
    arrange()
    const first = new FakeWorker()
    const { terrain, prepared } = terrainWith(first)
    // Its script is still downloading at the tap: not a word for the whole allowance.
    const tap = terrain.prepare(11, settings())
    await vi.advanceTimersByTimeAsync(WORKER_TIMEOUT_MS + 1)
    await tap
    expect(first.terminated).toBe(true)
    // The dive reaches the rebuild and asks for the same world: no second wait, no new worker.
    await terrain.prepare(11, settings())
    expect(FakeWorker.made).toHaveLength(1)
    expect(prepared.size).toBe(0)
    // Another world tries a fresh worker. That one is silent too, and is not replaced.
    const again = terrain.prepare(12, settings())
    expect(FakeWorker.made).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(WORKER_TIMEOUT_MS + 1)
    await again
    expect(latest().terminated).toBe(true)
    expect(terrain.terrainWorker()).toBeNull()
    await terrain.prepare(13, settings())
    expect(FakeWorker.made).toHaveLength(2)
  })

  it('a fresh worker that answers clears the count: a later silent one is replaced again', async () => {
    arrange()
    const { terrain } = terrainWith(new FakeWorker())
    const tap = terrain.prepare(11, settings())
    await vi.advanceTimersByTimeAsync(WORKER_TIMEOUT_MS + 1)
    await tap
    const served = terrain.prepare(12, settings())
    latest().say(world(latest().posted[0].key))
    await served
    const quiet = terrain.prepare(13, settings())
    await vi.advanceTimersByTimeAsync(WORKER_TIMEOUT_MS + 1)
    await quiet
    // Not "never": the next world may try once more.
    terrain.prepare(14, settings())
    expect(FakeWorker.made).toHaveLength(3)
  })

  it('a request queued behind another job falls back, the busy worker survives, and the next world comes from it', async () => {
    arrange()
    const worker = new FakeWorker()
    const { terrain, prepared } = terrainWith(worker)
    // The worker reports another job's stages; it has not reached this request.
    const queued = terrain.prepare(11, settings())
    const third = WORKER_TIMEOUT_MS / 3
    await vi.advanceTimersByTimeAsync(third)
    worker.say({ key: 'another job', progress: 'shape' })
    await vi.advanceTimersByTimeAsync(third)
    worker.say({ key: 'another job', progress: 'rivers' })
    await vi.advanceTimersByTimeAsync(third + 1)
    await queued
    // That world is generated on the main thread; the worker was heard at work, so it is kept.
    expect(prepared.has(terrainKey(11, settings()))).toBe(false)
    expect(worker.terminated).toBe(false)
    expect(terrain.terrainWorker()).toBe(worker)
    const next = terrain.prepare(12, settings())
    worker.say(world(worker.posted[1].key))
    await next
    expect(prepared.has(terrainKey(12, settings()))).toBe(true)
    expect(FakeWorker.made).toHaveLength(1)
  })

  it('a worker that cannot run is given up at boot and never remade', async () => {
    arrange()
    const boot = startBootTerrain(7, 50)!
    const worker = FakeWorker.made[0]
    worker.fail()
    const ground = (await settleBootTerrain(boot))!
    expect(ground.result).toBeNull()
    expect(ground.worker).toBeNull()
    expect(worker.terminated).toBe(true)
    const { terrain } = terrainWith(ground.worker)
    await terrain.prepare(11, settings())
    expect(FakeWorker.made).toHaveLength(1)
  })

  it('asks for the ground only: no far chunks at a level the graphics level has not set yet', () => {
    arrange()
    startBootTerrain(7, 50)
    // Chunks built at the registry's default level would be thrown away on every device below it.
    expect(FakeWorker.made[0].posted[0]).not.toHaveProperty('rtinLevels')
  })
})

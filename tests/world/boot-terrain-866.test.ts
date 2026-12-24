import { afterEach, describe, expect, it, vi } from 'vitest'
import { settleBootTerrain, startBootTerrain, terrainKey } from '../../src/world/terrain/bootTerrain'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { WORKER_TIMEOUT_MS, requestTerrain } from '../../src/world/terrain/terrainWorkerClient'

/**
 * The first world is asked of the terrain worker at boot (#866), the worst moment to judge a
 * worker: its script is still loading. A boot request that fails must cost that one request and
 * nothing after it. The bug these hold off: a phone on a slow link starts slower than before and
 * then generates every later world on the main thread, with the page frozen, for the whole visit.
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
function terrainWith(worker: FakeWorker): { terrain: ProceduralTerrain; prepared: Map<string, unknown> } {
  const prepared = new Map<string, unknown>()
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), { prepared, preparing: new Map(), worker }) as ProceduralTerrain
  return { terrain, prepared }
}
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
  it('a boot that times out falls back alone: the worker is kept, never ended', async () => {
    arrange()
    const { worker, ground } = await bootThatTimesOut(7, 50)
    // The terrain generates this world itself, and is handed the same live worker for later ones.
    expect(ground.result).toBeNull()
    expect(ground.worker).toBe(worker)
    expect(worker.terminated).toBe(false)
  })

  it('after a boot timeout, a request queued behind the boot job falls back, the worker survives, and the next world comes from it', async () => {
    arrange()
    const { worker, ground } = await bootThatTimesOut(7, 50)
    const { terrain, prepared } = terrainWith(ground.worker as unknown as FakeWorker)
    const bootJob = worker.posted[0].key

    // The player picks another world while the worker, loaded at last, is still on the boot job.
    // It reports that job's stages; it has not reached this request, which hears nothing of its own.
    const queued = terrain.prepare(11, settings())
    expect(worker.posted).toHaveLength(2)
    const third = WORKER_TIMEOUT_MS / 3
    await vi.advanceTimersByTimeAsync(third)
    worker.say({ key: bootJob, progress: 'shape' })
    await vi.advanceTimersByTimeAsync(third)
    worker.say({ key: bootJob, progress: 'rivers' })
    await vi.advanceTimersByTimeAsync(third + 1)
    await queued
    // That world is generated on the main thread: the dive is not held on the queue.
    expect(prepared.has(terrainKey(11, settings()))).toBe(false)
    // The worker was heard at work throughout, so it is alive and is kept.
    expect(worker.terminated).toBe(false)
    expect(terrain.terrainWorker()).toBe(worker)

    // Its late answers, for the boot world and for the request that gave up, land on nobody.
    worker.say(world(bootJob))
    worker.say(world(worker.posted[1].key))
    expect(prepared.size).toBe(0)

    // The next world is asked of the same worker and comes from it.
    const next = terrain.prepare(12, settings())
    expect(worker.posted).toHaveLength(3)
    worker.say(world(worker.posted[2].key))
    await next
    expect(prepared.has(terrainKey(12, settings()))).toBe(true)
    expect(worker.terminated).toBe(false)
  })

  it('a worker that says nothing at all to a later request is still given up, so no dive waits on it twice', async () => {
    arrange()
    const { worker, ground } = await bootThatTimesOut(7, 50)
    const { terrain } = terrainWith(ground.worker as unknown as FakeWorker)
    const queued = terrain.prepare(11, settings())
    await vi.advanceTimersByTimeAsync(WORKER_TIMEOUT_MS + 1)
    await queued
    expect(worker.terminated).toBe(true)
    expect(terrain.terrainWorker()).toBeNull()
  })

  it('asks for the ground only: no far chunks at a level the graphics level has not set yet', () => {
    arrange()
    startBootTerrain(7, 50)
    // Chunks built at the registry's default level would be thrown away on every device below it.
    expect(FakeWorker.made[0].posted[0]).not.toHaveProperty('rtinLevels')
  })

  it('a worker that cannot run is given up at boot, as before', async () => {
    arrange()
    const boot = startBootTerrain(7, 50)!
    const worker = FakeWorker.made[0]
    worker.fail()
    const ground = (await settleBootTerrain(boot))!
    expect(ground.result).toBeNull()
    expect(ground.worker).toBeNull()
    expect(worker.terminated).toBe(true)
  })

  it('a late boot answer is not taken by a later request for the same world', async () => {
    arrange()
    const { worker, ground } = await bootThatTimesOut(7, 50)
    // The boot job goes over the wire under a key of its own: it carries no far chunks, which a
    // later request for the same world asks for.
    expect(worker.posted[0].key).not.toBe(ground.key)
    const later = requestTerrain(worker, ground.key, 7, settings(), 50)
    const late = world(worker.posted[0].key), own = world(ground.key)
    worker.say(late)
    worker.say(own)
    const result = await later
    expect('data' in result && result.data).toBe(own.data)
  })
})

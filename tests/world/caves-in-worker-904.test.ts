/**
 * A world's caves meshed in the terrain worker (#904). What a player would meet if this broke:
 *  - a cave that is not the one its hill was cut for, or one of the world they left in the lobby;
 *  - a hole in a hill, or an entry that never ends, because the worker died with caves outstanding.
 * The worker here is the real module, reached through structured clones with the real transfers.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { createWorld, initPhysics } from '../../src/core/physics'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { CAVES_SILENT_MS, WorkerCaves } from '../../src/world/terrain/caves/caveWorkerClient'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { type CavernVolume, buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { adoptRealHoleState } from '../../src/world/terrain/caves/realHoles'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { type TerrainResult, type TerrainWorkerLike, requestTerrain } from '../../src/world/terrain/terrainWorkerClient'

type Said = { key?: string; data?: unknown; caves?: number; world?: string; index?: number; volume?: unknown; over?: boolean }
class Listeners implements TerrainWorkerLike {
  private readonly on = new Map<string, Set<(event: Event) => void>>()
  addEventListener(type: string, l: (event: Event) => void) { (this.on.get(type) ?? this.on.set(type, new Set()).get(type)!).add(l) }
  removeEventListener(type: string, l: (event: Event) => void) { this.on.get(type)?.delete(l) }
  emit(type: string, event: Event) { for (const l of [...(this.on.get(type) ?? [])]) l(event) }
  postMessage(_message: unknown) {}
}
const scope = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage(_message: unknown, _transfer?: Transferable[]) {} }
/** The terrain worker, and everything it has said. */
class RealWorker extends Listeners {
  readonly said: Said[] = []
  constructor() {
    super()
    scope.postMessage = (message, transfer) => {
      const data = structuredClone(message, { transfer }) as Said
      setTimeout(() => { this.said.push(data); this.emit('message', { data } as MessageEvent) })
    }
  }
  override postMessage(message: unknown) { const data = structuredClone(message); setTimeout(() => scope.onmessage!({ data })) }
}

beforeAll(async () => {
  vi.stubGlobal('self', scope)
  await import('../../src/world/terrain/terrainWorker')
  vi.unstubAllGlobals()
  await initPhysics()
})

const settingsOf = (planet: string, seed: number) => {
  applyPlanet(planet, seed, { fresh: true, nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  return currentTerrainSettings()
}
/** Ask for a world as the page does, and take up its openings as the terrain does. */
async function ask(worker: TerrainWorkerLike, planet: string, seed: number): Promise<TerrainResult & { caves: WorkerCaves }> {
  const result = await requestTerrain(worker, `${planet} ${seed}`, seed, settingsOf(planet, seed), 60_000, undefined, true)
  if (!('data' in result) || !result.caves) throw new Error(`no world: ${JSON.stringify(result)}`)
  if (result.realHoles) adoptRealHoleState(result.data, result.realHoles)
  return result as TerrainResult & { caves: WorkerCaves }
}
const until = async (done: () => boolean) => { while (!done()) await new Promise(r => setTimeout(r, 5)) }
const bytes = (a: Float32Array | Uint32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)
function expectSame(got: CavernVolume, want: CavernVolume, what: string) {
  for (const part of ['ground', 'rock', 'collider'] as const) {
    const a = got[part] as unknown as Record<string, Float32Array>, b = want[part] as unknown as Record<string, Float32Array>
    expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort())
    for (const k of Object.keys(b)) expect(bytes(a[k]).equals(bytes(b[k])), `${what} ${part}.${k}`).toBe(true)
  }
}

function open(ground: TerrainResult, caves: WorkerCaves | null) {
  const scene = new THREE.Scene(), world = createWorld(9.81), look = createTerrainMaterial(), rock = createCaveRock(look)
  const caverns = new Caverns(scene, world, new HeightSampler(ground.data), new THREE.PerspectiveCamera(), look, rock, true, true, undefined, true)
  caverns.holdFarFlush = () => true
  caverns.fromWorker = caves
  caverns.rebuild()
  return { caverns, world, scene, close() { caverns.dispose(); rock.dispose(); look.dispose(); world.free() } }
}

describe('caves from the terrain worker', () => {
  it.each([['alpine', 4], ['archipelago', 751482]])('%s %i: the ground comes first, then every cave as the page would build it', async (planet, seed) => {
    const worker = new RealWorker(), { data, caves } = await ask(worker, planet, seed), all = data.caverns!
    expect(all.length).toBeGreaterThan(2)
    expect(worker.said.some(m => m.index !== undefined)).toBe(false)
    await until(() => worker.said.some(m => m.over))
    expect(worker.said.filter(m => m.volume).length).toBe(all.length)
    all.forEach((c, i) => {
      const got = caves.take(data, c)
      expect(got, `cave ${i}`).toBeDefined()
      expectSame(got!, buildCavernVolume(data, c, 2), `cave ${i}`)
    })
  }, 120_000)

  it('a world asked for next ends the caves of the one before, and neither gets the other\'s', async () => {
    const worker = new RealWorker()
    const first = await ask(worker, 'archipelago', 751482)
    const second = await ask(worker, 'alpine', 4)
    const ended = worker.said.findIndex(m => m.over), ground = worker.said.findIndex(m => m.key === 'alpine 4' && m.data)
    expect(ended).toBeGreaterThanOrEqual(0)
    expect(ended).toBeLessThan(ground)
    await until(() => worker.said.filter(m => m.over).length === 2)
    for (const m of worker.said.slice(ground + 1)) expect(m.world).toBe('alpine 4')
    for (const c of first.data.caverns!) expect(first.caves.expects(first.data, c)).toBe(false)
    for (const c of second.data.caverns!) {
      expect(first.caves.take(second.data, c)).toBeUndefined()
      expect(second.caves.take(first.data, first.data.caverns![0])).toBeUndefined()
      expect(second.caves.take(second.data, c)).toBeDefined()
    }
  }, 120_000)

  it('a world that has gone stops the work, and the worker lets go of its ground', async () => {
    const worker = new RealWorker(), { data, caves } = await ask(worker, 'archipelago', 751482)
    caves.close()
    await until(() => worker.said.some(m => m.over))
    const came = worker.said.length
    await new Promise(r => setTimeout(r, 100))
    expect(worker.said.length).toBe(came)
    expect(worker.said.filter(m => m.volume).length).toBeLessThan(data.caverns!.length)
    for (const c of data.caverns!) expect(caves.take(data, c)).toBeUndefined()
  }, 60_000)

  it('the entry takes them up as they come, and builds none itself', async () => {
    const worker = new RealWorker(), ground = await ask(worker, 'archipelago', 751482), count = ground.data.caverns!.length
    const take = vi.spyOn(ground.caves, 'take'), w = open(ground, ground.caves), page = open(ground, null)
    try {
      await w.caverns.warmCpuDuringBatch(async () => {})
      page.caverns.flushDeferredFar()
      expect(w.caverns.stats.count).toBe(count)
      expect(w.caverns.stats.far).toBe(page.caverns.stats.far)
      // The one nearest the start is wanted at once, before the worker can have sent it.
      expect(take.mock.results.filter(r => r.value === undefined).length).toBeLessThanOrEqual(1)
      expect(take).toHaveBeenCalledTimes(count)
    } finally { w.close(); page.close() }
  }, 60_000)

  it.each(['fails', 'goes quiet'])('a worker that %s leaves every cave to the page', async how => {
    const { data } = await ask(new RealWorker(), 'archipelago', 751482), mute = new Listeners(), w = open({ data, seam: 0, ms: 0 }, new WorkerCaves(mute, 1, data))
    try {
      const start = performance.now(), done = w.caverns.warmCpuDuringBatch(async () => {})
      if (how === 'fails') mute.emit('error', new Event('error'))
      await done
      expect(w.caverns.stats.count).toBe(data.caverns!.length)
      if (how === 'goes quiet') expect(performance.now() - start).toBeGreaterThan(CAVES_SILENT_MS * 0.9)
    } finally { w.close() }
  }, 60_000)

  it('neither a vehicle beside a cave nor the end of the cover waits for the worker', async () => {
    const { data } = await ask(new RealWorker(), 'archipelago', 751482), w = open({ data, seam: 0, ms: 0 }, new WorkerCaves(new Listeners(), 1, data))
    try {
      const far = (w.caverns as unknown as { pendingFar: { centreX: number; centreZ: number }[] }).pendingFar, cave = far[0]
      w.caverns.syncColliders(cave.centreX, cave.centreZ)
      expect(far.includes(cave)).toBe(false)
      expect(w.world.colliders.len()).toBeGreaterThan(0)
      expect(w.caverns.stats.count).toBeLessThan(data.caverns!.length)
      w.caverns.flushDeferredFar()
      expect(w.caverns.stats.count).toBe(data.caverns!.length)
    } finally { w.close() }
  }, 60_000)
})

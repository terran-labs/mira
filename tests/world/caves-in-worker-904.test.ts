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
import { type CavernVolume, buildCavernVolume, nearVoxel } from '../../src/world/terrain/caves/cavernVolume'
import { adoptRealHoleState, realHoleState } from '../../src/world/terrain/caves/realHoles'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { changedGround } from '../../src/world/terrain/groundTiles'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { adoptFireArrival, fireFootprints, fireLaid } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { chimePlan } from '../../src/world/chime/sites'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { type TerrainResult, type TerrainWorkerLike, requestTerrain } from '../../src/world/terrain/terrainWorkerClient'

type Said = { key?: string; data?: unknown; caves?: number; world?: string; index?: number; voxel?: number; volume?: unknown; over?: boolean }
class Listeners implements TerrainWorkerLike {
  private readonly on = new Map<string, Set<(event: Event) => void>>()
  addEventListener(type: string, l: (event: Event) => void) { (this.on.get(type) ?? this.on.set(type, new Set()).get(type)!).add(l) }
  removeEventListener(type: string, l: (event: Event) => void) { this.on.get(type)?.delete(l) }
  emit(type: string, event: Event) { for (const l of [...(this.on.get(type) ?? [])]) l(event) }
  readonly asked: { kind?: string; index?: number }[] = []
  postMessage(message: unknown) { this.asked.push(message as { kind?: string }) }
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
  override postMessage(message: unknown) { super.postMessage(message); const data = structuredClone(message); setTimeout(() => scope.onmessage!({ data })) }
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
  const sampler = new HeightSampler(ground.data)
  const caverns = new Caverns(scene, world, sampler, new THREE.PerspectiveCamera(), look, rock, true, true, undefined, true)
  caverns.holdFarFlush = () => true
  caverns.fromWorker = caves
  caverns.rebuild()
  return { caverns, sampler, world, scene, close() { caverns.dispose(); rock.dispose(); look.dispose(); world.free() } }
}

describe('caves from the terrain worker', () => {
  it('keeps the same trunks and court beside the cut openings on a Fire dive and a direct visit', async () => {
    const seed = 982014, settings = settingsOf('volcanic', seed)
    const result = await requestTerrain(new RealWorker(), 'dive', seed, settings, 60_000, undefined, false, {}, true)
    if (!('data' in result) || !result.fireArrival) throw new Error('missing Fire placement')
    const { data, fireArrival, realHoles } = result
    const direct = structuredClone(data)
    if (realHoles) {
      adoptRealHoleState(data, realHoles)
      adoptRealHoleState(direct, structuredClone(realHoles))
    }
    adoptFireArrival(data, fireArrival)
    const sites = fireLaid(new HeightSampler(data), { grottos: [] })
    expect(sites).toBe(fireArrival.sites)
    expect(fireFootprints(data, sites)).toBe(fireArrival.footprints)
    expect(fireArrival.footprints).toEqual(sites.map(fireFootprint))
    expect(fireFootprints(data, sites.slice(1))).toEqual(sites.slice(1).map(fireFootprint))
    expect(sites.length).toBeGreaterThan(0)
    expect(sites).toEqual(fireLaid(new HeightSampler(direct), { grottos: [] }))
    expect(chimePlan(data)).toEqual(chimePlan(direct))
  })

  it('a reload keeps the cut mouth and collision of the page, then releases the old ground', async () => {
    const worker = new RealWorker()
    const { data, caves } = await ask(worker, 'alpine', 4)
    caves.close()
    const i = realHoleState(data)!.skins.keys().next().value!
    const cave = data.caverns![i]
    const first = WorkerCaves.forGround(worker, data)!
    first.wantFull(data, cave, null)
    first.close()
    const reload = WorkerCaves.forGround(worker, data)!
    expect(data.caverns!.some(c => reload.expects(data, c))).toBe(false)
    reload.wantFull(data, cave, null)
    await until(() => reload.hasFull(data, cave))
    const id = worker.said.find(m => m.voxel === 1)!.caves
    expect(worker.said.some(m => m.caves === id && m.voxel === 2)).toBe(false)
    expect(first.takeFull(data, cave)).toBeUndefined()
    expectSame(reload.takeFull(data, cave)!, buildCavernVolume(data, cave, nearVoxel(cave)), 'reload')
    reload.close()
  }, 60_000)

  it('a failed handoff leaves the page free to make the cave', async () => {
    const { data, caves } = await ask(new RealWorker(), 'alpine', 4)
    caves.close()
    const worker = new Listeners()
    worker.postMessage = () => { throw new Error('unavailable') }
    expect(WorkerCaves.forGround(worker, data)).toBeNull()
  }, 60_000)

  it.each([['alpine', 4], ['archipelago', 751482]])('%s %i: the ground comes first, then every cave as the page would build it', async (planet, seed) => {
    const worker = new RealWorker(), { data, caves } = await ask(worker, planet, seed), all = data.caverns!
    expect(all.length).toBeGreaterThan(2)
    expect(worker.said.some(m => m.index !== undefined)).toBe(false)
    await until(() => worker.said.filter(m => m.volume).length === all.length)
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
    await until(() => worker.said.slice(ground).filter(m => m.volume).length === second.data.caverns!.length)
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
    // Words about the world before this one may have come already.
    const closed = worker.said.length
    caves.close()
    await until(() => worker.said.slice(closed).some(m => m.over))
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

/** What a cave under way looks like from inside. */
type Inside = { entries: { placement: unknown; near: unknown }[]; pendingBuild: { stepper: unknown } | null }
const fullAsks = (w: Listeners) => w.asked.filter(m => m.kind === 'caveFull').map(m => m.index)

describe('a cave at full detail from the terrain worker', () => {
  it.each([['alpine', 4], ['archipelago', 751482]])('%s %i: the same as the page would build', async (planet, seed) => {
    const worker = new RealWorker(), { data, caves } = await ask(worker, planet, seed)
    const some = [...data.caverns!].sort((a, b) => b.clearRadius - a.clearRadius).slice(0, 2)
    caves.wantFull(data, some[0], some[1])
    await until(() => worker.said.filter(m => m.volume && m.voxel === 1).length === 2)
    // Ahead of the far level of the caves nobody is near.
    expect(worker.said.filter(m => m.volume).findIndex(m => m.voxel === 1)).toBeLessThan(data.caverns!.length)
    for (const c of some) expectSame(caves.takeFull(data, c)!, buildCavernVolume(data, c, 1), `cave ${data.caverns!.indexOf(c)}`)
  }, 120_000)

  async function near(worker: Listeners | null) {
    const real = new RealWorker(), ground = await ask(real, 'archipelago', 751482), { data } = ground
    const caves = worker ? new WorkerCaves(worker, 1, data) : ground.caves, w = open({ data, seam: 0, ms: 0 }, caves)
    w.caverns.flushDeferredFar()
    // A cave and a way up to it on which no other is ever nearer: the nearest is asked for first.
    const wrapped = (d: number) => d - data.size * Math.round(d / data.size)
    const from = (o: { centreX: number; centreZ: number }, x: number, z: number) => Math.hypot(wrapped(o.centreX - x), wrapped(o.centreZ - z))
    let way: { cave: NonNullable<typeof data.caverns>[number]; dx: number; dz: number } | undefined
    for (const c of data.caverns!) for (let k = 0; k < 16 && !way; k++) {
      const dx = Math.cos(k * Math.PI / 8), dz = Math.sin(k * Math.PI / 8), r = c.clearRadius + 520, x = c.centreX + dx * r, z = c.centreZ + dz * r
      if (data.caverns!.every(o => o === c || from(o, x, z) > r + 1)) way = { cave: c, dx, dz }
    }
    const { cave, dx, dz } = way!, index = data.caverns!.indexOf(cave)
    const inside = w.caverns as unknown as Inside, entry = inside.entries.find(e => e.placement === cave)!
    return { real, data, cave, index, inside, entry, w, at(margin: number) { const r = cave.clearRadius + margin; w.caverns.syncColliders(cave.centreX + dx * r, cave.centreZ + dz * r) } }
  }

  it('is asked for well before the page takes it up, once, and the page works none of it out', async () => {
    const t = await near(null)
    try {
      t.at(490)
      await until(() => fullAsks(t.real).includes(t.index))
      expect(t.inside.pendingBuild).toBeNull()
      let own = false
      for (let i = 0; i < 20_000 && !t.entry.near; i++) {
        t.at(270)
        own ||= !!t.inside.pendingBuild?.stepper
        await new Promise(r => setTimeout(r, 1))
      }
      expect(t.entry.near).not.toBeNull()
      expect(own).toBe(false)
      for (let i = 0; i < 5; i++) t.at(262 - i * 7)
      expect(fullAsks(t.real).filter(i => i === t.index)).toHaveLength(1)
    } finally { t.w.close() }
  }, 120_000)

  it('is asked for before a nearer cave that is only beside the way', async () => {
    const real = new RealWorker(), { data, caves } = await ask(real, 'alpine', 349433), w = open({ data, seam: 0, ms: 0 }, caves)
    try {
      w.caverns.flushDeferredFar()
      const wrapped = (d: number) => d - data.size * Math.round(d / data.size)
      // Coming at a cave from 490 m out, with another one nearer by at least 50 m and off the line.
      let way: { cave: NonNullable<typeof data.caverns>[number]; x: number; z: number } | undefined
      for (const cave of data.caverns!) for (let k = 0; k < 64 && !way; k++) {
        const x = Math.cos(k * Math.PI / 32), z = Math.sin(k * Math.PI / 32), r = cave.clearRadius + 480
        const others = data.caverns!.filter(o => o !== cave).map(o => {
          const ox = wrapped(o.centreX - cave.centreX - x * r), oz = wrapped(o.centreZ - cave.centreZ - z * r), along = -ox * x - oz * z
          return { far: Math.hypot(ox, oz), on: along > 0 && Math.hypot(ox + along * x, oz + along * z) < o.clearRadius + 20, r: o.clearRadius }
        })
        // None close enough to be taken up already.
        if (others.some(o => o.far < r - 50) && others.every(o => !o.on && o.far > o.r + 300)) way = { cave, x, z }
      }
      expect(way).toBeDefined()
      const { cave, x, z } = way!, at = (out: number) => w.caverns.syncColliders(cave.centreX + x * (cave.clearRadius + out), cave.centreZ + z * (cave.clearRadius + out))
      at(490); at(480)
      expect(fullAsks(real)).toContain(data.caverns!.indexOf(cave))
    } finally { w.close() }
  }, 120_000)

  it('is built on the page when the worker dies on the way, and at once for a vehicle already inside', async () => {
    const mute = new Listeners(), t = await near(mute)
    try {
      // The coarse surface may have the first turns (#1130).
      for (let i = 0; i < 500 && !t.inside.pendingBuild; i++) t.at(270)
      expect(t.inside.pendingBuild).not.toBeNull()
      expect(t.inside.pendingBuild!.stepper).toBeNull()
      mute.emit('error', new Event('error'))
      for (let i = 0; i < 20_000 && !t.entry.near; i++) t.at(270)
      expect(t.entry.near).not.toBeNull()
    } finally { t.w.close() }
    const u = await near(new Listeners())
    try {
      u.at(270); u.at(270)
      u.w.caverns.syncColliders(u.cave.centreX, u.cave.centreZ)
      expect(u.entry.near).not.toBeNull()
    } finally { u.w.close() }
  }, 120_000)

  it('asks for the retained cave at its new worker index on a second approach after a distant stroke', async () => {
    const t = await near(null)
    const { caverns, sampler } = t.w
    try {
      t.at(490)
      expect(fullAsks(t.real)).toContain(t.index)
      t.at(520)
      caverns.update(1 / 60)
      caverns.fromWorker!.close()

      // Raise a sample in the opposite half of the world. The new worker sends fresh
      // objects and may list this cave in a different slot.
      const { size, resolution, cell, heights } = t.data
      const slot = (v: number) => Math.floor((v + size) / cell) % resolution
      const caves = structuredClone(t.data.caverns!)
      const [next] = caves.splice(t.index, 1)
      const index = t.index === 0 ? caves.length : 0
      caves.splice(index, 0, next)
      expect(index).not.toBe(t.index)
      const edited = { ...t.data, heights: heights.slice(), caverns: caves }
      edited.heights[slot(t.cave.centreZ) * resolution + slot(t.cave.centreX)] += 1
      const stroke = changedGround(t.data, edited)!
      expect(stroke.empty).toBe(false)
      const port = new Listeners()
      sampler.data = edited
      caverns.fromWorker = new WorkerCaves(port, 2, edited)
      caverns.rebuild(stroke)
      expect(t.inside.entries.includes(t.entry)).toBe(true)
      caverns.fromWorker.wantFull(t.data, t.cave, null)
      expect(fullAsks(port)).toEqual([])
      t.at(490)
      expect(fullAsks(port)).toEqual([index])
      expect(caverns.fromWorker.expectsFull(edited, next)).toBe(true)
    } finally { caverns.fromWorker?.close(); t.w.close() }
  }, 60_000)

  it('is let go when the vehicle turns away', async () => {
    const t = await near(null)
    try {
      t.at(490)
      await until(() => t.real.said.some(m => m.voxel === 1 && m.index === t.index && m.volume))
      const caves = t.w.caverns.fromWorker!
      expect(caves.expectsFull(t.data, t.cave)).toBe(true)
      t.at(520)
      expect(caves.expectsFull(t.data, t.cave)).toBe(false)
    } finally { t.w.close() }
  }, 60_000)
})

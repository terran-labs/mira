import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params, worldGravity, worldSeed } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { startupTiming } from '../../src/core/diagnostics'
import { freshLanding } from '../../src/core/entryWorld'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import type { SliceStep } from '../../src/core/sliced'
import { canonicalNameSeed, canonicalSeed } from '../../src/core/publicWorlds'
import { applyPlanet, currentPlanet } from '../../src/world/planets'
import { createTerrain, terrainSteps } from '../../src/world'
import { finishRift } from '../../src/world/riftTraffic/plan'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { riftPlanningSea } from '../../src/world/terrain/terrainWorkerClient'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { terrainKey, type BootGround } from '../../src/world/terrain/bootTerrain'
import { CaveGlowWorms } from '../../src/world/terrain/caves/glowWorms/CaveGlowWorms'
import { FirstWorld } from '../../src/world/terrain/firstWorld'
import { sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, TERRAIN_PARAM_IDS } from '../../src/world/terrain/settings'
import { LONG_SWEEPS, sweepName } from '../longSweeps'
import { sharedTerrain } from './sharedTerrain'

/**
 * The first world is built in pieces behind a lobby that can already be used (#866). What a player
 * would meet if this broke: a tap on Tropic that lands on Alpine's ground, a reload that forgets
 * the world it was on, a lobby that waits for ever on a dead worker, or a world that differs from
 * the one everybody else in the room stands on.
 */
class FakeWorker {
  static made: FakeWorker[] = []
  terminated = false
  posted: { key: string; seed: number }[] = []
  private readonly listeners = new Map<string, Set<(event: Event) => void>>()
  constructor() { FakeWorker.made.push(this) }
  postMessage(message: unknown) { this.posted.push(message as { key: string; seed: number }) }
  addEventListener(type: string, l: (event: Event) => void) { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(l) }
  removeEventListener(type: string, l: (event: Event) => void) { this.listeners.get(type)?.delete(l) }
  terminate() { this.terminated = true }
  say(data: unknown) { for (const l of [...(this.listeners.get('message') ?? [])]) l({ data } as MessageEvent) }
  fail() { for (const l of [...(this.listeners.get('error') ?? [])]) l(new Event('error')) }
  /** Answer the last request; the ground says which seed it was made for. */
  answer() {
    const { key, seed } = this.posted[this.posted.length - 1]
    this.say({ key, data: { madeFor: seed }, seam: 0, ms: 1 })
  }
}
const latest = () => FakeWorker.made[FakeWorker.made.length - 1]
const tap = (id: string) => () => { applyPlanet(id, canonicalSeed(id), { nameSeed: canonicalNameSeed(id), source: 'preset' }) }

interface Made { planet: string; seed: number; groundFor?: number; worker?: Worker | null }
/** Stands in for the terrain: ten steps, and a record of every world begun, finished and taken back. */
function builder() {
  const log = { begun: [] as Made[], dropped: [] as Made[] }
  const steps = function* (_game: Game, seed: number, ground?: BootGround): Generator<SliceStep, Made> {
    const made: Made = { planet: currentPlanet().id, seed, groundFor: (ground?.result?.data as { madeFor?: number } | undefined)?.madeFor, worker: ground?.worker }
    log.begun.push(made)
    let whole = false
    try {
      for (let i = 0; i < 10; i++) { const until = performance.now() + 11; while (performance.now() < until); yield }
      whole = true
      return made
    } finally { if (!whole) log.dropped.push(made) }
  }
  return { log, steps }
}
const soon = () => new Promise(resolve => setTimeout(resolve, 25))

afterEach(() => {
  vi.unstubAllGlobals(); vi.restoreAllMocks(); FakeWorker.made.length = 0
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

describe('an entry before the first world is ready', () => {
  function open(planet = 'volcanic', seed = 4711, fetchGround?: () => void) {
    vi.stubGlobal('Worker', FakeWorker)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyPlanet(planet, seed, { nameSeed: 9, source: 'preset' })
    return new FirstWorld(false, fetchGround)
  }

  it.each(['before', 'after'])('records ground delivered %s the build asked for it', async order => {
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => ++clock)
    const first = open()
    if (order === 'before') {
      latest().answer()
      await soon()
    }
    const world = first.build({} as Game, builder().steps)
    if (order === 'after') latest().answer()
    await world
    const { initialTerrainWaitStartMs: start, initialTerrainReadyMs: ready } = startupTiming
    if (order === 'before') expect(ready).toBeLessThan(start!)
    else expect(ready).toBeGreaterThan(start!)
  })

  it('a tap on another world is entered on that world, built once', async () => {
    const first = open(), { log, steps } = builder()
    const world = first.build({} as Game, steps)
    first.choose(tap('archipelago'))
    latest().answer()
    expect(await world).toMatchObject({ planet: 'archipelago', seed: canonicalSeed('archipelago'), groundFor: canonicalSeed('archipelago') })
    expect(log.begun).toHaveLength(1)
  })

  it('the dropped world\'s ground cannot land in the tapped one, however late it arrives', async () => {
    const first = open(), { log, steps } = builder()
    const old = latest()
    const world = first.build({} as Game, steps)
    first.choose(tap('archipelago'))
    expect(old.terminated).toBe(true)
    // Its answer was already on the way when the worker was ended.
    old.answer()
    await soon()
    expect(log.begun).toHaveLength(0)
    latest().answer()
    expect(await world).toMatchObject({ planet: 'archipelago', groundFor: canonicalSeed('archipelago') })
  })

  it('posts the selected Fire before another frame and releases a preview waiting on a module', async () => {
    const first = open('ice'), worker = latest(), seed = canonicalSeed('volcanic')
    const dropped = vi.fn(), stale = vi.fn()
    let pause!: () => void
    const paused = new Promise<void>(resolve => { pause = resolve })
    const world = first.build({} as Game, function* (_, building, ground) {
      if (building === seed) return ground?.result?.data
      try {
        pause()
        yield new Promise<void>(() => {})
        stale()
      } finally { dropped() }
    })
    worker.answer()
    await paused
    first.choose(tap('volcanic'))
    expect(worker.posted.at(-1)).toMatchObject({ seed, flight: true })
    worker.answer()
    expect(await world).toMatchObject({ madeFor: seed })
    expect(dropped).toHaveBeenCalledOnce()
    expect(stale).not.toHaveBeenCalled()
  })

  it('a tap while the world is going up takes it down first, and keeps the idle worker', async () => {
    const first = open(), { log, steps } = builder()
    const world = first.build({} as Game, steps)
    latest().answer()
    await vi.waitFor(() => expect(log.begun).toHaveLength(1))
    first.choose(tap('archipelago'))
    await vi.waitFor(() => expect(log.dropped).toHaveLength(1))
    expect(FakeWorker.made).toHaveLength(1)
    latest().answer()
    expect(await world).toMatchObject({ planet: 'archipelago', groundFor: canonicalSeed('archipelago') })
    expect(log.dropped).toMatchObject([{ planet: 'volcanic', seed: 4711 }])
  })

  it('a player who changes their mind lands in the last world, and can go back to the first', async () => {
    const first = open(), { steps } = builder()
    const world = first.build({} as Game, steps)
    const opened = params.snapshot('world')
    first.choose(tap('alpine'))
    first.choose(tap('archipelago'))
    first.choose(() => {})
    expect(params.snapshot('world')).toEqual(opened)
    latest().answer()
    expect(await world).toMatchObject({ planet: 'volcanic', seed: 4711, groundFor: 4711 })
  })

  it('a reload into a saved world builds that world, and entering it does not start again', async () => {
    const first = open('archipelago', 31337), { log, steps } = builder()
    const world = first.build({} as Game, steps)
    first.choose(() => {})
    latest().answer()
    expect(await world).toMatchObject({ planet: 'archipelago', seed: 31337, groundFor: 31337 })
    expect(log.begun).toHaveLength(1)
    expect(FakeWorker.made).toHaveLength(1)
  })

  it('fetches the ground photographs of the tapped world from the tap on, and none for a world only on show (#926)', async () => {
    const asked: string[] = []
    const first = open('volcanic', 4711, () => { asked.push(currentPlanet().id) }), { log, steps } = builder()
    const world = first.build({} as Game, steps)
    latest().answer()
    await vi.waitFor(() => expect(log.begun).toHaveLength(1))
    expect(asked).toEqual([])
    first.choose(tap('archipelago'))
    expect(asked).toEqual(['archipelago'])
    latest().answer()
    await world
    expect(asked).toEqual(['archipelago'])
  })

  it('asks again once the device has said how many textures it gives, for a tap or a reload that came before (#926)', async () => {
    const asked: string[] = []
    const first = open('volcanic', 4711, () => { asked.push(currentPlanet().id) }), { steps } = builder()
    first.hurry()
    expect(asked).toEqual([])
    const world = first.build({} as Game, steps)
    expect(asked).toEqual(['volcanic'])
    latest().answer()
    await world
  })

  it('keeps the same terrain request and terrain IDs when gravity changes', async () => {
    const first = open('alpine'), worker = latest(), ids = new Set(TERRAIN_PARAM_IDS)
    params.set(worldGravity.def.id, 3.72)
    const world = first.build({} as Game, builder().steps)
    latest().answer()
    expect((await world).worker).toBe(worker)
    expect(worker.posted).toHaveLength(1)
    expect(TERRAIN_PARAM_IDS).toEqual(ids)
    expect(TERRAIN_PARAM_IDS.has(worldGravity.def.id)).toBe(false)
  })

  it('a world setting changed in the lobby is in the world that opens', async () => {
    const first = open(), { steps } = builder()
    const world = first.build({} as Game, steps)
    params.set(worldSeed.def.id, 555)
    await vi.waitFor(() => expect(latest().posted[0].seed).toBe(555))
    latest().answer()
    expect(await world).toMatchObject({ seed: 555, groundFor: 555 })
  })

  it('a setting changed just as the ground arrives is asked of the worker, not generated in the lobby', async () => {
    const first = open(), { log, steps } = builder()
    const world = first.build({} as Game, steps)
    params.set(worldSeed.def.id, 555)
    latest().answer()
    await vi.waitFor(() => expect(latest().posted.map(p => p.seed)).toEqual([4711, 555]))
    latest().answer()
    expect(await world).toMatchObject({ seed: 555, groundFor: 555 })
    expect(log.begun).toHaveLength(1)
  })

  it.each([['fails', (w: FakeWorker) => w.fail()], ['never says a word', () => {}]])('a worker that %s still gives a world', async (_how, act) => {
    const first = open(), { steps } = builder()
    const world = first.build({} as Game, steps)
    act(latest())
    expect(await world).toMatchObject({ planet: 'volcanic', seed: 4711, groundFor: undefined })
    expect(startupTiming.initialTerrainReadyMs).toBeUndefined()
    expect(startupTiming.initialTerrainWaitStartMs).toBeUndefined()
  })

  it.each([
    ['ares', 'seed=5&autoplay=1', false, true],
    ['ares', 'autoplay=1', true, false],
    ['ares', 'meet=cyber&seed=5&autoplay=1', false, false],
    ['ares', 'room=crew&autoplay=1', false, false],
    ['ares', 'world=ares.5&autoplay=1', false, false],
    ['archipelago', 'seed=5&autoplay=1', false, false],
  ] as const)('builds the same roads on %s with %s and saved pose %s regardless of the arrival', async (planet, link, saved, canyon) => {
    vi.stubGlobal('Worker', FakeWorker)
    applyPlanet(planet, 5, { nameSeed: 9, source: 'preset' })
    const query = new URLSearchParams(link)
    expect(planet === 'ares' && !query.has('meet') && freshLanding(query, saved)).toBe(canyon)
    const first = new FirstWorld(true)
    const world = first.build({} as Game, builder().steps)
    if (planet === 'ares') {
      expect(latest()?.posted[0]).toMatchObject({ seed: 5, arrivalSea: expect.any(Number) })
      latest().answer()
    } else expect(FakeWorker.made).toHaveLength(0)
    expect((await world).groundFor).toBe(planet === 'ares' ? 5 : undefined)
  })

  it('a page that starts play by itself makes the world it is set to, and leaves the worker to later ones', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    applyPlanet('archipelago', 31337, { nameSeed: 9, source: 'preset' })
    const first = new FirstWorld(true), { log, steps } = builder()
    params.set(worldSeed.def.id, 555)
    // The loading veil waits for this: free from the first step on, which makes the ground, and not before.
    let free = false
    void first.standstill?.then(() => { free = true })
    await soon()
    expect(free).toBe(false)
    const world = first.build({} as Game, steps)
    await first.standstill
    expect(log.begun).toHaveLength(1)
    expect(await world).toEqual({ planet: 'archipelago', seed: 555, groundFor: undefined, worker: undefined })
    expect(log.begun).toHaveLength(1)
    expect(FakeWorker.made).toHaveLength(0)
  })

  it('no worker at all still gives a world, and a tap still chooses it', async () => {
    const first = (vi.stubGlobal('Worker', undefined), applyPlanet('volcanic', 4711, { source: 'preset' }), new FirstWorld())
    const { steps } = builder()
    const world = first.build({} as Game, steps)
    first.choose(tap('archipelago'))
    expect(await world).toMatchObject({ planet: 'archipelago', groundFor: undefined })
  })
})

describe('the world built in pieces', () => {
  beforeAll(initPhysics)

  function stage() {
    const systems: System[] = []
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 20000)
    const game = {
      scene: new THREE.Scene(), camera, world: createWorld(9.81), canvas: {}, input: { state: emptyInput() },
      renderer: { toneMappingExposure: 1, backend: {} },
      time: 0, tick: 0, coveredIdle: false, worldDrawDue: () => false,
      add<S extends System>(s: S) { systems.push(s); return s },
      remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
    } as unknown as Game
    return { game, systems }
  }
  it('keeps the Rift landing and the colony when the first terrain worker fails', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    applyPlanet('ares', 102488, { nameSeed: canonicalNameSeed('ares'), source: 'preset', fresh: true })
    const first = new FirstWorld(true)
    latest().fail()
    vi.stubGlobal('Worker', undefined)
    const { game } = stage()
    const terrain = await first.build(game, ProceduralTerrain.build)
    try {
      const { riftLanding, riftTraffic } = terrain.data.timings
      console.log('Rift fallback planning (ms)', { landing: riftLanding, roadsAndTown: riftTraffic, total: riftLanding + riftTraffic })
      // Compare the sliced fallback with the worker's completed plan, including
      // the approach chosen for the current town and the full row of vehicles.
      const normal = structuredClone(sharedTerrain(102488, currentTerrainSettings()))
      sealSeam(normal)
      applyRealHoleOpenings(normal)
      finishRift(normal, riftPlanningSea())
      expect(normal.riftStart).toBeDefined()
      expect(normal.riftTraffic).toBeDefined()
      expect(terrain.data.riftStart).toEqual(normal.riftStart)
      expect(terrain.data.riftTraffic?.town).toEqual(normal.riftTraffic!.town)
      expect(terrain.data.riftTraffic?.port).toEqual(normal.riftTraffic!.port)
    } finally {
      terrain.dispose()
      game.world.free()
    }
  }, 30_000)

  const digest = (values: ArrayLike<number>) => {
    const bits = values instanceof Float32Array ? new Uint32Array(values.buffer, values.byteOffset, values.length) : values
    let h = 2166136261
    for (let i = 0; i < bits.length; i++) h = Math.imul(h ^ bits[i], 16777619)
    return `${values.length}:${h >>> 0}`
  }
  /** Everything drawn and everything solid, in order. */
  function contents({ game, systems }: ReturnType<typeof stage>) {
    const drawn: string[] = [], solid: string[] = []
    game.scene.updateMatrixWorld(true)
    game.scene.traverse(o => {
      const parts: (string | number | boolean)[] = [o.type, o.name, o.visible, digest(Float32Array.from(o.matrixWorld.elements))]
      const mesh = o as THREE.InstancedMesh
      if (mesh.isInstancedMesh) parts.push(mesh.count, digest(mesh.instanceMatrix.array))
      if (mesh.isMesh) {
        for (const [name, a] of Object.entries(mesh.geometry.attributes)) parts.push(name, digest((a as THREE.BufferAttribute).array))
        if (mesh.geometry.index) parts.push(digest(mesh.geometry.index.array))
      }
      drawn.push(parts.join(' '))
    })
    game.world.forEachCollider(c => {
      const p = c.translation(), q = c.rotation()
      solid.push([c.shapeType(), p.x, p.y, p.z, q.x, q.y, q.z, q.w].join(' '))
    })
    return { drawn, solid, systems: systems.map(s => s.constructor.name) }
  }

  const cleanup = ({ game, systems }: ReturnType<typeof stage>) => {
    for (const s of [...systems]) s.dispose?.()
    systems.length = 0
    game.world.free()
  }
  const bootOf = (seed: number): BootGround => {
    const settings = currentTerrainSettings()
    const data = structuredClone(sharedTerrain(seed, settings))
    const seam = sealSeam(data)
    return { key: terrainKey(seed, settings), worker: null, result: { data, seam, ms: 0 } }
  }

  // Volcanic, alpine, ice and swamp cover every unique mid-build drop system (early, caverns,
  // outcroppings, goats, residents, herd, gardeners, late). The remaining three biomes run in
  // `npm run test:sweeps` (#1570).
  const CORE_PLANETS = new Set(['volcanic', 'alpine', 'ice', 'swamp'])
  for (const id of ['volcanic', 'alpine', 'archipelago', 'ice', 'swamp', 'badlands', 'desert']) {
    const inSweep = !CORE_PLANETS.has(id)
    it.runIf(LONG_SWEEPS || !inSweep)(sweepName(inSweep, `${id}: is the world built at once, and leaves nothing when it is dropped`), () => {
      // Animals stand where the room clock puts them.
      vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 24, 20))
      // The caverns are cut by the clock: a clock that moves by one at each look cuts them the same way on every machine and every time.
      let looks = 0
      vi.spyOn(performance, 'now').mockImplementation(() => ++looks)
      applyPlanet(id, canonicalSeed(id), { nameSeed: canonicalNameSeed(id), source: 'preset', fresh: id === 'alpine' })
      params.set('world.spaceBases', 2)
      const useBoot = id !== 'volcanic'
      const whole = stage()
      const pieces = stage()
      let wholeTerrain: { dispose?(): void } | undefined
      let piecesTerrain: { dispose?(): void } | undefined
      try {
        wholeTerrain = useBoot ? new ProceduralTerrain(whole.game, worldSeed.value, bootOf(worldSeed.value)) : createTerrain(whole.game, worldSeed.value)
        const expected = contents(whole)

        const job = terrainSteps(pieces.game, worldSeed.value, useBoot ? bootOf(worldSeed.value) : undefined)
        // The last system finished before each step.
        const after: string[] = []
        const flock = (at: ReturnType<typeof stage>) => at.game.scene.children.find(o => o.name === 'Mountain goats')
        /** One goat of the band is made, and the others are not. */
        let goats = 0
        for (;;) {
          const step = job.next()
          if (step.done) { piecesTerrain = step.value; break }
          after.push(pieces.systems[pieces.systems.length - 1]?.constructor.name ?? '')
          if (!goats && flock(pieces)) goats = after.length
        }
        const count = after.length
        expect(count).toBeGreaterThan(30)
        const got = contents(pieces)
        expect(got.systems).toEqual(expected.systems)
        expect(got.solid).toEqual(expected.solid)
        expect(got.drawn).toEqual(expected.drawn)

        // A tap can take the world down at any piece: early and late, and halfway through a system that
        // is not yet the game's, with some of its meshes and colliders made (the caverns, the outcroppings, an ice world's Yetis and bears, the marsh's gardeners after its herd).
        const halfway = (previous: string) => {
          const first = after.indexOf(previous), last = after.lastIndexOf(previous)
          expect(last - first, `steps after ${previous}`).toBeGreaterThan(1)
          return Math.ceil((first + last) / 2) + 1
        }
        const drops: Record<string, number> = {
          ...(id === 'volcanic' || LONG_SWEEPS ? { early: Math.ceil(count * 0.15), caverns: halfway('NaturalArches') } : {}),
          ...(id === 'alpine' ? { outcroppings: halfway('MoonMarker'), goats } : {}),
          ...(id === 'ice' ? { residents: halfway('GlacialFlora') } : {}),
          ...(id === 'volcanic' || id === 'swamp' || id === 'badlands' ? { herd: count - 4 } : id === 'desert' ? { herd: count - 2 } : {}),
          ...(id === 'swamp' ? { gardeners: count - 1 } : {}),
          ...(id === 'alpine' || id === 'archipelago' || id === 'swamp' ? { glowworms: after.indexOf('CaveGlowWorms') + 1 } : {}),
          late: Math.ceil(count * 0.9),
        }
        for (const [at, steps] of Object.entries(drops)) {
          const partial = stage()
          try {
            const dropped = terrainSteps(partial.game, worldSeed.value, bootOf(worldSeed.value))
            for (let i = 0; i < steps; i++) dropped.next()
            if (at === 'caverns') expect(partial.systems[partial.systems.length - 1].constructor.name).toBe('NaturalArches')
            if (at === 'residents') expect(partial.systems[partial.systems.length - 1].constructor.name).toBe('GlacialFlora')
            if (at === 'goats') expect(flock(partial)?.children.filter(o => o.children.length).length, 'goats made').toBe(1)
            if (at === 'outcroppings') expect(partial.systems[partial.systems.length - 1].constructor.name).toBe('MoonMarker')
            if (at === 'herd' || at === 'gardeners') expect(partial.game.scene.children.some(o => /^(Volcanic|Mire|Drylands) wildlife$/.test(o.name))).toBe(true)
            // The glow worms' two materials belong to no mesh yet: nothing in the scene could give them back.
            const freed = vi.fn()
            if (at === 'glowworms') {
              const worms = partial.systems[partial.systems.length - 1]
              expect(worms).toBeInstanceOf(CaveGlowWorms)
              const { material, washMaterial } = worms as unknown as Record<'material' | 'washMaterial', THREE.Material>
              for (const m of [material, washMaterial]) m.addEventListener('dispose', freed)
            }
            dropped.return(undefined as never)
            expect(freed).toHaveBeenCalledTimes(at === 'glowworms' ? 2 : 0)
            const left = contents(partial)
            expect({ at, systems: left.systems, solid: left.solid, drawn: left.drawn.slice(1) }).toEqual({ at, systems: [], solid: [], drawn: [] })
          } finally {
            cleanup(partial)
          }
        }
      } finally {
        wholeTerrain?.dispose?.()
        piecesTerrain?.dispose?.()
        cleanup(whole)
        cleanup(pieces)
      }
    }, 120_000)
  }
})

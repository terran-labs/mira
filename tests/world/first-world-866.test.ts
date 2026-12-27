import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import type { SliceStep } from '../../src/core/sliced'
import { canonicalNameSeed, canonicalSeed } from '../../src/core/publicWorlds'
import { applyPlanet, currentPlanet } from '../../src/world/planets'
import { createTerrain, terrainSteps } from '../../src/world'
import type { BootGround } from '../../src/world/terrain/bootTerrain'
import { FirstWorld } from '../../src/world/terrain/firstWorld'
import type { TerrainResult } from '../../src/world/terrain/terrainWorkerClient'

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
  function open(planet = 'volcanic', seed = 4711) {
    vi.stubGlobal('Worker', FakeWorker)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyPlanet(planet, seed, { nameSeed: 9, source: 'preset' })
    return new FirstWorld()
  }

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
  })

  it('no worker at all still gives a world, and a tap still chooses it', async () => {
    const first = (vi.stubGlobal('Worker', undefined), applyPlanet('volcanic', 4711, { source: 'preset' }), new FirstWorld())
    const { steps } = builder()
    const world = first.build({} as Game, steps)
    first.choose(tap('archipelago'))
    expect(await world).toMatchObject({ planet: 'archipelago', groundFor: undefined })
  })
})

describe('ground the page must make itself (#1435)', () => {
  /** Ten steps of 11 ms, each longer than an idle frame is given, and a record of the grounds begun and dropped. */
  function pageGround() {
    const log = { begun: [] as number[], dropped: [] as number[], tasks: new Set<number>() }
    let task = 0
    const clock = setInterval(() => { task++ }, 0)
    const steps = function* (seed: number): Generator<SliceStep, TerrainResult> {
      log.begun.push(seed)
      let whole = false
      try {
        for (let i = 0; i < 10; i++) { const until = performance.now() + 11; while (performance.now() < until); log.tasks.add(task); yield }
        whole = true
        return { data: { madeFor: seed }, seam: 0, ms: 1, by: 'main' } as unknown as TerrainResult
      } finally { if (!whole) log.dropped.push(seed) }
    }
    return { log, steps, stop: () => clearInterval(clock) }
  }
  function open() {
    vi.stubGlobal('Worker', FakeWorker)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyPlanet('volcanic', 4711, { nameSeed: 9, source: 'preset' })
    return new FirstWorld()
  }

  it.each([['fails', (w: FakeWorker) => w.fail()], ['never says a word', () => {}]])('comes in pieces, with the page alive between them, when the worker %s', async (_how, act) => {
    const first = open(), { log, steps } = builder(), own = pageGround()
    const world = first.build({} as Game, steps, own.steps)
    act(latest())
    expect(await world).toMatchObject({ planet: 'volcanic', seed: 4711, groundFor: 4711 })
    own.stop()
    expect(own.log.begun).toEqual([4711])
    expect(log.begun).toHaveLength(1)
    // Other tasks of the page ran in the middle of it: a click, a key, a frame of the lobby.
    expect(own.log.tasks.size).toBeGreaterThan(5)
  })

  it('is not made while the worker answers', async () => {
    const first = open(), { steps } = builder(), own = pageGround()
    const world = first.build({} as Game, steps, own.steps)
    latest().answer()
    expect(await world).toMatchObject({ groundFor: 4711 })
    own.stop()
    expect(own.log.begun).toEqual([])
  })

  it('is dropped halfway by a tap on another world, which gets ground of its own', async () => {
    const first = open(), { log, steps } = builder(), own = pageGround()
    const world = first.build({} as Game, steps, own.steps)
    latest().fail()
    await vi.waitFor(() => expect(own.log.begun).toEqual([4711]))
    const before = latest()
    first.choose(tap('archipelago'))
    await vi.waitFor(() => expect(own.log.dropped).toEqual([4711]))
    // Where the tap got a new worker, that one makes it.
    if (latest() !== before) latest().answer()
    expect(await world).toMatchObject({ planet: 'archipelago', groundFor: canonicalSeed('archipelago') })
    own.stop()
    expect(log.begun).toHaveLength(1)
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

  for (const id of ['volcanic', 'alpine', 'archipelago', 'ice', 'swamp', 'badlands', 'desert']) {
    it(`${id}: is the world built at once, and leaves nothing when it is dropped`, () => {
      // Animals stand where the room clock puts them.
      vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 24, 20))
      // The caverns are cut by the clock: a clock that moves by one at each look cuts them the same way on every machine and every time.
      let looks = 0
      vi.spyOn(performance, 'now').mockImplementation(() => ++looks)
      applyPlanet(id, canonicalSeed(id), { nameSeed: canonicalNameSeed(id), source: 'preset', fresh: id === 'alpine' })
      params.set('world.spaceBases', 2)
      const whole = stage()
      createTerrain(whole.game, worldSeed.value)
      const expected = contents(whole)

      const pieces = stage()
      const job = terrainSteps(pieces.game, worldSeed.value)
      // The last system finished before each step.
      const after: string[] = []
      while (!job.next().done) after.push(pieces.systems[pieces.systems.length - 1]?.constructor.name ?? '')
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
      const drops = { early: Math.ceil(count * 0.15), caverns: halfway('NaturalArches'), ...(id === 'alpine' ? { outcroppings: halfway('MoonMarker') } : {}), ...(id === 'ice' ? { residents: halfway('GlacialFlora') } : {}), ...(id === 'volcanic' || id === 'swamp' || id === 'badlands' ? { herd: count - 4 } : id === 'desert' ? { herd: count - 2 } : {}), ...(id === 'swamp' ? { gardeners: count - 1 } : {}), late: Math.ceil(count * 0.9) }
      for (const [at, steps] of Object.entries(drops)) {
        const partial = stage()
        const dropped = terrainSteps(partial.game, worldSeed.value)
        for (let i = 0; i < steps; i++) dropped.next()
        if (at === 'caverns') expect(partial.systems[partial.systems.length - 1].constructor.name).toBe('NaturalArches')
        if (at === 'residents') expect(partial.systems[partial.systems.length - 1].constructor.name).toBe('GlacialFlora')
        if (at === 'outcroppings') expect(partial.systems[partial.systems.length - 1].constructor.name).toBe('MoonMarker')
        if (at === 'herd' || at === 'gardeners') expect(partial.game.scene.children.some(o => /^(Volcanic|Mire|Drylands) wildlife$/.test(o.name))).toBe(true)
        dropped.return(undefined as never)
        const left = contents(partial)
        expect({ at, systems: left.systems, solid: left.solid, drawn: left.drawn.slice(1) }).toEqual({ at, systems: [], solid: [], drawn: [] })
      }
    }, 120_000)
  }
})

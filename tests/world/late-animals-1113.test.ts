/**
 * What the Tropic leaves out of its start, or leaves for the wait on the shaders (#1113).
 *
 * Bugs these catch: an animal sculpted late whose coat differs from the speck that stood in for it, so its shader is
 * built when it swims into view and the game freezes; whales that Search and links cannot find until they are sculpted;
 * a sea without whales after an entry that ran out of time; a world left behind that goes on sculpting; ice that is built
 * on a world without any, or in view when a host freezes the sea, or shaped again in every frame.
 */
import * as THREE from 'three/webgpu'
import { animalShader } from '../lib/animalShader'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDistance } from '../../shared/wrap'
import { flashSwitches } from '../../src/core/flashSwitches'
import type { Game, System } from '../../src/core/Game'
import { drain, LateJob } from '../../src/core/sliced'
import { GroundShade } from '../../src/world/creatures/groundShade'
import { createTropicSea } from '../../src/world/creatures/seaFauna'
import { reef } from '../../src/world/creatures/seaFauna/reef'
import { greatWhales } from '../../src/world/creatures/seaFauna/whales'
import { createAlpineSky } from '../../src/world/creatures/skyFauna/alpineSky'
import { TROPIC_SHORE_BIRDS } from '../../src/world/creatures/tropicBirds'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { floeStartSteps, floesUnderWay, mountFloes, planWorldFloes } from '../../src/world/terrain/floes/mount'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import type { LeadPlan } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

// Counted, not changed: how often the slabs' shapes are worked out.
const shaped = vi.hoisted(() => ({ times: 0 }))
vi.mock('../../src/world/terrain/floes/geometry', async original => {
  const real = await original<typeof import('../../src/world/terrain/floes/geometry')>()
  return { ...real, floeBuilds: () => { shaped.times++; return real.floeBuilds() } }
})

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function stage(worldInView = false, planet: 'archipelago' | 'alpine' = 'archipelago', publicWorld = false) {
  const seed = canonicalSeed(planet)
  applyPlanet(planet, seed, { nameSeed: publicWorld ? canonicalNameSeed(planet) : 1, fresh: true })
  if (publicWorld) params.set('world.spaceBases', 2)
  snapSeaLevel()
  const systems = new Set<System>()
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, worldInView,
    add: (s: System) => systems.add(s), remove: (s: System) => systems.delete(s) }
  const data = sharedTerrain(seed, currentTerrainSettings())
  return { data, game, systems, prepare: async () => { for (const s of systems) await s.warmCpuDuringBatch?.(async () => {}) } }
}
const reefOf = (s: ReturnType<typeof stage>) => createTropicSea({ data: s.data, game: s.game as unknown as Game }, [reef])
const whalesOf = (s: ReturnType<typeof stage>) => createTropicSea({ data: s.data, game: s.game as unknown as Game }, [greatWhales])
const birdsOf = (s: ReturnType<typeof stage>) => TROPIC_SHORE_BIRDS.create({
  data: s.data, sampler: new HeightSampler(s.data), clear: () => true, game: s.game,
} as unknown as WorldFaunaContext)

const eaglesOf = (s: ReturnType<typeof stage>) => createAlpineSky({
  data: s.data, sampler: new HeightSampler(s.data), clear: () => true, game: s.game,
} as unknown as WorldFaunaContext)

/** What three makes a skinned mesh's shader and pipeline from. */
const shader = (mesh: THREE.SkinnedMesh) => [(mesh.material as THREE.Material).uuid, mesh.skeleton.bones.length, mesh.receiveShadow,
  ...Object.entries(mesh.geometry.attributes).map(([name, a]) => `${name} ${a.array.constructor.name} ${a.itemSize} ${a.normalized}`)].join('|')
const skins = (scene: THREE.Scene) => {
  const speck = new Set<string>(), shadow = new Set<string>(), animals: THREE.SkinnedMesh[] = []
  scene.traverse(o => {
    if (!(o instanceof THREE.SkinnedMesh)) return
    if (o.name !== 'Wildlife warm-up') { animals.push(o); return }
    speck.add(shader(o))
    if (o.castShadow) shadow.add(shader(o))
  })
  return { speck, shadow, animals }
}

describe('animals sculpted while the shaders compile', () => {
  it.each([['reef animals', reefOf, 1], ['great whales', whalesOf, 3], ['shore birds', birdsOf, 1], ['mountain birds', eaglesOf, 1]] as const)('gives the %s the very shaders that were prepared for them', async (who, make, kinds) => {
    const s = stage(false, who === 'mountain birds' ? 'alpine' : 'archipelago'), said = vi.spyOn(console, 'error').mockImplementation(() => {}), family = make(s)
    try {
      const before = skins(s.game.scene)
      expect(before.animals).toEqual([])
      if (make === reefOf) expect(before.speck.size, 'a coat, an eye and the puffer’s raked sand').toBe(3)
      else expect(before.speck.size, 'a coat and an eye for each skin').toBe(2 * kinds)
      const shown = [...s.systems].flatMap(x => [...x.precompileMeshes?.() ?? []])
      for (const mesh of shown) if (mesh instanceof THREE.SkinnedMesh) expect(before.speck).toContain(shader(mesh))
      await s.prepare()
      const { animals, speck, shadow } = skins(s.game.scene)
      expect(animals.length).toBeGreaterThan(0)
      for (const mesh of animals) {
        expect(speck, mesh.name).toContain(shader(mesh))
        if (mesh.castShadow) expect(shadow, `the shadow of ${mesh.name}`).toContain(shader(mesh))
      }
      expect(said).not.toHaveBeenCalled()
    } finally { family.dispose(); said.mockRestore() }
  })

  it.each(['pad', 'circle', 'fallback'])('prepares puffer sand once and covers close starts at the %s', async start => {
    const s = stage(false, 'archipelago', true)
    const cancel = vi.fn()
    const warmHiddenMeshes = vi.fn((_meshes: THREE.Mesh[], _ready: () => void) => cancel)
    Object.assign(s.game, { backend: 'webgpu', warmHiddenMeshes })
    const family = reefOf(s)
    try {
      const pad = materializationPointOf(new HeightSampler(s.data))
      const homes = family.plan().puffers.dwellers
      const distance = Math.min(...homes.map(d => wrapDistance(pad.x, pad.z, d.x, d.z, s.data.size)))
      expect(Number.isFinite(distance)).toBe(true)
      const home = homes[0]
      const visit = () => s.game.camera.position.set(home.x, home.y + 2, home.z)
      if (start !== 'circle') {
        console.info('Nearest puffer circle from the public Tropic arrival (m)', distance)
        s.game.camera.position.set(pad.x, 3, pad.z)
      } else visit()
      const covered = [...s.systems].flatMap(x => [...x.precompileMeshes?.() ?? []])
      if (start !== 'fallback') for (const system of s.systems) {
        system.queueLateShaders?.((meshes,ready) => warmHiddenMeshes(meshes,ready!))
      }
      const expected = start === 'pad' ? 1 : 0
      expect(warmHiddenMeshes).toHaveBeenCalledTimes(expected)
      const staged = expected ? animalShader(warmHiddenMeshes.mock.calls[0][0][0]) : undefined
      await s.prepare()
      const circle = s.game.scene.getObjectByName('Pufferfish circle 0, near coat') as THREE.SkinnedMesh
      if (staged) expect(staged).toEqual(animalShader(circle))
      expect(covered.some(mesh => mesh.material === circle.material)).toBe(start === 'circle')
      family.update(1)
      expect(warmHiddenMeshes).toHaveBeenCalledTimes(expected)
      s.game.worldInView = true
      family.update(2)
      visit()
      family.update(3)
      if (start !== 'circle') {
        expect(warmHiddenMeshes).toHaveBeenCalledTimes(1)
        const [[sample], ready] = warmHiddenMeshes.mock.calls[0]
        expect(shader(sample as THREE.SkinnedMesh)).toBe(shader(circle))
        expect(sample.castShadow).toBe(false)
        expect(circle.visible).toBe(false)
        ready()
        family.update(4)
      } else expect(warmHiddenMeshes).not.toHaveBeenCalled()
      expect(circle.visible).toBe(true)
    } finally { family.dispose() }
    if (start !== 'circle') expect(cancel).toHaveBeenCalledOnce()
  })

  it('prepares a whale visit before the vehicle leaves a distant landing pad', async () => {
    const s = stage(), family = whalesOf(s)
    const previous = flashSwitches.meet
    try {
      const site = family.whereabouts('great-whale', 5000)!
      const pad = s.game.camera.position.set(site.x + s.data.size / 2, 4, site.z)
      const whales = [...s.systems].flatMap(x => [...x.farGroups?.() ?? []]).find(g => g.name === 'Great whales')!
      flashSwitches.meet = undefined
      expect(whales.unseenFrom([pad])).toBe(true)
      flashSwitches.meet = 'great-whale'
      expect(whales.unseenFrom([pad])).toBe(false)
      await s.prepare()
      expect(skins(s.game.scene).animals.length).toBeGreaterThan(0)
    } finally { flashSwitches.meet = previous; family.dispose() }
  })

  it('knows where the whales are before they have bodies, and says the same afterwards', async () => {
    const s = stage(), family = whalesOf(s)
    try {
      const ask = () => ['great-whales', 'great-whale-calf'].map(animal => { const { x, z, hx, hz } = family.whereabouts(animal, 5000)!; return [x, z, hx, hz] })
      const found = () => { const out: string[] = []; forEachWildlife((_x, _y, _z, _r, _b, id) => { if (id?.startsWith('great-whale')) out.push(id) }); return out }
      const early = ask()
      expect(found()).toEqual(['great-whales', 'great-whales', 'great-whale-calf'])
      family.update(1)
      expect(found()).toHaveLength(3)
      await s.prepare()
      expect(ask()).toEqual(early)
      expect(found()).toHaveLength(3)
    } finally { family.dispose() }
  })

  it.each([['reef animals', reefOf], ['great whales', whalesOf], ['shore birds', birdsOf], ['mountain birds', eaglesOf]] as const)('still brings the %s when play opens without them', async (who, make) => {
    const s = stage(true, who === 'mountain birds' ? 'alpine' : 'archipelago'), family = make(s)
    try {
      family.update(1)
      expect(skins(s.game.scene).animals).toEqual([])
      await vi.waitFor(() => expect(skins(s.game.scene).animals.length).toBeGreaterThan(5), { timeout: 20_000 })
      family.update(2)
    } finally { family.dispose() }
    expect(skins(s.game.scene).animals).toEqual([])
  })

  it('shows no mountain bird before it has its place', async () => {
    const s = stage(true, 'alpine'), family = eaglesOf(s), camera = s.game.camera
    // Every piece of the work takes a whole frame's time, so that there is a look after each.
    let ms = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => ms += 20)
    const look = () => {
      let shown = 0
      s.game.scene.traverseVisible(o => {
        if (!(o instanceof THREE.SkinnedMesh) || o.name === 'Wildlife warm-up') return
        let root: THREE.Object3D = o.skeleton.bones[0]
        while (root.parent && root.parent !== o.parent) root = root.parent
        expect(root.position.lengthSq(), `${o.name} is shown where it was made`).toBeGreaterThan(0)
        shown++
      })
      return shown
    }
    try {
      // Beside the place they are made at, where nothing would hide one shown too early.
      const made = s.game.scene.getObjectByName('Wildlife warm-up')!.parent!
      camera.position.copy(made.position).add(new THREE.Vector3(3, 3, 0))
      camera.updateMatrixWorld(true)
      let frame = 0
      for (let still = 0, had = 0; frame < 2000 && !(had && still > 20); still++) {
        family.update(1 + ++frame / 60)
        look()
        const now = skins(s.game.scene).animals.length
        if (now !== had) { had = now; still = 0 }
        await new Promise(done => setTimeout(done))
      }
      forEachWildlife((x, y, z, _r, _b, id) => { if (id === 'alpine-golden-eagle') camera.position.set(x + 5, y + 5, z) })
      camera.updateMatrixWorld(true)
      family.update(1 + ++frame / 60)
      expect(look()).toBeGreaterThan(0)
    } finally { clock.mockRestore(); family.dispose() }
  })

  it('stops work on a world that is left, and does each piece once whoever asks', async () => {
    const made: number[] = []
    const job = (n: number) => new LateJob((function* () { for (let i = 0; i < n; i++) { made.push(i); yield } })())
    const one = job(50), covered = one.covered(async () => { await Promise.resolve() }, 'x', 0)
    one.now()
    await covered
    expect(one.done).toBe(true)
    expect(made).toEqual(Array.from({ length: 50 }, (_, i) => i))
    made.length = 0
    const left = job(50), later = left.covered(async () => { await Promise.resolve() }, 'x', 0)
    left.drop()
    await later
    expect(made.length).toBeLessThan(5)
  })
})

it('has room for its animals whether they are planted early or late', () => {
  const plan = { x: 0, z: 0, long: 1, wide: .5, low: 0, close: 1 }
  const few = new GroundShade([plan, plan], () => 0, true), many = new GroundShade(Array(12).fill(plan), () => 0, true), late = new GroundShade([], () => 0, true)
  late.plant(Array(12).fill(plan))
  for (const s of [few, many, late]) expect(s.mesh.instanceMatrix.count).toBeGreaterThanOrEqual(s.mesh.count)
  expect([few, many, late].map(s => s.mesh.count)).toEqual([2, 12, 12])
  for (const s of [few, many, late]) s.dispose()
})

describe('floating ice', () => {
  function mounted() {
    let leads: LeadPlan | null = null
    const seed = canonicalSeed('ice'), veils: (() => void)[] = []
    const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), world: null, isPaused: false, worldInView: true,
      quality: { preparePostChange: (_: string, apply: () => void) => { veils.push(apply) } } }
    const hooks = { leads: () => leads, seed: () => seed, data: () => null, riders: () => [] }
    const start = drain(floeStartSteps(hooks)), system = mountFloes(game as unknown as Game, hooks, start)
    const slabs = () => game.scene.children.filter(o => (o as THREE.Mesh).isMesh) as THREE.InstancedMesh[]
    /** Glacial's own open water, seen from its first slab. */
    const freeze = () => {
      applyPlanet('ice', seed)
      snapSeaLevel()
      const keeper = new LeadKeeper()
      keeper.sync(sharedTerrain(seed, currentTerrainSettings()), 1, true)
      leads = keeper.plan
      const { homeX, homeZ } = planWorldFloes(leads, seed)
      game.camera.position.set(homeX[0], leads.sea + 8, homeZ[0])
    }
    return { system, veils, slabs, freeze, drawn: () => slabs().reduce((n, m) => n + m.count, 0) }
  }

  it('makes and prepares no slab on a world without open water', () => {
    const { system, slabs, veils } = mounted()
    expect([...system.precompileMeshes!()]).toEqual([])
    expect([...system.precompileQualityMeshes!()]).toEqual([])
    system.renderUpdate!(0, 0)
    expect(slabs()).toEqual([])
    expect(veils).toEqual([])
    system.dispose!()
  })

  it('prepares every slab under the cover of a world that has them', () => {
    const { system, slabs, veils, freeze, drawn } = mounted()
    system.precompileMeshes!()
    freeze()
    expect([...system.precompileMeshes!()]).toEqual(slabs())
    expect(slabs().length).toBeGreaterThan(5)
    const before = shaped.times
    for (let i = 0; i < 5; i++) system.renderUpdate!(0, 0)
    expect(shaped.times, 'a frame works out the shapes again').toBe(before)
    expect(drawn()).toBeGreaterThan(0)
    expect(veils).toEqual([])
    system.dispose!()
  })

  it('waits for the settings veil when the sea freezes in play', async () => {
    const { system, veils, freeze, drawn } = mounted()
    system.precompileMeshes!()
    freeze()
    // In play the slabs are planned a little a frame first.
    while (floesUnderWay()) {
      system.renderUpdate!(0, 0)
      expect(drawn()).toBe(0)
      await new Promise(done => setTimeout(done, 1))
    }
    for (let i = 0; i < 3; i++) system.renderUpdate!(0, 0)
    expect(drawn()).toBe(0)
    expect(veils).toHaveLength(1)
    veils[0]()
    system.renderUpdate!(0, 0)
    expect(drawn()).toBeGreaterThan(0)
    expect(veils).toHaveLength(1)
    system.dispose!()
  })
})

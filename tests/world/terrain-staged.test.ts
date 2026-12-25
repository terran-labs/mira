import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { runSliced, type SliceStep } from '../../src/core/sliced'
import { UnseenSolids } from '../../src/world/arch/unseenSolids'
import type { TerrainStaticObstacle } from '../../src/world/Terrain'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { emptyLeadPlan, leadPlanOf } from '../../src/world/terrain/seaLeads'
import { SpringCaves } from '../../src/world/terrain/SpringCaves'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'

/**
 * A world rebuilt in slices behind the dive (regenerateStaged) must always finish, even when
 * a step throws: the dive waits on whenReady(), and a ground that never reports ready would
 * hold every later descent and reject into the page.
 */
describe('a staged terrain rebuild', () => {
  function terrain(steps: () => Generator<undefined>) {
    const t = Object.create(ProceduralTerrain.prototype) as { rebuildSteps: () => Generator<undefined>; regenerateStaged(): Promise<void>; readonly ready: boolean; whenReady(): Promise<void> }
    Object.assign(t, { serial: 0, building: 0, built: Promise.resolve() })
    t.rebuildSteps = steps
    return t
  }

  it('reports ready and resolves when a step throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const t = terrain(function* () { yield; throw new Error('mesh build failed') })
      const done = t.regenerateStaged()
      expect(t.ready).toBe(false)
      await expect(done).resolves.toBeUndefined()
      expect(t.ready).toBe(true)
      await expect(t.whenReady()).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledOnce()
    } finally { warn.mockRestore() }
  })

  /**
   * A crossing (#993) holds its driver until the far ground stands, and each frame waited for is one
   * more they stand still. Nor may the rebuild begin before the draw of the frame that asked has put
   * back what it hid: what the rebuild takes off the screen itself would be switched on again.
   */
  it('begins behind the frame that asked while a driver is held for it, and only that once', async () => {
    let seen: string[] = []
    const t = terrain(function* () { seen.push('ground') }) as ReturnType<typeof terrain> & { stagedAtOnce: boolean }
    /** The change of world in the physics step, then the draw, then the next frame. */
    const frame = async () => {
      seen = []
      queueMicrotask(() => { void t.regenerateStaged() })
      queueMicrotask(() => { seen.push('the draw puts back what it hid') })
      setTimeout(() => { seen.push('the next frame') }, 0)
      await new Promise(resolve => setTimeout(resolve, 50))
      return seen
    }
    t.stagedAtOnce = true
    expect(await frame()).toEqual(['the draw puts back what it hid', 'ground', 'the next frame'])
    expect(await frame()).toEqual(['the draw puts back what it hid', 'the next frame', 'ground'])
  })

  /** A ProceduralTerrain that rebuilds its ground and nothing else, but for what `over` gives it. */
  function page(over: object) {
    const settings = currentTerrainSettings(), fresh = () => structuredClone(sharedTerrain(7, settings, { sealed: true }))
    const quiet = new Proxy({}, { get: (_, name) => name === 'slowSteps' ? function* () {} : () => {} }), data = fresh(), noStone: TerrainStaticObstacle[] = []
    const names = ['look', 'volcanics', 'monument', 'spaceBases', 'spawnPad', 'benthic', 'seabed', 'sunken', 'caves', 'arches', 'caverns', 'rtin',
      'cascadeFerns', 'tropicFlora', 'grottos', 'mireFlora', 'biomeFlora', 'marsRocks', 'outcroppings', 'lakeFloor', 'glacialFlora', 'marsPebbles', 'cover']
    return Object.assign(Object.create(ProceduralTerrain.prototype), {
      ...Object.fromEntries(names.map(name => [name, quiet])),
      seed: 7, data, generate: fresh, lastGenerateMs: 0, sampler: new HeightSampler(data), game: { world: createWorld(9.81) },
      listeners: new Set(), builders: new Map(), prepared: new Map(), preparing: new Map(), building: 0, serial: 0, version: 0, leads: new LeadKeeper(),
      colliderX: 0, colliderZ: 0, ice: null, iceKey: '', iceTop: -Infinity, restSurface: 0, restGround: 0,
      bodies: { sea: { kind: 'sea', liquid: 'water', frozen: false }, inland: { kind: 'inland', liquid: 'water', frozen: false } },
      meshes: { updateSteps: () => [] }, trees: { *rebuildSteps() {}, *slowSteps() {} },
      moonMarker: { rebuild() {}, syncColliders() {}, obstacles: () => noStone },
      needsWaterLevelMap: () => false, buildSkyAccess() {}, refreshFauna() {},
      ...over,
    }) as Pick<ProceduralTerrain, 'forEachSolidObstacleNear' | 'staticObstacles' | 'unseen' | 'spreadSlowWork' | 'buildsWithGround'> & { rebuildSteps(token: number): Generator<unknown> }
  }

  /**
   * A vehicle leaving a frozen world brings the next world's settings in before its ground, and with them the open leads close.
   * The bears of the world left behind were then to be moved behind the settings veil, over the crossing's own picture (#993).
   */
  it('veils nothing to move the bears of a world being replaced, and moves those of a world that stands', async () => {
    const veil = vi.fn(), data = {}
    const t = Object.assign(terrain(function* () { yield; yield }), {
      data, faunaData: data, fauna: { glacial: { plans: { shores: [{ x: 0, z: 0 }] } } }, faunaLeads: leadPlanOf([0, 0, 0, 0, 14], 10, 2048, 0),
      leads: { plan: emptyLeadPlan(2048, 0, 10) }, game: { quality: { preparePostChange: veil } }, pending: true,
    }) as unknown as { pending: boolean; replanBears(): void; regenerateStaged(): Promise<void> }
    t.replanBears()
    t.pending = false
    const done = t.regenerateStaged()
    t.replanBears()
    expect(veil, 'while the next ground is on its way').not.toHaveBeenCalled()
    // This ground came back the same, so its bears do stand on the ice that changed.
    await done
    expect(veil).toHaveBeenCalledOnce()
  })

  /**
   * The ground changes first and the rocks many frames later. A bot that asked in between once had
   * the old world's rocks kept for it, and steered round nothing and into the new ones for good.
   */
  it('gives bots the new world\'s rocks once they stand, though a bot asked on the way', async () => {
    await initPhysics()
    // A radius no tree has marks the rocks: at x = -100 in the old world and at 100 in the new.
    const RADIUS = 3.25, old = -100, now = 100
    const rocks = (z: number) => {
      let list: TerrainStaticObstacle[] = [{ x: old, z, radius: RADIUS, topY: 9 }]
      return { active: true, rebuild() { list = [{ x: now, z, radius: RADIUS, topY: 9 }] }, obstacles: () => list }
    }
    const t = page({ marsRocks: rocks(0), outcroppings: rocks(40), lakeFloor: rocks(80) })
    /** Where the marked rocks are, as the steering and as the route planner are told. */
    const asked = () => {
      const steer: number[] = []
      for (const x of [old, now]) for (const z of [0, 40]) t.forEachSolidObstacleNear(x, z, 10, (ox, _oz, radius) => { if (radius === RADIUS) steer.push(ox) })
      return { steer, plan: t.staticObstacles().filter(o => o.radius === RADIUS).map(o => o.x) }
    }
    const steps = t.rebuildSteps(0)
    steps.next()
    expect(asked()).toEqual({ steer: [old, old], plan: [old, old, old] })
    for (const _ of steps) asked()
    expect(asked()).toEqual({ steer: [now, now], plan: [now, now, now] })
  }, 60_000)

  /**
   * A driver let go behind a crossing's picture (#993) sees the new ground and its bases, and not its
   * rocks. A rock of either world in the way would stop them dead against nothing they can see.
   */
  it('has a crossing\'s bases solid from the first, and its rocks only once they are shown', async () => {
    await initPhysics()
    const HIGH = 5000, world = createWorld(9.81)
    /** A system with one solid thing, at `old` until it is rebuilt and at `now` after. */
    const thing = (old: number, now: number) => {
      const make = (x: number) => world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 1).setTranslation(x, HIGH, 0))
      let is: RAPIER.Collider
      return { stand() { is = make(old) }, rebuild() { world.removeCollider(is, true); is = make(now) }, syncColliders() {} }
    }
    const spaceBases = thing(-10, 10), outcroppings = thing(-20, 20), volcanics = thing(-30, 30), moonMarker = { ...thing(-40, 40), obstacles: () => [] }
    const t = page({ game: { world }, spaceBases, outcroppings, volcanics, moonMarker })
    for (const system of [spaceBases, outcroppings, volcanics, moonMarker]) system.stand()
    const solid = () => {
      const at: number[] = []
      world.forEachCollider(c => { const p = c.translation(); if (c.isEnabled() && p.y === HIGH) at.push(p.x) })
      return at.sort((a, b) => a - b)
    }
    expect(solid()).toEqual([-40, -30, -20, -10])
    const unseen = t.unseen = new UnseenSolids(world), steps = t.rebuildSteps(0)
    steps.next()
    expect(solid()).toEqual([])
    steps.next()
    expect(solid()).toEqual([10])
    for (const _ of steps) expect(solid()).toEqual([10])
    expect(unseen.wake(null, 0)).toBe(false)
    unseen.hiding = false
    expect(unseen.wake(null, 0)).toBe(true)
    expect(solid()).toEqual([10, 20, 30, 40])
  }, 60_000)

  /**
   * Behind a crossing's picture the caves are made a piece a frame. If the picture has to go halfway, the rest
   * made in one go would freeze the world in the driver's view. Nor may they meet any of it before it is shown.
   */
  it('goes on with a cave a piece at a time when its cover goes early, solid only once it is shown', async () => {
    await initPhysics()
    const HIGH = 5000, world = createWorld(9.81)
    let made = 0
    const make = () => { world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 1).setTranslation(60 + made++, HIGH, 0)) }
    const caves = { rebuild() {}, syncColliders() {}, *slowSteps() { while (made < 5) { yield; make() } } }
    const t = page({ game: { world }, caves, building: 1, spreadsSlowWork: true })
    const solid = () => {
      let n = 0
      world.forEachCollider(c => { if (c.isEnabled() && c.translation().y === HIGH) n++ })
      return n
    }
    const unseen = t.unseen = new UnseenSolids(world), steps = t.rebuildSteps(0)
    for (let i = 0; i < 100 && made === 0; i++) steps.next()
    expect([made, solid()]).toEqual([1, 0])
    unseen.hiding = false
    t.spreadSlowWork(false)
    expect([made, solid()]).toEqual([1, 0])
    for (let before = made; !steps.next().done; before = made) {
      expect(made - before).toBeLessThanOrEqual(1)
      expect(solid()).toBe(0)
    }
    expect(unseen.wake(null, 0)).toBe(true)
    expect([made, solid()]).toEqual([5, 5])
  }, 60_000)

  /**
   * A rebuild leaves the cave nearest the pad for the caves' own update, in a frame after it. The picture over a
   * crossing does not have that cave: a driver let go would drive into rock nobody can see.
   */
  it('has a cave made in the next update asleep too, until it is shown', async () => {
    await initPhysics()
    const settings = settingsForRecipe(PLANETS.find(p => p.id === 'archipelago')!), sampler = new HeightSampler(sharedTerrain(4, settings, { sealed: true }))
    const world = createWorld(9.81), look = createTerrainMaterial(), rock = createCaveRock(look)
    const caves = new SpringCaves(new THREE.Scene(), world, sampler, undefined, look, rock, true, true)
    const count = () => {
      let there = 0, solid = 0
      world.forEachCollider(c => { there++; if (c.isEnabled()) solid++ })
      return { there, solid }
    }
    try {
      const t = page({ game: { world }, caves }), unseen = t.unseen = new UnseenSolids(world)
      expect(count().there).toBe(0)
      caves.update(0.02)
      const { there, solid } = count()
      expect(there).toBeGreaterThan(0)
      expect(solid).toBe(0)
      unseen.hiding = false
      expect(unseen.wake(null, 0)).toBe(true)
      expect(count()).toEqual({ there, solid: there })
      // With no crossing a cave is solid as it is made.
      t.unseen = null
      caves.rebuild()
      caves.update(0.02)
      expect(count()).toEqual({ there, solid: there })
    } finally {
      caves.dispose()
      rock.dispose()
      look.dispose()
    }
  }, 60_000)

  /**
   * The ash plates of a Fire world stand on its ground and are not the terrain's own. Made in the frame that brings
   * the ground they are its longest freeze, and made apart from the rebuild a driver let go would hit glass unseen.
   */
  it('makes what others stand on the ground a piece at a time, solid only once it is shown', async () => {
    await initPhysics()
    const HIGH = 5000, world = createWorld(9.81)
    let made = 0
    const t = page({ game: { world } })
    t.buildsWithGround('glass', function* () {
      while (made < 3) { yield; world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 1).setTranslation(made++, HIGH, 0)) }
    })
    const solid = () => {
      let n = 0
      world.forEachCollider(c => { if (c.isEnabled() && c.translation().y === HIGH) n++ })
      return n
    }
    const unseen = t.unseen = new UnseenSolids(world), steps = t.rebuildSteps(0)
    steps.next()
    expect(made).toBe(0)
    for (let before = made; !steps.next().done; before = made) {
      expect(made - before).toBeLessThanOrEqual(1)
      expect(solid()).toBe(0)
    }
    unseen.hiding = false
    expect(unseen.wake(null, 0)).toBe(true)
    expect([made, solid()]).toEqual([3, 3])
  }, 60_000)

  // The far trees wait for their shaders. Not waited for, they were given up, and every tree stayed a full mesh out to the farthest.
  it('waits for what a system waits for, when it does that system\'s slow work', async () => {
    await initPhysics()
    let there = false, found = false
    const trees = { *rebuildSteps() {}, *slowSteps() { yield new Promise<void>(resolve => setTimeout(() => { there = true; resolve() }, 20)); found = there } }
    await runSliced(page({ trees, building: 1, spreadsSlowWork: true }).rebuildSteps(0) as Generator<SliceStep>, 1000)
    expect(found).toBe(true)
  }, 60_000)
})

// The room's welcome sets its world and places the player in one task; the ground follows in the
// next. Bug caught: a reload in a private room whose world is not the link's judged the saved place
// on the old ground, said it had resumed, and left the player on the arrival pad (#968).
describe('a reload into a room with another world', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it.each([false, true])('restores the saved place on the room\'s ground, not the one it replaces (staged %s)', async (staged) => {
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const saved: ResumeSnapshot = {
      version: 1, savedAt: Date.now(), room: 'friends', seed: 1, wasHost: false, world: {}, kind: 'buggy', colors: { body: '#123456', accent: '#abcdef' },
      p: [10, 5, 20], q: [0, 0, 0, 1], v: [1, 2, 3], w: [0, 0, 0], wingsOpen: true, special: false, cameraMode: 0, timeOfDay: 10,
    }
    let ground = 100
    const events: string[] = []
    const terrain = Object.create(ProceduralTerrain.prototype) as { readonly ready: boolean; queueRebuild(): void }
    Object.defineProperties(terrain, { size: { value: 2000 }, heightAt: { value: () => ground }, supportBelow: { value: undefined } })
    Object.assign(terrain, {
      serial: 0, building: 0, built: Promise.resolve(), pending: false, staged,
      *rebuildSteps() { ground = 0; events.push('rebuilt: onto the pad'); yield },
    })
    const player = {
      kind: 'buggy', colors: saved.colors, input: {}, setColors() {}, postPhysics() {}, getState: () => saved,
      teleport: () => events.push('restored'), body: { setRotation() {}, setLinvel() {}, setAngvel() {}, numColliders: () => 0 },
    }
    const session = new ResumeSession({
      game: { input: { state: {} } }, terrain, player, room: 'friends', saved, toast() {},
      network: { connected: true, isHost: false }, storage: { setItem() {} },
    } as never)
    try {
      terrain.queueRebuild()
      expect(session.restoreOnEntry(false)).toBe(false)
      await vi.waitFor(() => expect(terrain.ready).toBe(true))
      expect(session.restoreOnEntry(false)).toBe(true)
      expect(events).toEqual(['rebuilt: onto the pad', 'restored'])
    } finally { session.dispose() }
  })
})

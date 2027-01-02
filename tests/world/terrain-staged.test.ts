import { PerspectiveCamera, Scene } from 'three/webgpu'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { comesOutAt, comingOut } from '../../src/world/comingOut'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { runSliced, type SliceStep } from '../../src/core/sliced'
import { UnseenSolids } from '../../src/world/arch/unseenSolids'
import type { TerrainStaticObstacle } from '../../src/world/Terrain'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { emptyLeadPlan, leadPlanOf } from '../../src/world/terrain/seaLeads'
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
    const quiet = new Proxy({}, { get: (_, name) => name === 'slowSteps' || name === 'rebuildSteps' ? function* () {} : () => {} }), data = fresh(), noStone: TerrainStaticObstacle[] = []
    const names = ['look', 'volcanics', 'monument', 'spaceBases', 'spawnPad', 'benthic', 'seabed', 'sunken', 'badlandsFlora', 'obsidianFlora', 'arches', 'caverns', 'glowWorms', 'rtin',
      'cascadeFerns', 'tropicFlora', 'grottos', 'mireFlora', 'biomeFlora', 'marsRocks', 'outcroppings', 'lakeFloor', 'glacialFlora', 'marsPebbles', 'cover']
    return Object.assign(Object.create(ProceduralTerrain.prototype), {
      ...Object.fromEntries(names.map(name => [name, quiet])),
      seed: 7, data, generate: fresh, lastGenerateMs: 0, sampler: new HeightSampler(data), game: { world: createWorld(9.81) },
      listeners: new Set(), pictures: new Set(), bloomSkin: {}, builders: new Map(), prepared: new Map(), preparing: new Map(), building: 0, serial: 0, version: 0, playerBases: [], leads: new LeadKeeper(),
      colliderX: 0, colliderZ: 0, ice: [], iceKey: '', iceTop: -Infinity, restSurface: 0, restGround: 0,
      bodies: { sea: { kind: 'sea', liquid: 'water', frozen: false }, inland: { kind: 'inland', liquid: 'water', frozen: false } },
      meshes: { updateSteps: () => [] }, trees: { rebuild() {}, *rebuildSteps() {}, *slowSteps() {} },
      moonMarker: { rebuild() {}, syncColliders() {}, obstacles: () => noStone },
      *faunaSteps() {}, *rebuildAlienBase() {}, *rebuildObsidian() {}, refreshMarsGround() {},
      tropicFlora: { *planSteps() {}, rebuild() {} }, biomeFlora: { *planSteps() {}, rebuild() {}, *slowSteps() {} },
      grottos: { *rebuildSteps() {} },
      needsWaterLevelMap: () => false, buildSkyAccess() {}, refreshFauna() {},
      ...over,
    }) as Pick<ProceduralTerrain, 'forEachSolidObstacleNear' | 'staticObstacles' | 'unseen' | 'spreadSlowWork' | 'buildsWithGround' | 'afterCamera' | 'regenerate'> & { sampler: HeightSampler; rebuildSteps(token: number, atOnce?: boolean): Generator<unknown> }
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

  it('keeps the sheet and its exit slope solid when a dig reuses the ice behind the crossing picture', async () => {
    await initPhysics()
    const before = params.snapshot('world'), world = createWorld(9.81)
    try {
      applyPlanet('ice', 526290, { source: 'preset', fresh: true })
      snapSeaLevel()
      const rock = world.createCollider(RAPIER.ColliderDesc.ball(1))
      // Only the plan stays fixed through the dig. Build and reuse the real sheet and exit slope.
      const t = page({ game: { world }, syncLeads() {}, colliders: [], reshapeToken: 1, prepare() {} }) as ReturnType<typeof page> & {
        syncIce(): void; ice: RAPIER.Collider[]; building: number
      }
      const tops = new Float32Array(t.sampler.data.resolution ** 2)
      tops[Math.floor(tops.length / 2)] = -2
      Object.assign(t, { leads: { tops, plan: { sea: 0 } } })
      t.syncIce()
      const ice = t.ice.slice()
      // Both surfaces are tiled (#1619). The sheet slips and the exit slopes grip.
      expect(new Set(ice.map(c => c.friction())).size).toBe(2)
      t.building = 1 // Start the dig only after the old ground and its sheet stand together.
      t.unseen = new UnseenSolids(world)
      const steps = t.rebuildSteps(1)
      steps.next() // wait for the heights
      steps.next() // adopt them
      expect(rock.isEnabled()).toBe(false)
      for (const c of ice) {
        expect(t.ice).toContain(c)
        expect(c.isEnabled()).toBe(true)
      }
      steps.return(undefined)
    } finally {
      world.free()
      params.applySnapshot(before, 'preset')
      snapSeaLevel()
    }
  }, 60_000)

  it('lets the camera follow the sea at every pause of an Archipelago crossing', async () => {
    await initPhysics()
    const before = params.snapshot('world')
    const world = createWorld(9.81), camera = new PerspectiveCamera()
    let sea: Volcanics | undefined
    try {
      applyPlanet('archipelago', 8526, { source: 'preset', fresh: true })
      params.set('world.arch', true, 'preset')
      snapSeaLevel()
      const t = page({ game: { world, camera, time: 0 }, building: 1, prepare() {}, followCamera() {} })
      sea = new Volcanics(new Scene(), t.sampler, undefined, undefined, camera, undefined, world, true, true)
      Object.assign(t, { volcanics: sea })
      t.spreadSlowWork(true, () => true)
      for (const _ of t.rebuildSteps(1, true)) {
        camera.position.x += 1
        t.afterCamera(0)
      }
      expect(camera.position.x).toBeGreaterThan(0)
    } finally {
      sea?.dispose()
      world.free()
      params.applySnapshot(before, 'preset')
      snapSeaLevel()
    }
  }, 60_000)

  it('shows a whole rock with its solids even when the crossing picture leaves halfway through it', async () => {
    await initPhysics()
    const rebuild = (how: 'whole' | 'covered' | 'interrupted') => {
      const world = createWorld(9.81), high = 5000
      const drawn: number[] = []
      const outcroppings = {
        *rebuildSteps() {
          for (const x of [10, 20]) {
            drawn.push(x)
            world.createCollider(RAPIER.ColliderDesc.ball(1).setTranslation(x, high, 0))
            yield
          }
        },
        rebuild() { for (const _ of this.rebuildSteps()) { /* all at once */ } },
      }
      const t = page({ game: { world }, outcroppings, building: 1, prepare() {} })
      const unseen = t.unseen = new UnseenSolids(world)
      if (how !== 'whole') t.spreadSlowWork(true, () => true)
      const steps = t.rebuildSteps(1)
      while (!drawn.length && !steps.next().done) { /* reach the rocks */ }
      if (how === 'interrupted') {
        expect(drawn).toEqual([10])
        t.spreadSlowWork(false)
        expect(drawn).toEqual([10, 20])
        steps.return(undefined)
      } else for (const _ of steps) { /* finish the crossing */ }
      const rocks: number[] = []
      unseen.hiding = false
      unseen.wake(null, 0)
      world.forEachCollider(c => {
        if (c.translation().y !== high) return
        expect(c.isEnabled()).toBe(true)
        rocks.push(c.translation().x)
      })
      world.free()
      return { drawn, rocks: rocks.sort() }
    }
    const whole = rebuild('whole')
    expect(whole).toEqual({ drawn: [10, 20], rocks: [10, 20] })
    expect(rebuild('covered')).toEqual(whole)
    expect(rebuild('interrupted')).toEqual(whole)
  }, 60_000)

  it('keeps the remaining glass work sliced if the picture leaves mid-build', async () => {
    await initPhysics()
    const world = createWorld(9.81)
    let made = 0
    const t = page({ game: { world }, building: 1, prepare() {}, *rebuildObsidian() {
      while (made < 4) { made++; yield }
    } })
    t.unseen = new UnseenSolids(world)
    t.spreadSlowWork(true, () => true)
    const steps = t.rebuildSteps(1)
    try {
      while (!made && !steps.next().done) { /* reach the first glass batch */ }
      expect(made).toBe(1)
      t.spreadSlowWork(false)
      expect(made).toBe(1)
      for (let before = made; !steps.next().done; before = made) expect(made - before).toBeLessThanOrEqual(1)
      expect(made).toBe(4)
    } finally {
      steps.return(undefined)
      world.free()
    }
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
    const t = page({ game: { world }, caverns: caves, building: 1, spreadsSlowWork: true })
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

  /** With the goats' worn rock and their trail, which an ordinary entry finishes as its cover lifts. Also in a room with no ring. */
  it('tells the animals where a covered crossing comes out, and forgets it with the picture', async () => {
    await initPhysics()
    const rebuild = (how: 'plain' | 'covered' | 'uncovered' | 'interrupted' | 'cast cut short') => {
      const world = createWorld(9.81), seen: string[] = []
      const say = (what: string, at: { x: number; z: number } | null = comingOut()) => { seen.push(`${what} ${at ? `${at.x} ${at.z}` : '-'}`) }
      const goats = { bands: () => undefined, *seamSteps(x: number, z: number) { say('seam', { x, z }); yield; say('laid') } }
      const t = page({ game: { world }, building: 1, prepare() {}, materializationPoint: () => ({ position: { x: 5, y: 6, z: 7 }, heading: 0 }),
        *faunaSteps(this: object, _: unknown, at: { x: number; z: number } | null = null) {
          say('cast'); say('told', at); yield
          Object.assign(this, { fauna: { goats }, goatTrails: { *entrySteps() { say('trail') }, wearSeams() { seen.push('worn') } } })
        } })
      t.unseen = new UnseenSolids(world)
      if (how !== 'plain') t.spreadSlowWork(true, () => how !== 'uncovered')
      const steps = t.rebuildSteps(1)
      try {
        while (!seen.some(s => s.startsWith(how === 'cast cut short' ? 'cast' : 'seam')) && !steps.next().done) { /* reach them */ }
        const gone = how === 'interrupted' || how === 'cast cut short'
        if (gone) t.spreadSlowWork(false)
        for (const _ of steps) { /* to the end */ }
        if (how !== 'plain') expect(comingOut()).not.toBeNull()
        const end = t as unknown as { building: number; rebuildEnded(): void }
        end.building = 0
        end.rebuildEnded()
        if (!gone) t.spreadSlowWork(false)
        expect(comingOut()).toBeNull()
      } finally {
        steps.return(undefined)
        world.free()
      }
      return seen
    }
    const covered = ['cast 5 7', 'told 5 7', 'seam 5 7', 'laid 5 7', 'trail 5 7', 'worn']
    expect(rebuild('covered')).toEqual(covered)
    // With no picture, or with one that goes before they are whole, they are still those of the exit.
    for (const how of ['uncovered', 'interrupted', 'cast cut short'] as const) expect(rebuild(how), how).toEqual(covered)
    expect(rebuild('plain').filter(s => !s.endsWith(' -'))).toEqual([])
  }, 60_000)

  it('keeps colliders made in an update asleep until shown', async () => {
    await initPhysics()
    const world = createWorld(9.81)
    const caverns = { update: () => world.createCollider(RAPIER.ColliderDesc.ball(1)) }
    const t = page({ game: { world }, caverns }), unseen = t.unseen = new UnseenSolids(world)
    caverns.update()
    const solid = () => { let n = 0; world.forEachCollider(c => { if (c.isEnabled()) n++ }); return n }
    expect(solid()).toBe(0)
    unseen.hiding = false
    expect(unseen.wake(null, 0)).toBe(true)
    expect(solid()).toBe(1)
    t.unseen = null
    caverns.update()
    expect(solid()).toBe(2)
  })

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

  it('finishes a setting change after the crossing times out even if pine shaders never answer', async () => {
    await initPhysics()
    let waiting = false, rebuilt = false
    const trees = {
      rebuild() { rebuilt = true },
      *slowSteps() {
        waiting = true
        yield new Promise<void>(() => {})
        // Stop here so the regression fails the test instead of spinning the test runner.
      },
    }
    const t = page({ trees, building: 1, spreadsSlowWork: true })
    t.spreadSlowWork(false)
    t.regenerate()
    expect(rebuilt).toBe(true)
    expect(waiting).toBe(false)
  }, 60_000)

  /** Given up, a crossing has ended for every rebuild but its own, and a dig into the ground it left unfinished. */
  it('starts another rebuild clean after a crossing given up on the way, but not a new crossing or a dig', async () => {
    const after = async (how: 'setting' | 'crossing' | 'dig') => {
      const spread: boolean[] = []
      const t = terrain(function* () { spread.push(t.spreadsSlowWork); yield }) as ReturnType<typeof terrain> & Pick<ProceduralTerrain, 'spreadSlowWork' | 'spreadsSlowWork'> & { reshapeToken: number; serial: number }
      Object.assign(t, { reshapeToken: -1, data: { settings: {} } })
      t.spreadSlowWork(true, () => true)
      const first = t.regenerateStaged()
      comesOutAt({ x: 1, y: 2, z: 3 })
      t.spreadSlowWork(false)
      expect(t.spreadsSlowWork).toBe(true)
      if (how === 'crossing') t.spreadSlowWork(true, () => true)
      if (how === 'dig') t.reshapeToken = t.serial + 1
      const second = t.regenerateStaged()
      const armed = t.spreadsSlowWork, exit = comingOut() !== null
      await Promise.all([first, second])
      const left = t.spreadsSlowWork
      t.spreadSlowWork(false)
      expect([t.spreadsSlowWork, comingOut()]).toEqual([false, null])
      return { armed, exit, last: spread.at(-1), left }
    }
    expect(await after('setting')).toEqual({ armed: false, exit: false, last: false, left: false })
    // The new one is still under its picture at the end.
    expect(await after('crossing')).toEqual({ armed: true, exit: true, last: true, left: true })
    expect(await after('dig')).toEqual({ armed: true, exit: true, last: true, left: false })
  })

  // The far trees wait for their shaders. Not waited for, they were given up, and every tree stayed a full mesh out to the farthest.
  it('waits for what a system waits for, when it does that system\'s slow work', async () => {
    await initPhysics()
    let there = false, found = false
    const trees = { rebuild() {}, *rebuildSteps() {}, *slowSteps() { yield new Promise<void>(resolve => setTimeout(() => { there = true; resolve() }, 20)); found = there } }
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

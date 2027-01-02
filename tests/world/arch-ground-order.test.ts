/**
 * World arch (#993): one world has one arch, however a player's page came to build it.
 *
 * A page that opens straight into a world generates its ground in the constructor; one that comes
 * from another world rebuilds it, on the main thread or from the worker's heights. The first load
 * once looked for the arch before the cave openings were cut and a rebuild looked after, so two
 * players in one world could have driven at arches in two places. The first world is now built behind
 * the lobby a piece at a time, from a worker's heights or its own (#866). Every way goes through the
 * terrain's own code here, on every public world as it is played.
 */
import * as THREE from 'three/webgpu'
import { drain } from '../../src/core/sliced'
import { ARCH_OPENING_HEIGHT } from '../../src/world/arch/contract'
import { valley } from '../../src/world/creatures/alpineBig/habitat'
import { asLaid, settled } from '../../src/world/terrain/madeGround'
import { outsideArchClearing } from '../../src/world/terrain/TerrainOutcroppings'
import { planBigfoot } from '../../src/world/creatures/bigfootTrail'
import { bigfootHomeSite } from '../../src/world/creatures/bigfootHomeSite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapCoord } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { seaFloeBasins, seaLeadCount, seaLeadGreatCount, seaLeadPools } from '../../shared/seaLeadParams'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { archOnPlanet, type ArchSeat, archWorldSea, archWorldSettings, asPlayed } from '../../src/world/arch/archGround'
import { territories } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { settleDesertFlora } from '../../src/world/terrain/biomeFlora/desertLayout'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { SCULPT, setSculptSource } from '../../src/world/terrain/sculpt'
import { archGroundOf, archSite } from '../../src/world/arch/archLayout'
import type { ArchSite } from '../../src/world/arch/contract'
import { worldArch } from '../../src/world/arch/params'
import { archClearingDiscs, inArchClearing } from '../../src/world/arch/archClearing'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { LOBBY_ORBIT_HIDDEN, PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { type BootGround, terrainKey } from '../../src/world/terrain/bootTerrain'
import { applyRealHoleOpenings, serializeRealHoleState } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { applyScatter, SCATTER } from '../../src/world/terrain/scatter'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Trees } from '../../src/world/terrain/trees'
import '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'

type Ground = Pick<ProceduralTerrain, 'worldArchSite' | 'spreadSlowWork' | 'regeneratedByReshape'> & {
  listeners: Set<() => void>
  colliders: RAPIER.Collider[]; data: TerrainData; prepared: Map<string, unknown>; seed: number; sampler: HeightSampler; trees: Pick<Trees, 'rebuildSteps' | 'syncColliders'>; game: { world: RAPIER.World }
  seatWorldArch(): void; settleGround(): void; rebuildSteps(token: number): Generator<unknown>
  keepMade(data: TerrainData, settings: TerrainData['settings'], arch: ArchSeat): void
  buildSteps(boot?: BootGround): Generator<unknown>; generate(): TerrainData; unsubscribe(): void; dispose(): void
  leads: LeadKeeper; pending: boolean; building: number; spreadsSlowWork: boolean; syncIce(): void
  reseatWorldArch(): Promise<void>; regenerate(): void; offerWorldArch: ProceduralTerrain['offerWorldArch']; readonly worldArchAsOffered: boolean
}

const previous = params.snapshot('world')
beforeAll(async () => { await initPhysics() })
afterAll(() => { params.applySnapshot(previous, 'preset'); snapSeaLevel() })

const offered = PLANETS.filter(p => !LOBBY_ORBIT_HIDDEN.has(p.id)).map(p => p.id)

/** A ProceduralTerrain with only its ground: no renderer, meshes or vegetation. `fresh` stands in for the generator. */
function ground(seed: number, fresh: () => TerrainData): Ground {
  const quiet = new Proxy({}, { get: () => () => {} })
  const data = fresh()
  return Object.assign(Object.create(ProceduralTerrain.prototype), {
    seed, data, generate: fresh, lastGenerateMs: 0, sampler: new HeightSampler(data), look: quiet, game: { world: createWorld(9.81) },
    listeners: new Set(), pictures: new Set(), bloomSkin: {}, prepared: new Map(), preparing: new Map(), building: 0, serial: 0, worldArchSearch: 0, builders: new Map(), version: 0, leads: new LeadKeeper(),
    trees: { *rebuildSteps() {} }, spaceBases: { rebuild() {} }, colliderX: 0, colliderZ: 0, ice: [], iceKey: '', iceTop: -Infinity, restSurface: 0, restGround: 0,
    bodies: { sea: { kind: 'sea', liquid: 'water', frozen: false }, inland: { kind: 'inland', liquid: 'water', frozen: false } },
  }) as Ground
}

/** The first world as the lobby builds it, before its first piece. */
function firstWorld(game: object, seed: number, fresh: () => TerrainData): Ground {
  return Object.assign(new ProceduralTerrain(game as Game, seed, undefined, true) as unknown as Ground, { generate: fresh })
}

describe('world arch ground (#993)', () => {
  it('keeps solid obsidian off both approaches on Fire, including blades leaning in from the side', () => {
    const seed = 19
    applyPlanet('volcanic', seed, { source: 'preset', fresh: true, resetWorld: true })
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const page = ground(seed, () => structuredClone(sharedTerrain(seed, currentTerrainSettings(), { sealed: true })))
    try {
      const { bladeClusters, size } = page.data
      page.settleGround()
      const site = page.worldArchSite()!, [x, , z] = site.pose.p
      expect(page.data.bladeClusters).toEqual(bladeClusters!.filter(c =>
        !inArchClearing(site, wrapCoord(c.x - x, size), wrapCoord(c.z - z, size), c.radius)))
    } finally { page.game.world.free() }
  })

  it('keeps Fire\'s glass ramps out of the doorway and off both approaches', () => {
    const seed = 24 // One of its ramps lay 4 m from the opening.
    applyPlanet('volcanic', seed, { source: 'preset', fresh: true, resetWorld: true })
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const page = ground(seed, () => structuredClone(sharedTerrain(seed, currentTerrainSettings(), { sealed: true })))
    try {
      const all = page.data.fireShelves!, { size } = page.data
      page.settleGround()
      const site = page.worldArchSite()!, [x, , z] = site.pose.p
      const inWay = (s: typeof all[number]) => {
        for (let along = 0; along <= 1; along += .125) for (let across = -.5; across <= .5; across += .25) {
          const dx = s.x - along * s.length * s.dirX - across * s.width * s.dirZ - x
          const dz = s.z - along * s.length * s.dirZ + across * s.width * s.dirX - z
          if (inArchClearing(site, wrapCoord(dx, size), wrapCoord(dz, size))) return true
        }
        return false
      }
      expect(all.some(inWay)).toBe(true)
      expect(page.data.fireShelves!.some(inWay)).toBe(false)
      expect(page.data.fireShelves!.length).toBeGreaterThan(all.length / 2)
    } finally { page.game.world.free() }
  })

  it('tells a brush stroke from another planet on the same seed, which a guest on the way in may ask for alike (#1508)', () => {
    const seed = 1, stroke: boolean[] = []
    const enter = (recipe: string) => {
      applyPlanet(recipe, seed, { source: 'preset', fresh: true })
      params.set(worldArch.def.id, false, 'preset') // Their arches differ, which would tell them apart too.
      snapSeaLevel()
      return currentTerrainSettings()
    }
    const page = ground(seed, () => ({ ...sharedTerrain(seed, enter('desert'), { sealed: true }) })), { size } = page.data
    // A stroke goes on past its listeners without a pause, to the ground's own shapes.
    Object.assign(page, { colliders: [], meshes: { *updateSteps() { yield } } })
    page.listeners.add(() => stroke.push(page.regeneratedByReshape()))
    try {
      for (const recipe of ['desert', 'badlands']) {
        const settings = enter(recipe)
        page.prepared.set(terrainKey(seed, settings), { data: { ...sharedTerrain(seed, settings, { sealed: true }) }, ms: 0 })
        Object.assign(page, { building: 1, reshapeToken: 1 })
        const steps = page.rebuildSteps(1)
        steps.next()
        steps.return(undefined)
        expect(page.data.settings, recipe).toEqual(settings)
      }
      expect(page.data.size).toBe(size)
      expect(stroke).toEqual([true, false])
    } finally { page.game.world.free() }
  }, 60_000)

  it('keeps the same trees, desert plants and lizard runs when the sea moves the ring during a dig', async () => {
    const seed = 1, recipe = 'desert'
    applyPlanet(recipe, seed, { source: 'preset', fresh: true })
    params.set(worldArch.def.id, true, 'preset')
    params.set('terrain.treeCover', 1, 'preset')
    params.set(worldLavaAltitude.def.id, 27, 'preset')
    snapSeaLevel()
    const settings = currentTerrainSettings()
    const fresh = () => ({ ...sharedTerrain(seed, settings, { sealed: true }) })
    const resident = ground(seed, fresh), visitor = ground(seed, fresh)
    const sculpt = [{ t: SCULPT.carve, x: 210, z: 330, r: 16, a: 5 }]
    // Let the real request decide whether to ask for the original ground too.
    async function dig(page: Ground, lowerSea = false) {
      const worker = Object.assign(new EventTarget(), {
        postMessage({ key, arch, made }: { key: string; arch?: ArchSeat; made?: boolean }) {
          if (!arch) return // The old worker also hears when its cave job ends.
          const data = generateTerrain(seed, settings, { sculpt, made, arch: archOnPlanet(arch) })
          if (data.made) asPlayed(data.made)
          if (lowerSea) params.set(worldLavaAltitude.def.id, 0, 'preset')
          worker.dispatchEvent(new MessageEvent('message', { data: { key, data } }))
        },
      })
      Object.assign(page, { worker, building: 1, reshapeToken: 1 })
      const steps = page.rebuildSteps(1)
      await steps.next().value
      steps.next()
      steps.return(undefined)
      const data = page.data.made!
      const water = (x: number, z: number, world: TerrainData) => lavaSurfaceAt(world.lava, x, z, 0)
      const { layout, space } = drain(settleDesertFlora(page.sampler, water))
      const courts = drain(territories({ data, sampler: new HeightSampler(data), desertPlants: space,
        liquidHeightAt: (x, z) => water(x, z, data) }))
      return { site: data.worldArch, trees: data.trees, plants: layout.sites, courts }
    }
    setSculptSource(() => sculpt)
    try {
      const late = await dig(resident, true)
      const corrected = await dig(resident), joined = await dig(visitor)
      expect(late.site).not.toEqual(joined.site)
      expect(joined.courts.length).toBeGreaterThan(0)
      expect(corrected).toEqual(joined)
    } finally {
      setSculptSource(null)
      resident.game.world.free()
      visitor.game.world.free()
    }
  }, 60_000)

  it('returns the same firs when the ring moves for a resident and a newcomer, except the one felled', () => {
    const seed = 373048, recipe = 'alpine', world = { recipe, seed }
    applyPlanet(recipe, seed, { source: 'preset', fresh: true })
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const original = asPlayed(generateTerrain(seed, archWorldSettings(world)))
    const seat = { recipe, sea: archWorldSea(world) }
    const other = { recipe, sea: { ...seat.sea, level: seat.sea.level + 1 } }
    const site = archSite(archGroundOf(original, archWorldSea(world)), recipe, seed)
    // The two firs between the pad and the ring. Move the ring away without changing their ground.
    const moved: ArchSite = { ...site, pose: { ...site.pose, p: [site.pose.p[0] + 300, site.pose.p[1], site.pose.p[2]] } }
    const firs = ({ trees }: TerrainData) => [351, 358].map(z => trees.some((x, i) =>
      i % TREE_STRIDE === 0 && Math.abs(x + 860) < 1 && Math.abs(trees[i + 2] - z) < 1))
    const fresh = () => ({ ...original, worldArch: site })
    const resident = ground(seed, fresh), visitor = ground(seed, fresh)
    function rebuild(page: Ground, ring: ArchSite, fell: boolean) {
      // The worker omits the original forest when the resident already has it for this sea.
      page.data = { ...original, worldArch: ring, shaped: true, made: page === visitor ? { ...original } : undefined }
      page.keepMade(page.data, original.settings, ring === site ? seat : other)
      if (fell) applyScatter(page.data, [{ x: -860, z: 351, k: SCATTER.clear, r: 1, d: 1, s: 1 }])
      page.seatWorldArch()
      return firs(page.data)
    }
    try {
      expect(firs(original)).toEqual([true, true])
      resident.keepMade(resident.data, original.settings, seat)
      resident.seatWorldArch()
      expect(firs(resident.data)).toEqual([false, false])
      expect(rebuild(resident, moved, false)).toEqual([true, true])
      expect(rebuild(resident, site, true)).toEqual([false, false])
      expect(rebuild(visitor, site, true)).toEqual([false, false])
      expect(rebuild(resident, moved, true)).toEqual([false, true])
      expect(rebuild(visitor, moved, true)).toEqual([false, true])
      expect(firs(resident.data.made!)).toEqual([true, true])
      expect(resident.data.made!.trees).toEqual(visitor.data.made!.trees)
      expect(resident.data.trees).toEqual(visitor.data.trees)
      expect(resident.data.treeOriginalSlots).toEqual(visitor.data.treeOriginalSlots)
      expect(resident.data.archTreeRows).toEqual(visitor.data.archTreeRows)
    } finally {
      resident.game.world.free()
      visitor.game.world.free()
    }
  }, 60_000)

  it('keeps the same bears, Bigfoot walk and home for a resident and a visitor after a dig', () => {
    // The approach clips the edge of a redwood grove. A distant stroke leaves the grove alone.
    const seed = 1, recipe = 'alpine'
    applyPlanet(recipe, seed, { source: 'preset', fresh: true })
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const original = sharedTerrain(seed, archWorldSettings({ recipe, seed }), { sealed: true })
    const site: ArchSite = { pose: { p: [88, ARCH_OPENING_HEIGHT / 2 + 1, -907], n: [0, 0, 1], up: [0, 1, 0] }, groundY: 0, wet: false }
    const discs = archClearingDiscs(site)
    const clear = (x: number, z: number, r: number) => discs.every(d => Math.hypot(x - d.x, z - d.z) > d.radius + r)
    const plan = (data: TerrainData) => {
      const ctx = { data, sampler: new HeightSampler(data), clear }
      const trail = planBigfoot(ctx)!
      const home = drain(bigfootHomeSite(trail, data))!
      const paths = trail.member.legs.map(({ path }) => [path.x, path.z])
      return { bears: valley(ctx, true).bears, paths, log: home.log }
    }
    const resident = ground(seed, () => ({ ...original, worldArch: site }))
    const newcomer = ground(seed, () => ({ ...original, worldArch: site, made: { ...original } }))
    try {
      const before = valley({ data: original, sampler: new HeightSampler(original), clear }, true).bears
      resident.seatWorldArch()
      newcomer.seatWorldArch()
      const first = plan(resident.data), later = plan(newcomer.data.made!)
      expect(first.bears).toBeDefined()
      expect(first.bears).toEqual(before)
      expect(later).toEqual(first)
    } finally {
      resident.game.world.free()
      newcomer.game.world.free()
    }
  }, 60_000)

  it('keeps the same bear walk when a player builds over an original cliff near the family', () => {
    const world = { recipe: 'alpine', seed: 1 }
    const data = sharedTerrain(world.seed, archWorldSettings(world), { sealed: true })
    const sampler = new HeightSampler(data), site = archSite(archGroundOf(data, archWorldSea(world)), world.recipe, world.seed)
    // A wall across the first possible bear walk sends the family to another clearing.
    const first = valley({ data, sampler }, true).bears!
    const x = first.x + 8 * first.dx, z = first.z + 8 * first.dz
    const walls = [{ x, z, y: sampler.heightAt(x, z), radius: 3, sx: 5, sz: 5 }]
    const home = (rocks: typeof walls) => valley({
      data, sampler, clear: (a, b, r) => asLaid(rocks).every(p => Math.hypot(p.x - a, p.z - b) > p.radius + r),
    }, true).bears
    const resident = home(outsideArchClearing(walls, site, data.size))
    // A player builds over the wall. A visitor must still find the family's original walk.
    const shaped = new HeightSampler({ ...data, made: data, built: [{ x, z, x2: x, z2: z, r: 4 }] })
    const left = settled(shaped, 'cliffs', walls, 0)
    const visitor = home(outsideArchClearing(left, site, data.size))
    expect(left).toHaveLength(0)
    expect(resident).toBeDefined()
    expect(resident).not.toEqual(first)
    expect(visitor).toEqual(resident)
  }, 60_000)

  it('reserves the way on the original banks that choose the lizards’ courts after a saved dig', () => {
    const seed = canonicalSeed('desert')
    applyPlanet('desert', seed, { source: 'preset', fresh: true })
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const made = structuredClone(sharedTerrain(seed, currentTerrainSettings(), { sealed: true }))
    const page = ground(seed, () => ({ ...structuredClone(made), made }))
    page.settleGround()
    const site = page.worldArchSite()!
    const taken = structuralOccupancy(made)
    for (const { x, z } of archClearingDiscs(site)) expect(taken.overlaps(x, z, 4)).toBe(true)
  })

  it('ice: a cancelled crossing leaves no new ground, a finished one has the same ice and solids as a whole rebuild', () => {
    const seed = canonicalSeed('ice')
    applyPlanet('ice', seed, { source: 'preset', fresh: true })
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const settings = currentTerrainSettings()
    const fresh = () => structuredClone(sharedTerrain(seed, settings, { sealed: true }))
    const whole = ground(seed, fresh), staged = ground(seed, fresh)
    whole.rebuildSteps(0).next()
    const data = fresh(), holes = applyRealHoleOpenings(data)!
    data.worldArch = whole.worldArchSite()
    staged.prepared.set(terrainKey(seed, settings), { data, seam: 0, ms: 1, realHoles: serializeRealHoleState(holes) })
    const world = staged.game.world
    const floor = world.createCollider(RAPIER.ColliderDesc.cuboid(50, 1, 50).setTranslation(0, -1, 0))
    staged.colliders = [floor]
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(1), body)
    world.step()
    body.sleep()
    const height = body.translation().y
    const onOldGround = () => {
      world.step()
      expect(floor.isEnabled()).toBe(true)
      expect(body.isSleeping()).toBe(true)
      expect(body.translation().y).toBe(height)
    }
    staged.building = 1
    staged.spreadSlowWork(true, () => true)
    const cancelled = staged.rebuildSteps(1)
    const old = staged.data
    while (world.colliders.len() === 2 && !cancelled.next().done) onOldGround()
    expect(world.colliders.len()).toBeGreaterThan(2)
    expect(staged.data).toBe(old)
    world.forEachCollider(c => { if (c !== floor && !c.parent()) expect(c.isEnabled()).toBe(false) })
    staged.spreadSlowWork(false)
    expect(world.colliders.len()).toBe(2)
    onOldGround()
    cancelled.return(undefined)

    staged.spreadSlowWork(true, () => true)
    const crossing = staged.rebuildSteps(1)
    while (!crossing.next().done && staged.data === old) onOldGround()
    expect(floor.isValid()).toBe(false)
    world.removeRigidBody(body)
    const solids = (page: Ground) => {
      const list: number[][] = []
      page.game.world.forEachCollider(c => {
        const { x, y, z } = c.translation()
        expect(c.isEnabled()).toBe(true)
        list.push([c.shapeType(), x, y, z])
      })
      return list.sort()
    }
    expect(staged.data).toBe(data)
    expect(staged.worldArchSite()).toEqual(whole.worldArchSite())
    expect(staged.leads.tops?.every((height, i) => height === whole.leads.tops?.[i])).toBe(true)
    expect(solids(staged)).toEqual(solids(whole))
    crossing.return(undefined)
    world.free()
    whole.game.world.free()
  }, 60_000)

  it.each(offered)('%s: the arch stands in one place on first load, on a rebuild and from the worker', recipe => {
    const seed = canonicalSeed(recipe)
    applyPlanet(recipe, seed, { source: 'preset', fresh: true })
    params.set('world.spaceBases', 2, 'preset')
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const settings = currentTerrainSettings()
    const fresh = () => structuredClone(sharedTerrain(seed, settings, { sealed: true }))

    // As the constructor does it.
    const page = ground(seed, fresh)
    page.settleGround()
    const first = page.worldArchSite() as ArchSite
    expect(first).not.toBeNull()

    // The same page rebuilds the same world on the main thread.
    page.rebuildSteps(0).next()
    expect(page.worldArchSite()).toEqual(first)

    // And takes the worker's heights, with the openings already cut (terrainWorker.ts).
    const made = fresh(), holes = applyRealHoleOpenings(made)
    page.prepared.set(terrainKey(seed, settings), { data: made, seam: 0, ms: 1, ...(holes ? { realHoles: serializeRealHoleState(holes) } : {}) })
    page.rebuildSteps(0).next()
    expect(page.prepared.size).toBe(0)
    expect(page.worldArchSite()).toEqual(first)

    // So does the first world behind the lobby, from the worker asked at the start of the page or without one.
    const boot = fresh(), cut = applyRealHoleOpenings(boot)
    const asked: BootGround = { key: terrainKey(seed, settings), worker: undefined, result: { data: boot, seam: 0, ms: 1, ...(cut ? { realHoles: serializeRealHoleState(cut) } : {}) } }
    for (const from of [asked, undefined]) {
      const lobby = firstWorld({ time: 0 }, seed, fresh)
      lobby.buildSteps(from).next()
      lobby.unsubscribe()
      expect(lobby.data === boot, 'the worker\'s ground is the one taken').toBe(from === asked)
      expect(lobby.worldArchSite()).toEqual(first)
    }

    // And takes the place the far view's worker found, which is that same one: the far view's own
    // steps to it, by the settings and the sea that world's recipe names.
    const there = { recipe, seed }
    const found = archSite(archGroundOf(asPlayed(fresh()), archWorldSea(there)), recipe, seed)
    expect(found).toEqual(first)
    page.offerWorldArch(recipe, seed, archWorldSettings(there), archWorldSea(there), found)
    page.rebuildSteps(0).next()
    expect(page.worldArchSite()).toBe(found)
  }, 60_000)

  /**
   * The place found for a world as its recipe has it is not the place in a room whose host has moved
   * the sea or the ground. Taken there, two players in one room would drive at two arches. Nor is that
   * room's ground the one in the picture: a driver let go on it would drive over what they do not see,
   * and one let go before it is built would have the ground change under them. Nor is a frozen sea with open
   * water in it, which the picture shows whole: they would drive in. So this room's sea has none.
   */
  it('ice: a place found for the recipe is not taken in a room with another sea or another ground', () => {
    const seed = canonicalSeed('ice'), there = { recipe: 'ice', seed }
    applyPlanet('ice', seed, { source: 'preset', fresh: true })
    params.set('world.spaceBases', 2, 'preset')
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    let made = seed
    const fresh = () => structuredClone(sharedTerrain(made, currentTerrainSettings(), { sealed: true }))
    const water = [seaLeadCount, seaLeadPools, seaLeadGreatCount, seaFloeBasins].map(({ def: { id }, value }) => ({ id, value }))
    for (const { id } of water) params.set(id, 0, 'preset')
    const page = ground(seed, fresh), wrong = { pose: { p: [1, 2, 3], n: [0, 0, 1], up: [0, 1, 0] }, groundY: 0, wet: false } as ArchSite
    const taken = () => {
      const steps = page.rebuildSteps(0)
      steps.next()
      // Nobody is let go on ground whose bases do not stand yet: they are in the picture.
      expect(page.worldArchAsOffered).toBe(false)
      steps.next()
      return page.worldArchSite() === wrong
    }
    expect(page.worldArchAsOffered).toBe(false)
    page.offerWorldArch('ice', seed, archWorldSettings(there), archWorldSea(there), wrong)
    expect(taken()).toBe(true)
    expect(page.worldArchAsOffered).toBe(true)

    const level = worldLavaAltitude.value as number, frozen = params.get('world.seaFrozen')!.value
    for (const [id, value, back] of [[worldLavaAltitude.def.id, level + 6, level], ['world.seaFrozen', !frozen, frozen], ['world.spaceBases', 1, 2]] as const) {
      params.set(id, value, 'preset'); snapSeaLevel()
      // Asked for and not built yet, then built.
      expect(page.worldArchAsOffered, id).toBe(false)
      expect(taken(), id).toBe(false)
      expect(page.worldArchAsOffered, id).toBe(false)
      params.set(id, back, 'preset'); snapSeaLevel()
      expect(taken(), id).toBe(true)
      expect(page.worldArchAsOffered, id).toBe(true)
    }
    for (const { id, value } of water) params.set(id, value, 'preset')
    page.syncIce()
    expect(page.worldArchAsOffered, 'open water').toBe(false)
    made = page.seed = seed + 1
    expect(page.worldArchAsOffered, 'another seed').toBe(false)
    expect(taken(), 'another seed').toBe(false)
    expect(page.worldArchAsOffered, 'another seed').toBe(false)
  }, 60_000)

  /**
   * The settings of the world ahead are in force a moment before its ground (#993), and planning the open water in its ice
   * takes tens of milliseconds. It was planned for the ground being left, for the new one, and in the next step for the new
   * one again: three stops in the picture of a crossing to Ice where there need be one.
   */
  it('ice: a crossing plans its open water once, for the ground it comes to', () => {
    const seed = canonicalSeed('ice')
    applyPlanet('ice', seed, { source: 'preset', fresh: true })
    params.set('world.seaFrozen', false, 'preset')
    snapSeaLevel()
    const page = ground(seed + 1, () => structuredClone(sharedTerrain(seed + 1, currentTerrainSettings(), { sealed: true })))
    page.syncIce()
    expect(page.leads.plan.count).toBe(0)
    const plans: number[] = [], { sync } = page.leads
    page.leads.sync = function (this: LeadKeeper, ...args) { const anew = sync.apply(this, args); if (anew) plans.push(args[0].seed); return anew }

    page.spreadsSlowWork = true
    page.pending = true
    params.set('world.seaFrozen', true, 'preset')
    snapSeaLevel()
    page.syncIce()
    page.pending = false
    page.building = 1
    page.syncIce()
    expect(plans).toEqual([])

    const settings = currentTerrainSettings()
    page.seed = seed
    page.prepared.set(terrainKey(seed, settings), { data: structuredClone(sharedTerrain(seed, settings, { sealed: true })), seam: 0, ms: 1 })
    page.rebuildSteps(1).next()
    page.syncIce()
    expect(plans).toEqual([page.data.seed])
    expect(page.leads.plan.count).toBeGreaterThan(0)
  }, 60_000)

  /**
   * A rebuild spread over frames swaps the ground first and plants the forest many frames later. The
   * old world's trunks once stayed solid on the new ground all that time, and the new ones were not:
   * a vehicle that drives on over new ground would strike what is not there and pass through what is.
   */
  it('alpine: the trunks change in the same step as the ground they stand on', () => {
    const seed = canonicalSeed('alpine')
    applyPlanet('alpine', seed, { source: 'preset', fresh: true })
    params.set('world.spaceBases', 2, 'preset')
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    let made = seed
    const fresh = () => structuredClone(sharedTerrain(made, currentTerrainSettings(), { sealed: true }))
    /** A page on that ground with its trunks sorted and nothing planted: a forest takes seconds to draw. */
    const wooded = () => {
      const page = ground(made, fresh)
      page.settleGround()
      page.sampler.data = { ...page.data, trees: new Float32Array(0) }
      const trees = page.trees = new Trees(new THREE.Scene(), page.sampler, new THREE.PerspectiveCamera(), page.game.world)
      page.sampler.data = page.data
      trees.rebuildSteps().next()
      return page
    }
    /** Every trunk solid round (x, z), as text: upright posts with a cone on top, and fallen logs (trees.ts `treeSolidsOf`). */
    const { Capsule, Cone, Cylinder } = RAPIER.ShapeType, wood: readonly RAPIER.ShapeType[] = [Capsule, Cone, Cylinder]
    const trunks = (page: Ground, x: number, z: number) => {
      const at: string[] = []
      page.trees.syncColliders(x, z)
      page.game.world.forEachCollider(c => { if (wood.includes(c.shape.type)) { const p = c.translation(); at.push([p.x, p.y, p.z].map(v => v.toFixed(2)).join(' ')) } })
      return at.sort()
    }
    const page = wooded(), old = page.data.trees
    expect(trunks(page, old[0], old[2])).not.toEqual([])

    made = page.seed = seed + 1
    page.rebuildSteps(0).next()
    const later = wooded(), there = later.data.trees
    expect(trunks(later, there[0], there[2])).not.toEqual([])
    expect(trunks(page, there[0], there[2])).toEqual(trunks(later, there[0], there[2]))
  }, 60_000)

  /**
   * A host may raise, freeze or thaw the sea in play, and the arch's place depends on it. The map's
   * mark once moved without the stone, and a player who joined later found the arch elsewhere.
   */
  it.each([[15, false], [15, true], [6, false], [-12, true]])('ice, the sea set to %i m, frozen %s: the arch stands where a later player finds it', async (level, frozen) => {
    const seed = canonicalSeed('ice')
    applyPlanet('ice', seed, { source: 'preset', fresh: true })
    params.set('world.spaceBases', 2, 'preset')
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const fresh = () => structuredClone(sharedTerrain(seed, currentTerrainSettings(), { sealed: true }))
    const page = ground(seed, fresh)
    page.settleGround()
    const before = page.worldArchSite()
    let rebuilds = 0
    page.regenerate = () => { rebuilds++; page.rebuildSteps(0).next() }

    // The host's hand passes over another level on the way: the search that began there must not have the last word.
    const looks = [level + 3, level].map(at => {
      params.set(worldLavaAltitude.def.id, at, 'preset')
      params.set('world.seaFrozen', frozen, 'preset')
      snapSeaLevel()
      return page.reseatWorldArch()
    })
    await Promise.all(looks)
    await Promise.resolve()

    const later = ground(seed, fresh)
    later.settleGround()
    expect(page.worldArchSite()).toEqual(later.worldArchSite())
    // The world is built again only for an arch that moves.
    expect(rebuilds).toBe(JSON.stringify(before) === JSON.stringify(later.worldArchSite()) ? 0 : 1)
  }, 60_000)

  /**
   * The first world goes up a piece at a time behind a lobby in use, and nothing hears the sea move until it
   * stands. A sea raised meanwhile left the arch where a player who joins later does not find it. The one test
   * here that builds a whole world: the fault lies between the first piece and the last.
   */
  it('ice: the sea is raised while the first world goes up, and the arch is looked at once more when it stands', async () => {
    const seed = canonicalSeed('ice')
    applyPlanet('ice', seed, { source: 'preset', fresh: true })
    params.set('world.spaceBases', 0, 'preset')
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const fresh = () => structuredClone(sharedTerrain(seed, currentTerrainSettings(), { sealed: true }))
    const page = firstWorld({
      scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(60, 1, 0.1, 20000), world: createWorld(9.81), canvas: {}, input: { state: emptyInput() },
      renderer: { toneMappingExposure: 1, backend: {} }, time: 0, tick: 0, coveredIdle: false, worldDrawDue: () => false,
      add: (system: unknown) => system, remove: (system: { dispose?(): void }) => system.dispose?.(),
    }, seed, fresh)
    let rebuilds = 0
    page.regenerate = () => { rebuilds++ }
    let searched: Promise<void> | undefined
    const reseat = page.reseatWorldArch.bind(page)
    page.reseatWorldArch = () => (searched = reseat())
    const pieces = page.buildSteps()
    pieces.next()
    const before = page.worldArchSite()

    // Over the ground the arch stands on, so that it has to move.
    params.set(worldLavaAltitude.def.id, Math.ceil(before!.groundY) + 2, 'preset')
    snapSeaLevel()
    while (!pieces.next().done) { /* The rest of the world. */ }
    await searched

    const later = ground(seed, fresh)
    later.settleGround()
    expect(later.worldArchSite()).not.toEqual(before)
    expect(rebuilds).toBe(1)
    page.dispose()
  }, 120_000)
})

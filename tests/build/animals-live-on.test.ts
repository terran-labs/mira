/**
 * What a brush stroke leaves of a world's animals (#542).
 *
 * The bug this catches: every stroke on Glacial made the Yeti family, their camp and the polar bears again, sculpted
 * from nothing and painted with new materials. The picture stood still for half a second a stroke while they were
 * built, and again while the graphics card built shaders for them.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { wrapCoord, wrapDistance } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import { ALPINE_BIG_CAST } from '../../src/world/creatures/alpineBig'
import { Arrival } from '../../src/world/creatures/arrival'
import type { BigfootTrail } from '../../src/world/creatures/bigfootTrail'
import { besideResidents, createCast, reshapeCast, reshapeCastSteps, type CastHandle } from '../../src/world/creatures/cast'
import { DRYLAND_HOME } from '../../src/world/creatures/drylandFauna/plan'
import { homeOf, type HomeRecipe } from '../../src/world/creatures/home'
import type { IceFaunaHandle } from '../../src/world/creatures/iceFauna'
import { holding, keepsake, Keepsakes } from '../../src/world/creatures/keepsakes'
import { MIRE_HOME } from '../../src/world/creatures/mireFauna/bank'
import { MONK_SEALS, type MonkFamily } from '../../src/world/creatures/monkSeals'
import type { TropicSeaPlan } from '../../src/world/creatures/seaFauna/world'
import { TROPIC_SHORE_BIRDS } from '../../src/world/creatures/tropicBirds'
import type { Shore } from '../../src/world/creatures/tropicBirds/shore'
import { TORTOISES } from '../../src/world/creatures/volcanicFauna/plan'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { headlightAnimals } from '../../src/world/creatures/worldFauna/coatLight'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { fireBaseGround, fireLaid, fireSites, FIRE_BANK_MARGIN } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { forestOccupancy } from '../../src/world/terrain/forest'
import type { GenerateOptions, TerrainData } from '../../src/world/terrain/generate'
import { NotingSampler, changedGround, type GroundTiles } from '../../src/world/terrain/groundTiles'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import type { MireFlora } from '../../src/world/terrain/mireFlora/MireFlora'
import { mireLaid, mirePlants } from '../../src/world/terrain/mireFlora/planting'
import { shapeOpenGround } from './homeGround'
import { sharedTerrain } from '../world/sharedTerrain'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { SCULPT, setSculptSource, type SculptStamp } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { forEachWildlifeMark, type WildlifeMark } from '../../src/world/wildlifeMarks'

/** Everything handed over to be freed in the renderer, with what hung on it at that moment. */
const retired = vi.hoisted(() => new Set<unknown>())
vi.mock('../../src/core/retire', async original => {
  const real = await original<typeof import('../../src/core/retire')>()
  return { ...real, retire: (...roots: Parameters<typeof real.retire>) => { for (const root of roots) root?.traverse(node => { retired.add(node) }) } }
})
beforeEach(() => retired.clear())

type Spot = { x: number; z: number }
const NOON = 1_800_000_000
afterEach(() => setDayClock(() => Date.now() / 1000))

/** A world as the animals are given it, and shaped by `shape` the way the terrain does it: one ground, which follows the world. */
function world(planet: string, seed: number) {
  setDayClock(() => NOON)
  applyPlanet(planet, seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  // Every shaped world of one planet holds the same made one, as in the game: what is known of that is worked out once.
  const base = sharedTerrain(seed, currentTerrainSettings())
  let made: TerrainData | undefined
  const make = (how?: GenerateOptions): TerrainData => {
    const data = shapeOpenGround(base, how, made)
    if (!made) made = data
    return data
  }
  const ground = new NotingSampler(make()), sea = worldLavaAltitude.value, leads = new LeadKeeper()
  leads.sync(ground.data, 1, planet === 'ice')
  const water = (x: number, z: number, of: TerrainData) => lavaSurfaceAt(of.lava, wrapCoord(x, of.size), wrapCoord(z, of.size), sea)
  /** `scene`: one of its own for another player. */
  const context = (scene = new THREE.Scene(), sampler = ground): WorldFaunaContext => {
    const { data } = sampler, forest = forestOccupancy(data), { liquid, banks } = fireBaseGround(sampler)
    const asMade = planet === 'volcanic' ? { plants: fireLaid(sampler).map(fireFootprint) } : undefined
    const flora = asMade ? { plants: data.made ? fireSites(sampler, liquid, banks, FIRE_BANK_MARGIN).map(fireFootprint) : asMade.plants, asMade }
      : planet === 'swamp' ? { grove: { waterAt: water, grottos: [], ...mirePlants(sampler, water, []) }, asMade: { grove: { waterAt: water, grottos: [], ...mireLaid(sampler, water, []) } } } : {}
    const game = { scene, camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game
    return {
      data, game, sampler, leads: leads.plan, clear: (x, z, r) => { sampler.note(x, z); return !forest.overlaps(x, z, r) },
      liquidHeightAt: (x, z) => { sampler.note(x, z); return water(x, z, data) }, ...flora,
    }
  }
  const stroke = (t: number, at: Spot, r: number, a: number) => {
    const old = ground.data, x = wrapCoord(at.x, old.size), z = wrapCoord(at.z, old.size)
    ground.data = make({ sculpt: [{ t, x, z, r, a }] } as unknown as GenerateOptions)
    return changedGround(old, ground.data)!
  }
  return { ground, context, stroke }
}

/** Every mesh of the animals, and what it is made of. */
function meshes(scene: THREE.Object3D) {
  const out: THREE.Mesh[] = []
  scene.traverse(node => { if ((node as THREE.Mesh).isMesh) out.push(node as THREE.Mesh) })
  return out
}

/** Who is in a scene, by name. A family that was made again stands last in it, and that is no difference anybody sees. */
const families = (scene: THREE.Scene) => [...scene.children].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)

/** Those that were sculpted: the animals' own bodies, without the hidden triangle each family is warmed up with. */
const bodiesOf = (scene: THREE.Scene) => families(scene).flatMap(meshes).filter(m => (m as unknown as THREE.SkinnedMesh).isSkinnedMesh && !m.name.endsWith('warm-up'))

/** What was sculpted under each name, in order. */
function shapesByName(all: THREE.Mesh[]) {
  const out = new Map<string, ArrayLike<number>[]>()
  for (const { name, geometry } of all) out.set(name, [...out.get(name) ?? [], geometry.attributes.position.array])
  return out
}

/** How everything in a scene stands, with somebody `at` a place beside a home, after a while there. */
function seen(cast: CastHandle, { game }: WorldFaunaContext, at: Spot, y: number) {
  const { scene, camera } = game, out: { name: string; visible: boolean; at: number[] }[] = []
  let clock = NOON
  setDayClock(() => clock)
  for (let k = 0; k < 6; k++) {
    clock += k ? .4 : 97
    camera.position.set(at.x + 11, y + 3, at.z)
    camera.updateMatrixWorld()
    cast.update(clock - NOON)
  }
  scene.updateMatrixWorld(true)
  // What is hidden keeps whatever pose it had: it is posed as it comes into view.
  const look = (node: THREE.Object3D) => {
    const { name, visible } = node
    out.push({ name, visible, at: visible ? node.matrixWorld.elements.map(v => Math.round(v * 1000) / 1000 + 0) : [] })
    if (visible) node.children.forEach(look)
  }
  families(scene).forEach(look)
  setDayClock(() => NOON)
  return out
}

const home = <T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>) => homeOf({ ...ctx, arrival: new Arrival(ctx.data, ctx.sampler, ctx.clear) }, recipe).plan
const HOMES: [string, number, (ctx: WorldFaunaContext, cast: CastHandle) => Spot | undefined][] = [
  ['ice', 6, (_, cast) => cast.glacial!.plans.gathering?.hearth],
  // One bear family alone: the camp and the other bears are planned out of what was found before.
  ['ice', 6, (_, cast) => cast.glacial!.plans.bears.find(Boolean)],
  ['alpine', 6, (_, cast) => cast.alpine!.creatures.groups[0].stops[0]],
  ['volcanic', 7, ctx => home(ctx, TORTOISES)?.groups[0].stops[0]],
  ['desert', 5, ctx => home(ctx, DRYLAND_HOME)],
  ['badlands', 5, ctx => home(ctx, DRYLAND_HOME)],
  ['swamp', 5, ctx => home(ctx, MIRE_HOME)?.bank],
]

it.each(HOMES)('makes the animals of %s %i again out of what they were, when their home is dug away', (planet, seed, homeIn) => {
  const { ground, context, stroke } = world(planet, seed), scene = new THREE.Scene(), keep = new Keepsakes()
  const cast = createCast(context(scene), undefined, keep)!, lived = homeIn(context(), cast)!, was = meshes(scene)
  const paint = new Map(was.flatMap(({ material }) => [material].flat().map(m => [m, m.version] as const))), shapes = new Set(was.map(m => m.geometry))
  const moved = stroke(SCULPT.carve, lived, 24, 9)
  expect(moved.has(lived.x, lived.z), 'the ground at home moved').toBe(true)
  const now = context(scene), next = reshapeCast(cast, now, asked => !moved.meets(asked), keep)!
  expect(next).not.toBe(cast)
  // A new material has a new shader, whatever it says, and a changed one builds its own again. In play that is a frozen picture.
  const skinned = bodiesOf(scene)
  expect(skinned.length).toBeGreaterThan(5)
  for (const { name, material } of meshes(scene)) for (const m of [material].flat()) expect(paint.get(m), `what ${name} is painted with, as it was`).toBe(m.version)
  for (const { name, geometry } of skinned) expect(shapes.has(geometry), `${name} was sculpted again`).toBe(true)
  // What is no longer there was given back to the renderer, which held it, its bones and its buffers for as long as the page is open.
  const here = new Set(meshes(scene))
  expect(was.filter(mesh => !here.has(mesh) && !retired.has(mesh)).map(mesh => mesh.name), 'left behind in the renderer').toEqual([])
  // And they are what somebody who joins now meets: nothing of the old place is left on them.
  const theirs = context(), joined = createCast(theirs)!, at = homeIn(theirs, joined) ?? lived, y = ground.heightAt(at.x, at.z)
  expect(seen(next, now, at, y)).toEqual(seen(joined, theirs, at, y))
  // Glacial's bears, Alpine's lake and its elk lie too far off to be shown from there.
  for (const far of [...joined.glacial?.plans.bears ?? [], joined.alpine?.freshwater?.loonHome, joined.elk?.valley.sites.elk]) if (far) {
    const high = ground.heightAt(far.x, far.z)
    expect(seen(next, now, far, high), `from ${Math.round(far.x)}, ${Math.round(far.z)}`).toEqual(seen(joined, theirs, far, high))
  }
  // Several share a name, the near and the far body of one animal for instance: those are compared in their order.
  const sculpted = shapesByName(bodiesOf(theirs.game.scene)), again = shapesByName(skinned)
  for (const [name, bodies] of again) expect(bodies, name).toEqual(sculpted.get(name))
  joined.dispose()
  next.dispose()
  keep.dispose()
}, 120_000)

it('keeps every elk and bear on the map while a distant deer meadow is reshaped', () => {
  const { ground, context, stroke } = world('alpine', 373048), scene = new THREE.Scene(), keep = new Keepsakes()
  const marks = () => {
    const out: WildlifeMark[] = []
    forEachWildlifeMark(mark => { if (mark.kind === 'elk' || mark.kind === 'bear') out.push({ ...mark }) })
    return out
  }
  let cast = createCast(context(scene), [ALPINE_FAUNA_RECIPE, ALPINE_BIG_CAST], keep)!
  try {
    const deer = cast.alpine!, { plan, elk, bears } = cast.elk!.valley, before = marks()
    for (const group of [elk, bears]) {
      expect(group).toBeGreaterThanOrEqual(0)
      const herd = plan.groups[group]
      expect(before.filter(m => m.groupId === herd.id)).toHaveLength(herd.members.length)
    }
    const stops = plan.groups.flatMap(g => g.stops)
    const away = deer.creatures.groups.flatMap(g => g.stops).find(p =>
      stops.every(q => wrapDistance(p.x, p.z, q.x, q.z, ground.data.size) > 64))
    expect(away).toBeDefined()
    const moved = stroke(SCULPT.carve, away!, 24, 9)
    cast = reshapeCast(cast, context(scene), asked => !moved.meets(asked), keep)!
    expect(cast.alpine).not.toBe(deer)
    // The room clock is fixed. A replacement must have its positions even before the next draw.
    expect(marks()).toEqual(before)
    for (const t of [1 / 60, 2 / 60]) {
      cast.update(t)
      expect(marks()).toEqual(before)
    }
    const valley = cast.elk!, den = valley.valley.sites.bears!
    const dug = stroke(SCULPT.carve, den, 20, 9)
    cast = reshapeCast(cast, context(scene), asked => !dug.meets(asked), keep)!
    expect(cast.elk).toBe(valley)
    expect(marks()).toEqual(before.filter(m => m.kind === 'elk'))
    expect(cast.whereabouts('black-bear', 0)).toBeUndefined()
  } finally {
    cast.dispose()
    keep.dispose()
  }
  expect(marks()).toEqual([])
}, 60_000)

// The bug this catches: the elk and the bears only plan again beside the deer, with the bodies they have, and looked over their whole
// valley in one step for it: a tenth of a second on a fast computer (#1580).
it('looks over the valley of the elk a little at a time once the deer have moved', () => {
  const { context, stroke } = world('alpine', 373048), scene = new THREE.Scene(), keep = new Keepsakes()
  let cast = createCast(context(scene), [ALPINE_FAUNA_RECIPE, ALPINE_BIG_CAST], keep)!, asks = 0
  try {
    const deer = cast.alpine!, [{ x, z }] = cast.living[0].member.ways!(), moved = stroke(SCULPT.raise, { x, z }, 14, 3)
    const read = HeightSampler.prototype.heightAt
    const looks = vi.spyOn(HeightSampler.prototype, 'heightAt').mockImplementation(function (this: HeightSampler, ...at) {
      asks++
      return read.apply(this, at)
    })
    const steps = reshapeCastSteps(cast, context(scene), asked => !moved.meets(asked), keep), theirs: number[] = []
    for (;;) {
      const settled = cast.living[0].member !== deer
      asks = 0
      const step = steps.next()
      if (settled) theirs.push(asks)
      if (step.done) { cast = step.value!; break }
    }
    looks.mockRestore()
    expect(cast.alpine).not.toBe(deer)
    const all = theirs.reduce((a, b) => a + b, 0), most = Math.max(...theirs)
    console.info(`the elk asked the ground ${all} times, at most ${most} in one of ${theirs.length} steps`)
    expect(all, 'the deer live elsewhere now, so the elk look again').toBeGreaterThan(0)
    expect(most, 'asked of the ground in one step').toBeLessThan(all / 8)
    const joined = createCast(context(), [ALPINE_FAUNA_RECIPE, ALPINE_BIG_CAST])!
    expect(cast.elk!.valley, 'and they live where whoever joins now sees them').toEqual(joined.elk!.valley)
    joined.dispose()
  } finally {
    cast.dispose()
    keep.dispose()
  }
}, 60_000)

// The bug this catches: the search for new homes ran in the step the old family left, and one frame of the first stroke by the deer
// lasted 0.18 s at a phone's speed.
it('looks for the next homes of the deer while those who live there still walk about', () => {
  const { ground, context, stroke } = world('alpine', 373048), scene = new THREE.Scene(), keep = new Keepsakes()
  let cast = createCast(context(scene), [ALPINE_FAUNA_RECIPE], keep)!, asks = 0
  try {
    const deer = cast.alpine!, { x, z } = deer.creatures.groups[0].stops[0], moved = stroke(SCULPT.carve, { x, z }, 14, 6)
    const looks = vi.spyOn(ground, 'heightAt').mockImplementation(function (this: NotingSampler, ...at) {
      asks++
      return NotingSampler.prototype.heightAt.apply(this, at)
    })
    const steps = reshapeCastSteps(cast, context(scene), asked => !moved.meets(asked), keep)
    let before = 0, most = 0, leaving = 0
    for (;;) {
      asks = 0
      const step = steps.next()
      if (!leaving && cast.living[0].member === deer) {
        before += asks
        most = Math.max(most, asks)
      } else leaving ||= asks
      if (step.done) { cast = step.value!; break }
    }
    looks.mockRestore()
    expect(cast.alpine).not.toBe(deer)
    console.info(`ground asked: ${before} times ahead, at most ${most} in a step, ${leaving} as the old ones leave`)
    expect(leaving, 'asked of the ground in the step the old ones leave').toBeLessThan(before / 4)
    const joined = createCast(context(), [ALPINE_FAUNA_RECIPE])!, rounds = (of: CastHandle) => of.living[0].member.round()
    expect(rounds(cast), 'and they live where whoever joins now sees them').toEqual(rounds(joined))
    // Their homes hang on all the ground the search looked at, also where it found nothing: a stroke there may open a better one.
    const asked = (of: CastHandle) => Array.from({ length: 64 * 64 }, (_, i) => of.living[0].asked!.has((i % 64) * 32 - 1008, Math.floor(i / 64) * 32 - 1008))
    const here = asked(cast), missing = asked(joined).filter((on, i) => on && !here[i]).length
    expect(missing, 'places of 32 m that were forgotten').toBe(0)
    joined.dispose()
  } finally {
    cast.dispose()
    keep.dispose()
  }
}, 60_000)

it('keeps what a family makes in play, like the village in the cave, until the world goes', () => {
  const keep = new Keepsakes(), free = vi.fn(), hut = () => keepsake('hut', () => ({ dispose: free }))
  const later = keep.make('yeti', () => holding()), built = later(hut)
  // Made again far from the cave: nobody asks for the hut yet.
  const next = keep.make('yeti', () => holding())
  expect(free).not.toHaveBeenCalled()
  expect(next(hut)).toBe(built)
  keep.dispose()
  expect(free).toHaveBeenCalledOnce()
})

it('leaves the Yeti family, their camp and the bears alone while somebody builds beside the start', () => {
  const { context, stroke } = world('ice', 6), scene = new THREE.Scene(), first = createCast(context(scene))!, { x, z, hx, hz } = first.arrival
  let cast = first
  for (const [far, side] of [[70, 0], [110, 60], [140, -80]]) {
    const moved = stroke(SCULPT.raise, { x: x + hx * far - hz * side, z: z + hz * far + hx * side }, 16, 6)
    cast = reshapeCast(cast, context(scene), asked => !moved.meets(asked))!
    expect(cast.glacial, `a hill ${far} m off`).toBe(first.glacial)
  }
  cast.dispose()
}, 60_000)

it('plans the penguins, the seals and the foxes again where they are, with the bodies they have', () => {
  const { context, stroke } = world('ice', 6), scene = new THREE.Scene(), cast = createCast(context(scene))!
  const ice = (of: CastHandle) => of.living.find(one => one.family.id === 'glacial-ice')!.member as unknown as IceFaunaHandle
  const plan = ice(cast).plan(), [file] = plan.files, bodies = meshes(scene)
  expect(file, 'penguins to watch').toBeDefined()
  const moved = stroke(SCULPT.carve, { x: file.brow[0], z: file.brow[1] }, 20, 6), next = reshapeCast(cast, context(scene), asked => !moved.meets(asked))!, joined = createCast(context())!
  expect(ice(next)).toBe(ice(cast))
  expect(ice(next).plan()).toEqual(ice(joined).plan())
  // A newcomer surveys the original world before checking the changed bank.
  const residents = joined.glacial!
  const survey = besideResidents({ ...context(), asMade: { clear: () => true } }, residents)
  for (const home of [residents.plans.yeti, ...residents.plans.bears]) if (home) {
    expect(survey.asMade!.clear!(home.x, home.z, 1), 'the original survey must leave the residents their ground').toBe(false)
  }
  if (next.glacial === cast.glacial) expect(meshes(scene)).toEqual(bodies)
  joined.dispose()
  next.dispose()
}, 60_000)

// These two look for their home in play, long after they were mounted, so nobody noted what ground they asked about.
const LATE: [string, number, string, string, (one: unknown) => Spot | undefined][] = [
  ['archipelago', 5, 'tropic-shore-birds', 'booby', one => (one as { plan(): Shore | undefined }).plan()?.park],
  ['alpine', 6, 'alpine-bigfoot', 'bigfoot', one => (one as { trail?: BigfootTrail }).trail?.line],
]
it.each(LATE)('leaves those of %s %i who look for a home in play (%s) where they are until it is shaped itself', (planet, seed, id, animal, spotOf) => {
  const { context, stroke } = world(planet, seed), cast = createCast(context())!
  const one = (of: CastHandle) => of.living.find(({ family }) => family.id === id)!.member
  const found = (of: CastHandle) => { one(of).whereabouts!(animal, 0); return spotOf(one(of)) }
  const home = found(cast)
  expect(home, 'a home to watch').toBeDefined()
  const { x, z } = home!
  const near = (moved: GroundTiles, scene = context()) => reshapeCast(cast, scene, asked => !moved.meets(asked))!
  // A hill on the other side of the world.
  let next = near(stroke(SCULPT.raise, { x: x + 900, z: z + 900 }, 20, 6))
  expect(one(next), 'nobody was made again').toBe(one(cast))
  expect(spotOf(one(next)), 'they never left').toEqual(home)
  expect(found(createCast(context())!), 'and whoever joins now finds them there').toEqual(home)
  // One on their own ground.
  next = near(stroke(SCULPT.raise, { x, z }, 14, 9))
  expect(one(next)).toBe(one(cast))
  expect(spotOf(one(next)), 'they are gone from under it').toBeUndefined()
  const other = found(next)
  expect(other).not.toEqual(home)
  expect(other).toEqual(found(createCast(context())!))
  if (id === TROPIC_SHORE_BIRDS.id && other) {
    const seals = next.living.find(one => one.family === MONK_SEALS)!.member as MonkFamily
    const beach = (one(next) as ReturnType<typeof TROPIC_SHORE_BIRDS.create>).plan()!
    for (const seat of beach.pairs.flat()) expect(seals.clear(seat.x, seat.z, 1), 'the dancers leave room for the seals').toBe(true)
  }
}, 120_000)

it('plans the homes on the Tropic sea bed again when the bed moves, between frames and with the bodies they have', async () => {
  const { context, stroke } = world('archipelago', 5), scene = new THREE.Scene(), cast = createCast(context(scene))!
  const sea = (of: CastHandle) => of.living.find(one => one.family.id === 'tropic-sea')!.member as unknown as { plan(): TropicSeaPlan }
  const homes = (of: CastHandle) => { const { octopuses, corals, eels, puffers } = sea(of).plan(); return { corals, dens: [octopuses, eels, puffers].map(plan => plan.dwellers) } }
  const before = homes(cast), den = before.dens.flat()[0], bodies = meshes(scene)
  expect(den, 'an animal with a home on the bed').toBeDefined()
  const moved = stroke(SCULPT.raise, den, 20, 5), next = reshapeCast(cast, context(scene), asked => !moved.meets(asked))!, joined = createCast(context())!
  // Made in the stroke's own frame, the plan held the picture for a tenth of a second: they live on by the old one until it is ready.
  expect(homes(next)).toEqual(before)
  for (const last = sea(next).plan(); sea(next).plan() === last;) await new Promise(done => setTimeout(done, 16))
  expect(homes(next)).not.toEqual(before)
  expect(homes(next)).toEqual(homes(joined))
  expect(meshes(scene).filter(mesh => !bodies.includes(mesh)).map(mesh => `${mesh.parent?.name}: ${mesh.name}`), 'made again').toEqual([])
  expect(meshes(scene).length).toBe(bodies.length)
  joined.dispose()
  next.dispose()
}, 60_000)

// By the names of what they are painted with: coats, the lizards' ledge and hammocks, the geckos.
const LAMPLIT: [string, number, string[]][] = [
  ['desert', 558900, ['Sierra wildlife coat', 'Sierra wildlife gloss', 'Lizard sandstone ledge', 'Lizard hammock weave']],
  ['swamp', 562949, ['Mire scales', 'Gecko eyes']],
]
it.each(LAMPLIT)('lights those of %s %i in the headlights after a stroke as before it, and by the setting when that is changed then (#1233)', async (planet, seed, names) => {
  await initPhysics()
  setDayClock(() => NOON)
  applyPlanet(planet, seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  let strokes: SculptStamp[] = [], court: { precompileMeshes(): Iterator<unknown> } | undefined
  setSculptSource(() => strokes)
  const failed = vi.spyOn(console, 'warn'), scene = new THREE.Scene(), physics = createWorld(9.81), game = {
    scene, camera: new THREE.PerspectiveCamera(), world: physics, canvas: {}, input: { state: emptyInput() },
    renderer: { toneMappingExposure: 1, backend: {} }, time: 0, tick: 0, isPaused: false,
    coveredIdle: false, worldDrawDue: () => false, remove() {},
    add(system: typeof court, name?: string) { if (name === 'Desert lizards') court = system; return system },
  } as unknown as Game
  const terrain = new ProceduralTerrain(game, seed), { mireFlora } = terrain as unknown as { mireFlora: MireFlora }
  /** The lighting each of them is drawn with. The renderer tells two shaders apart by this very text. */
  const lit = async () => {
    await mireFlora.warmCpuDuringBatch(async () => {})
    // The ledge and the hammocks are there from the covered draw on.
    court?.precompileMeshes().next()
    const out = new Map<string, Set<string>>(names.map(name => [name, new Set()]))
    for (const { material } of meshes(scene)) for (const m of [material].flat()) out.get(m.name)?.add(Object.hasOwn(m, 'setupLightingModel') ? String((m as THREE.NodeMaterial).setupLightingModel) : '')
    for (const [name, found] of out) expect(found.size, `${name} in the world`).toBeGreaterThan(0)
    return out
  }
  try {
    const first = await lit()
    // A climbing gecko's host plant on open ground: the Tidal Cathedral sea cave keeps its ground under any brush.
    const { x, z } = planet === 'swamp' ? mireFlora.geckos!.climbs[0].host.p : (scene.getObjectByName('Desert Lizards')!.userData.fauna as { groups: { site: Spot }[] }).groups[0].site
    const { heights } = terrain.data
    strokes = [{ t: SCULPT.carve, x, z, r: 12, a: 5 }]
    terrain.reshape()
    await terrain.whenReady()
    expect(terrain.data.heights.some((height, i) => height < heights[i] - .5), 'the ground went down').toBe(true)
    expect(await lit(), 'after the stroke').toEqual(first)
    params.set(headlightAnimals.def.id, false)
    const off = await lit()
    for (const name of names) for (const text of first.get(name)!) expect([...off.get(name)!], `${name}, switched off`).not.toContain(text)
    params.set(headlightAnimals.def.id, true)
    expect(await lit(), 'switched on again').toEqual(first)
    expect(failed.mock.calls.filter(([what]) => /rebuild failed/.test(String(what)))).toEqual([])
  } finally {
    params.set(headlightAnimals.def.id, headlightAnimals.def.default)
    setSculptSource(null)
    failed.mockRestore()
    terrain.dispose()
    physics.free()
  }
}, 60_000)

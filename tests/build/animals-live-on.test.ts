/**
 * What a brush stroke leaves of a world's animals (#542).
 *
 * The bug this catches: every stroke on Glacial made the Yeti family, their camp and the polar bears again, sculpted
 * from nothing and painted with new materials. The picture stood still for half a second a stroke while they were
 * built, and again while the graphics card built shaders for them.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { wrapCoord } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { Arrival } from '../../src/world/creatures/arrival'
import { createCast, reshapeCast, type CastHandle } from '../../src/world/creatures/cast'
import { DRYLAND_HOME } from '../../src/world/creatures/drylandFauna/plan'
import { homeOf, type HomeRecipe } from '../../src/world/creatures/home'
import type { IceFaunaHandle } from '../../src/world/creatures/iceFauna'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import { MIRE_HOME } from '../../src/world/creatures/mireFauna/bank'
import { TORTOISES } from '../../src/world/creatures/volcanicFauna/plan'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { fireLaid, fireSites, FIRE_BANK_MARGIN } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
import { NotingSampler, changedGround } from '../../src/world/terrain/groundTiles'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { mireLaid, mireSites } from '../../src/world/terrain/mireFlora/grove'
import { sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

type Spot = { x: number; z: number }
const NOON = 1_800_000_000
afterEach(() => setDayClock(() => Date.now() / 1000))

/** A world as the animals are given it, and shaped by `shape` the way the terrain does it: one ground, which follows the world. */
function world(planet: string, seed: number) {
  setDayClock(() => NOON)
  applyPlanet(planet, seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const make = (how?: GenerateOptions): TerrainData => {
    const data = generateTerrain(seed, currentTerrainSettings(), how ? { ...how, made: true } : {})
    sealSeam(data)
    if (data.made) sealSeam(data.made)
    return data
  }
  const ground = new NotingSampler(make()), sea = worldLavaAltitude.value, leads = new LeadKeeper()
  leads.sync(ground.data, 1, planet === 'ice')
  const water = (x: number, z: number, of: TerrainData) => lavaSurfaceAt(of.lava, wrapCoord(x, of.size), wrapCoord(z, of.size), sea)
  /** `scene`: one of its own for another player. */
  const context = (scene = new THREE.Scene(), sampler = ground): WorldFaunaContext => {
    const { data } = sampler, { lava, size } = data, forest = forestOccupancy(data)
    const banks = { worldSize: size, strips: lava.rivers.map(r => ({ points: r.points, half: r.width * .5 })), discs: [...lava.pools, ...(lava.lake ? [lava.lake] : [])] }
    const asMade = planet === 'volcanic' ? { plants: fireLaid(sampler, water, FIRE_BANK_MARGIN).map(fireFootprint) } : undefined
    const flora = asMade ? { plants: data.made ? fireSites(sampler, water, banks, FIRE_BANK_MARGIN).map(fireFootprint) : asMade.plants, asMade }
      : planet === 'swamp' ? { grove: { waterAt: water, grottos: [], plants: mireSites(sampler, water, []) }, asMade: { grove: { waterAt: water, grottos: [], plants: mireLaid(sampler, water, []) } } } : {}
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
function meshes(scene: THREE.Scene) {
  const out: THREE.Mesh[] = []
  scene.traverse(node => { if ((node as THREE.Mesh).isMesh) out.push(node as THREE.Mesh) })
  return out
}

/** Those that were sculpted: the animals' own bodies. */
const bodiesOf = (scene: THREE.Scene) => meshes(scene).filter(m => (m as unknown as THREE.SkinnedMesh).isSkinnedMesh)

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
  // A family that was made again stands last in the scene, and that is no difference anybody sees.
  const families = [...scene.children].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  for (const family of families) family.traverse(node => out.push({ name: node.name, visible: node.visible, at: node.matrixWorld.elements.map(v => Math.round(v * 1000) / 1000 + 0) }))
  setDayClock(() => NOON)
  return out
}

const home = <T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>) => homeOf({ ...ctx, arrival: new Arrival(ctx.data, ctx.sampler, ctx.clear) }, recipe).plan
const HOMES: [string, number, (ctx: WorldFaunaContext, cast: CastHandle) => Spot | undefined][] = [
  ['ice', 6, (_, cast) => cast.glacial!.plans.gathering?.hearth],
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
  // And they are what somebody who joins now meets: nothing of the old place is left on them.
  const theirs = context(), joined = createCast(theirs)!, at = homeIn(theirs, joined) ?? lived, y = ground.heightAt(at.x, at.z)
  expect(seen(next, now, at, y)).toEqual(seen(joined, theirs, at, y))
  // Several share a name, the near and the far body of one animal for instance: those are compared in their order.
  const sculpted = shapesByName(bodiesOf(theirs.game.scene)), again = shapesByName(skinned)
  for (const [name, bodies] of again) expect(bodies, name).toEqual(sculpted.get(name))
  joined.dispose()
  next.dispose()
  keep.dispose()
}, 120_000)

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
  if (next.glacial === cast.glacial) expect(meshes(scene)).toEqual(bodies)
  joined.dispose()
  next.dispose()
}, 60_000)
